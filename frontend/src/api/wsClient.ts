import {
  getAccessToken,
  getWsBaseUrl,
  refreshAccessTokenSingleFlight,
  resolveV1Path,
} from './http';

export type WsConnectionState = 'disconnected' | 'connecting' | 'connected' | 'revoked';

export interface ReconnectingWsOptions {
  /** Backend V1 WebSocket path, e.g. `/ws/sync`, `/ws/forums/${id}`, `/ws/dm/${id}` */
  path: string;
  onMessage: (payload: any) => void;
  onStateChange?: (state: WsConnectionState) => void;
  onRevoked?: (code: number, reason: string) => void;
  onReconnect?: () => void;
  pingIntervalMs?: number;
}

/**
 * Global registry of all live WebSocket connections.
 *
 * Known Backend V1 safeguard (BL-07):
 * Backend V1 WS endpoints authenticate solely via JWT `sub` + `User.status == 'active'`
 * without checking `UserSession` revocation. Calling `wsRegistry.disconnectAll()`
 * synchronously inside `logout()` guarantees immediate client teardown.
 */
class WsRegistry {
  private clients = new Set<ReconnectingWsClient>();

  register(client: ReconnectingWsClient): void {
    this.clients.add(client);
  }

  unregister(client: ReconnectingWsClient): void {
    this.clients.delete(client);
  }

  disconnectAll(): void {
    for (const c of Array.from(this.clients)) {
      c.disconnect();
    }
    this.clients.clear();
  }
}

export const wsRegistry = new WsRegistry();

export class ReconnectingWsClient {
  private opts: ReconnectingWsOptions;
  private socket: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedManually = false;
  private hasConnectedOnce = false;
  private backoffMs = 1000;
  private state: WsConnectionState = 'disconnected';

  constructor(opts: ReconnectingWsOptions) {
    this.opts = opts;
  }

  private setState(next: WsConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.opts.onStateChange?.(next);
  }

  connect(): void {
    this.closedManually = false;
    wsRegistry.register(this);
    void this.openSocket(false);
  }

  disconnect(): void {
    this.closedManually = true;
    this.clearTimers();
    wsRegistry.unregister(this);
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close(1000, 'client_disconnect');
      } catch {}
    }
    this.setState('disconnected');
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async openSocket(forceRefreshToken: boolean): Promise<void> {
    if (this.closedManually) return;
    this.clearTimers();
    this.setState('connecting');

    let token = forceRefreshToken
      ? await refreshAccessTokenSingleFlight()
      : await getAccessToken();

    if (!token) {
      token = await refreshAccessTokenSingleFlight();
    }
    if (!token || this.closedManually) {
      this.setState('disconnected');
      return;
    }

    const v1Path = resolveV1Path(this.opts.path);
    const sep = v1Path.includes('?') ? '&' : '?';
    const url = `${getWsBaseUrl()}${v1Path}${sep}token=${encodeURIComponent(token)}`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect(false);
      return;
    }
    this.socket = ws;

    ws.onopen = () => {
      if (this.closedManually || this.socket !== ws) {
        try {
          ws.close();
        } catch {}
        return;
      }
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.backoffMs = 1000;
      this.setState('connected');

      if (isReconnect) {
        this.opts.onReconnect?.();
      }

      const pingEvery = this.opts.pingIntervalMs ?? 25_000;
      this.pingTimer = setInterval(() => {
        if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('ping');
          } catch {}
        }
      }, pingEvery);
    };

    ws.onmessage = (event) => {
      if (this.closedManually) return;
      try {
        const raw = typeof event.data === 'string' ? event.data : '';
        if (!raw || raw === 'pong') return;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.type === 'pong') return;
        this.opts.onMessage(parsed);
      } catch {
        // Ignore non-JSON keepalive frames
      }
    };

    ws.onerror = () => {
      // Close handler will trigger backoff reconnect cleanly
    };

    ws.onclose = (ev) => {
      if (this.socket === ws) {
        this.socket = null;
      }
      this.clearTimers();
      if (this.closedManually) {
        this.setState('disconnected');
        return;
      }
      const code = ev?.code ?? 1006;
      const reason = ev?.reason || '';

      // 4403 Forbidden (kicked / blocked / removed) or 4404 Not Found → stop reconnecting
      if (code === 4403 || code === 4404) {
        this.setState('revoked');
        wsRegistry.unregister(this);
        this.opts.onRevoked?.(code, reason);
        return;
      }

      // 4401 Unauthorized / expired JWT → force refresh before reconnect
      const needsRefresh = code === 4401;
      this.setState('disconnected');
      this.scheduleReconnect(needsRefresh);
    };
  }

  private scheduleReconnect(forceRefresh: boolean): void {
    if (this.closedManually) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(30_000, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      void this.openSocket(forceRefresh);
    }, delay);
  }
}
