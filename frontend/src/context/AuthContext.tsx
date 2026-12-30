import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  ApiError,
  cacheUserSummary,
  clearCachedUserSummary,
  clearTokens,
  detectDefaultApiUrl,
  getAccessToken,
  getApiBaseUrl,
  loadCachedUserSummary,
  loadSavedApiUrl,
  registerSessionHooks,
  resetApiUrl,
  saveApiUrl,
  storeTokens,
} from '../api/http';
import { authApi } from '../api/services/authApi';
import type { UserOut } from '../api/types';

export type { UserOut };

interface AuthContextValue {
  user: UserOut | null;
  loading: boolean;
  offlineMode: boolean;
  apiBaseUrl: string;
  updateApiBaseUrl: (url: string) => Promise<string>;
  resetApiBaseUrl: () => Promise<string>;
  login: (email: string, password: string) => Promise<UserOut>;
  completeSession: (accessToken: string, refreshToken: string, user: UserOut) => Promise<void>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  offlineMode: false,
  apiBaseUrl: detectDefaultApiUrl(),
  updateApiBaseUrl: async () => detectDefaultApiUrl(),
  resetApiBaseUrl: async () => detectDefaultApiUrl(),
  login: async () => {
    throw new Error('AuthProvider missing');
  },
  completeSession: async () => {},
  refreshUser: async () => {},
  logout: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineMode, setOfflineMode] = useState(false);
  const [apiBaseUrl, setApiBaseUrl] = useState(getApiBaseUrl());

  useEffect(() => {
    registerSessionHooks({
      onRefreshed: (freshUser) => {
        if (freshUser) {
          setUser(freshUser);
          setOfflineMode(false);
        }
      },
      onExpired: () => {
        setUser(null);
        setOfflineMode(false);
      },
    });
    return () => registerSessionHooks({});
  }, []);

  const refreshUser = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setUser(null);
      setOfflineMode(false);
      return;
    }
    try {
      const me = await authApi.getMe();
      setUser(me);
      setOfflineMode(false);
    } catch (err: any) {
      // Offline-safe session handling: NEVER wipe tokens or cached user on network error,
      // so students can still open offline Wallet QR passes on airplane mode!
      if (err instanceof ApiError && err.isNetworkError) {
        const cached = await loadCachedUserSummary();
        if (cached) {
          setUser(cached);
          setOfflineMode(true);
          return;
        }
      }
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        await clearTokens();
        await clearCachedUserSummary();
        setUser(null);
        setOfflineMode(false);
        return;
      }
      // Transient 5xx — preserve cached user if available
      const cached = await loadCachedUserSummary();
      if (cached) {
        setUser(cached);
        setOfflineMode(true);
      }
    }
  }, []);

  useEffect(() => {
    (async () => {
      const url = await loadSavedApiUrl();
      setApiBaseUrl(url);
      await refreshUser();
      setLoading(false);
    })();
  }, [refreshUser]);

  const updateApiBaseUrl = async (url: string): Promise<string> => {
    const saved = await saveApiUrl(url);
    setApiBaseUrl(saved);
    return saved;
  };

  const resetApiBaseUrl = async (): Promise<string> => {
    const def = await resetApiUrl();
    setApiBaseUrl(def);
    return def;
  };

  const completeSession = async (accessToken: string, refreshToken: string, u: UserOut) => {
    await storeTokens(accessToken, refreshToken);
    await cacheUserSummary(u);
    setUser(u);
    setOfflineMode(false);
  };

  const login = async (email: string, password: string): Promise<UserOut> => {
    const res = await authApi.login(email, password);
    setUser(res.user);
    setOfflineMode(false);
    return res.user;
  };

  const logout = async () => {
    await authApi.logout();
    setUser(null);
    setOfflineMode(false);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        offlineMode,
        apiBaseUrl,
        updateApiBaseUrl,
        resetApiBaseUrl,
        login,
        completeSession,
        refreshUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
