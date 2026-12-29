import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  DEFAULT_API_BASE_URL,
  apiRequest,
  clearTokens,
  getAccessToken,
  getApiBaseUrl,
  getRefreshToken,
  loadSavedApiUrl,
  saveApiUrl,
  storeTokens,
} from '../api/client';

export type PrimaryRole = 'student' | 'faculty' | 'college_admin' | 'founder';
export type AccountStatus =
  | 'pending_activation'
  | 'pending_id'
  | 'id_review'
  | 'retake'
  | 'rejected'
  | 'active'
  | 'disabled'
  | 'graduated';

export interface CollegeSummary {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  city: string | null;
  is_active?: boolean;
  verification_suspended?: boolean;
  is_verified?: boolean;
  verification_state?: 'verified' | 'unverified' | 'suspended';
}

export interface UserSummary {
  id: string;
  email: string;
  name: string;
  role: PrimaryRole;
  status: AccountStatus;
  college_id: string | null;
  college: CollegeSummary | null;
  email_verified_at: string | null;
  disabled_reason: string | null;
  is_college_admin?: boolean;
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
  // Derived helpers for UI convenience
  college_name: string | null;
  college_timezone: string;
  is_disabled: boolean;
}

function normalizeUser(raw: any): UserSummary {
  const college: CollegeSummary | null = raw.college || null;
  return {
    ...raw,
    role: raw.role as PrimaryRole,
    status: raw.status as AccountStatus,
    college,
    college_name: college?.name || raw.college_name || null,
    college_timezone: college?.timezone || raw.college_timezone || 'Asia/Kolkata',
    is_disabled: raw.status === 'disabled' || raw.status === 'graduated',
    is_college_admin: Boolean(raw.is_college_admin || raw.role === 'college_admin'),
  };
}

export function isCollegeVerified(user: UserSummary | null): boolean {
  if (!user) return false;
  if (user.role === 'founder') return true;
  if (!user.college) return false;
  if (user.college.is_active === false) return false;
  if (user.college.verification_suspended === true) return false;
  if (user.college.is_verified === false) return false;
  if (
    user.college.verification_state === 'unverified' ||
    user.college.verification_state === 'suspended'
  ) {
    return false;
  }
  return true;
}

export function isStaffOrAdmin(user: UserSummary | null): boolean {
  if (!user) return false;
  return user.role === 'faculty' || user.role === 'college_admin';
}

interface AuthContextValue {
  user: UserSummary | null;
  loading: boolean;
  apiBaseUrl: string;
  updateApiBaseUrl: (url: string) => Promise<void>;
  login: (email: string, password: string) => Promise<UserSummary>;
  completeSession: (accessToken: string, refreshToken: string, user: any) => Promise<void>;
  refreshUser: () => Promise<UserSummary | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  apiBaseUrl: DEFAULT_API_BASE_URL,
  updateApiBaseUrl: async () => {},
  login: async () => {
    throw new Error('AuthProvider missing');
  },
  completeSession: async () => {},
  refreshUser: async () => null,
  logout: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiBaseUrl, setApiBaseUrl] = useState(getApiBaseUrl());

  const refreshUser = useCallback(async (): Promise<UserSummary | null> => {
    try {
      const token = await getAccessToken();
      const refresh = await getRefreshToken();
      if (!token && !refresh) {
        setUser(null);
        return null;
      }
      const me = await apiRequest<any>('/auth/me');
      const normalized = normalizeUser(me);
      setUser(normalized);
      return normalized;
    } catch {
      await clearTokens();
      setUser(null);
      return null;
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

  const updateApiBaseUrl = async (url: string) => {
    const saved = await saveApiUrl(url);
    setApiBaseUrl(saved);
  };

  const completeSession = async (accessToken: string, refreshToken: string, u: any) => {
    await storeTokens(accessToken, refreshToken);
    setUser(normalizeUser(u));
  };

  const login = async (email: string, password: string): Promise<UserSummary> => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      auth: false,
      body: { email: email.trim().toLowerCase(), password, device_label: 'CampusLine Expo Client' },
    });
    await storeTokens(res.access_token, res.refresh_token);
    const normalized = normalizeUser(res.user);
    setUser(normalized);
    return normalized;
  };

  const logout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST', retryOn401: false });
    } catch {}
    await clearTokens();
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, apiBaseUrl, updateApiBaseUrl, login, completeSession, refreshUser, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
