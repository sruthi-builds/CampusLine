import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { authApi, notificationsApi } from '../api/services';
import { ReconnectingWsClient, WsConnectionState } from '../api/wsClient';
import type { ResponsibilitiesOut, SyncDomain, SyncEventFrame } from '../api/types';
import { useAuth } from './AuthContext';

export type DomainTicks = Record<SyncDomain, number>;

const INITIAL_TICKS: DomainTicks = {
  clubs: 0,
  events: 0,
  forums: 0,
  dm: 0,
  wallet: 0,
  notifications: 0,
  responsibilities: 0,
  fests: 0,
};

interface SyncContextValue {
  responsibilities: ResponsibilitiesOut | null;
  unreadNotifications: number;
  wsState: WsConnectionState;
  domainTicks: DomainTicks;
  refreshResponsibilities: () => Promise<void>;
  refreshUnreadCount: () => Promise<void>;
  bumpDomain: (...domains: SyncDomain[]) => void;
  setUnreadNotifications: React.Dispatch<React.SetStateAction<number>>;
}

const SyncContext = createContext<SyncContextValue>({
  responsibilities: null,
  unreadNotifications: 0,
  wsState: 'disconnected',
  domainTicks: INITIAL_TICKS,
  refreshResponsibilities: async () => {},
  refreshUnreadCount: async () => {},
  bumpDomain: () => {},
  setUnreadNotifications: () => {},
});

export const SyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, offlineMode } = useAuth();
  const [responsibilities, setResponsibilities] = useState<ResponsibilitiesOut | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');
  const [domainTicks, setDomainTicks] = useState<DomainTicks>(INITIAL_TICKS);
  const wsRef = useRef<ReconnectingWsClient | null>(null);

  const bumpDomain = useCallback((...domains: SyncDomain[]) => {
    if (domains.length === 0) return;
    setDomainTicks((prev) => {
      const next = { ...prev };
      for (const d of domains) {
        if (d in next) next[d] = (next[d] || 0) + 1;
      }
      return next;
    });
  }, []);

  const refreshResponsibilities = useCallback(async () => {
    if (!user || user.status !== 'active') {
      setResponsibilities(null);
      return;
    }
    try {
      const data = await authApi.getResponsibilities();
      setResponsibilities(data);
    } catch {
      // Preserve last known responsibilities when transiently offline
    }
  }, [user]);

  const refreshUnreadCount = useCallback(async () => {
    if (!user) {
      setUnreadNotifications(0);
      return;
    }
    try {
      const res = await notificationsApi.getUnreadCount();
      setUnreadNotifications(res.unread_count ?? 0);
    } catch {}
  }, [user]);

  useEffect(() => {
    if (!user || user.status !== 'active' || offlineMode) {
      wsRef.current?.disconnect();
      wsRef.current = null;
      setWsState('disconnected');
      if (!user) {
        setResponsibilities(null);
        setUnreadNotifications(0);
      }
      return;
    }

    void refreshResponsibilities();
    void refreshUnreadCount();

    const ws = new ReconnectingWsClient({
      path: '/ws/sync',
      onStateChange: setWsState,
      onReconnect: () => {
        void refreshResponsibilities();
        void refreshUnreadCount();
      },
      onMessage: (frame: SyncEventFrame) => {
        if (!frame || frame.type !== 'sync' || !Array.isArray(frame.domains)) return;
        bumpDomain(...frame.domains);
        if (frame.domains.includes('responsibilities') || frame.domains.includes('clubs')) {
          void refreshResponsibilities();
        }
        if (frame.domains.includes('notifications')) {
          void refreshUnreadCount();
        }
      },
    });
    wsRef.current = ws;
    ws.connect();

    return () => {
      ws.disconnect();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [user?.id, user?.status, offlineMode, refreshResponsibilities, refreshUnreadCount, bumpDomain]);

  return (
    <SyncContext.Provider
      value={{
        responsibilities,
        unreadNotifications,
        wsState,
        domainTicks,
        refreshResponsibilities,
        refreshUnreadCount,
        bumpDomain,
        setUnreadNotifications,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
};

export const useSync = () => useContext(SyncContext);
