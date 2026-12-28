import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { API_BASE_URL } from '@/api/client';
import { useAuth } from '@/context/AuthContext';

export type SyncDomain =
  | 'events'
  | 'clubs'
  | 'appointments'
  | 'forums'
  | 'dm'
  | 'wallet'
  | 'notifications'
  | 'responsibilities';

type SyncListener = (domains: SyncDomain[]) => void;

interface SyncContextValue {
  connected: boolean;
  versions: Record<SyncDomain, number>;
  subscribe: (domains: SyncDomain[], listener: SyncListener) => () => void;
  bump: (domains: SyncDomain[]) => void;
}

const INITIAL_VERSIONS: Record<SyncDomain, number> = {
  events: 0,
  clubs: 0,
  appointments: 0,
  forums: 0,
  dm: 0,
  wallet: 0,
  notifications: 0,
  responsibilities: 0,
};

const SyncContext = createContext<SyncContextValue | null>(null);

function buildSyncWsUrl(token: string): string {
  const base = API_BASE_URL.replace(/^http/i, (m: string) => (m.toLowerCase() === 'https' ? 'wss' : 'ws'));
  return `${base}/ws/sync?token=${encodeURIComponent(token)}`;
}

/**
 * Global cross-portal invalidation provider.
 * Connects to `/api/v1/ws/sync` when authenticated (exponential backoff reconnect)
 * and bumps domain versions on server push or app foreground resume so screens
 * refetch strictly through their own authenticated, RLS-enforced REST endpoints.
 */
export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { accessToken, user } = useAuth();
  const [connected, setConnected] = useState(false);
  const [versions, setVersions] = useState<Record<SyncDomain, number>>(INITIAL_VERSIONS);
  const listenersRef = useRef<Set<{ domains: Set<SyncDomain>; fn: SyncListener }>>(new Set());

  const bump = useCallback((domains: SyncDomain[]) => {
    if (domains.length === 0) return;
    setVersions((prev) => {
      const next = { ...prev };
      for (const d of domains) next[d] = (next[d] || 0) + 1;
      return next;
    });
    for (const entry of Array.from(listenersRef.current)) {
      const matched = domains.filter((d) => entry.domains.has(d));
      if (matched.length > 0) entry.fn(matched);
    }
  }, []);

  const subscribe = useCallback((domains: SyncDomain[], fn: SyncListener) => {
    const entry = { domains: new Set<SyncDomain>(domains), fn };
    listenersRef.current.add(entry);
    return () => {
      listenersRef.current.delete(entry);
    };
  }, []);

  useEffect(() => {
    if (!accessToken || !user || user.status !== 'active' || typeof WebSocket === 'undefined') {
      setConnected(false);
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      try {
        ws = new WebSocket(buildSyncWsUrl(accessToken));
      } catch {
        scheduleReconnect();
        return;
      }
      ws.onopen = () => {
        if (cancelled) {
          ws?.close();
          return;
        }
        attempt = 0;
        setConnected(true);
      };
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as { type?: string; domains?: string[] };
          if (parsed.type === 'sync' && Array.isArray(parsed.domains)) {
            const valid = parsed.domains.filter((d): d is SyncDomain => d in INITIAL_VERSIONS);
            if (valid.length > 0) bump(valid);
          }
        } catch {
          // ignore non-JSON frames (e.g. pong)
        }
      };
      ws.onerror = () => {
        setConnected(false);
      };
      ws.onclose = (ev) => {
        setConnected(false);
        if (cancelled || ev.code === 4401 || ev.code === 4403) return;
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      const delay = Math.min(15000, 1000 * Math.pow(2, attempt));
      attempt += 1;
      timer = setTimeout(connect, delay);
    };

    connect();

    const appSub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        // Trigger safe invalidation on foreground resume in case WS slept in background
        bump(['events', 'clubs', 'appointments', 'forums', 'dm', 'wallet', 'notifications', 'responsibilities']);
      }
    });

    return () => {
      cancelled = true;
      setConnected(false);
      if (timer) clearTimeout(timer);
      appSub.remove();
      try {
        ws?.close();
      } catch {
        // ignore close errors
      }
    };
  }, [accessToken, bump, user]);

  const value = useMemo<SyncContextValue>(
    () => ({ connected, versions, subscribe, bump }),
    [bump, connected, subscribe, versions]
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    return {
      connected: false,
      versions: INITIAL_VERSIONS,
      subscribe: () => () => undefined,
      bump: () => undefined,
    };
  }
  return ctx;
}

/** Subscribe a screen's loader to live invalidation signals for the given domains. */
export function useSyncRefetch(domains: SyncDomain[], refetch: () => void | Promise<void>): void {
  const { subscribe } = useSync();
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const key = domains.join(',');

  useEffect(() => {
    const list = key.split(',').filter(Boolean) as SyncDomain[];
    if (list.length === 0) return;
    return subscribe(list, () => {
      void refetchRef.current();
    });
  }, [key, subscribe]);
}
