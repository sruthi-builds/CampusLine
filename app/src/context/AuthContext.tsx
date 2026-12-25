import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, tokenStorage } from '@/api/client';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'faculty_mgmt' | 'founder';
  status: 'pending_id' | 'id_review' | 'retake' | 'rejected' | 'active' | 'disabled' | 'graduated';
  college_id: string | null;
  college: { id: string; name: string; slug: string; timezone: string; city: string | null } | null;
  email_verified_at: string | null;
  disabled_reason: string | null;
  student_profile?: {
    reg_number: string;
    batch: string;
    grad_year: number;
    stream: string;
    stream_other_text: string | null;
    specialization: string | null;
    class_section: string | null;
  } | null;
  faculty_profile?: {
    title: string | null;
    employee_id: string;
    kind: string;
    department: string;
    designation: string;
    designation_other_text: string | null;
  } | null;
  created_at: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  user: UserProfile;
}

interface AuthContextValue {
  user: UserProfile | null;
  accessToken: string | null;
  loading: boolean;
  setSession: (payload: TokenResponse) => Promise<void>;
  refreshUser: () => Promise<UserProfile | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const setSession = useCallback(async (payload: TokenResponse) => {
    await tokenStorage.saveTokens(payload.access_token, payload.refresh_token);
    setAccessToken(payload.access_token);
    setUser(payload.user);
  }, []);

  const clearLocal = useCallback(async () => {
    await tokenStorage.clear();
    setAccessToken(null);
    setUser(null);
  }, []);

  const bootstrap = useCallback(async () => {
    try {
      const storedAccess = await tokenStorage.getAccess();
      const storedRefresh = await tokenStorage.getRefresh();
      if (!storedAccess && !storedRefresh) return;

      if (storedAccess) {
        try {
          const me = await apiRequest<UserProfile>('/auth/me', { token: storedAccess });
          setAccessToken(storedAccess);
          setUser(me);
          return;
        } catch {
          // Try refresh token rotation below
        }
      }

      if (storedRefresh) {
        const refreshed = await apiRequest<TokenResponse>('/auth/refresh', {
          method: 'POST',
          body: JSON.stringify({ refresh_token: storedRefresh }),
        });
        await setSession(refreshed);
        return;
      }

      await clearLocal();
    } catch {
      await clearLocal();
    } finally {
      setLoading(false);
    }
  }, [clearLocal, setSession]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const refreshUser = useCallback(async () => {
    if (!accessToken) return null;
    try {
      const me = await apiRequest<UserProfile>('/auth/me', { token: accessToken });
      setUser(me);
      return me;
    } catch {
      return null;
    }
  }, [accessToken]);

  const logout = useCallback(async () => {
    if (accessToken) {
      try {
        await apiRequest('/auth/logout', { method: 'POST', token: accessToken });
      } catch {
        // Always clear local session even if offline
      }
    }
    await clearLocal();
  }, [accessToken, clearLocal]);

  return (
    <AuthContext.Provider value={{ user, accessToken, loading, setSession, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
