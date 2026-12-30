import { apiRequest, clearCachedUserSummary, clearTokens, storeTokens, cacheUserSummary } from '../http';
import { wsRegistry } from '../wsClient';
import type {
  FacultyRegisterRequest,
  PublicDomainOut,
  RegisterPendingResponse,
  ResponsibilitiesOut,
  StudentRegisterRequest,
  TokenResponse,
  UserOut,
} from '../types';

export const authApi = {
  checkHealth: () =>
    apiRequest<{ status: string }>('/healthz', { auth: false }),

  getPublicDomains: () =>
    apiRequest<PublicDomainOut[]>('/auth/domains', { auth: false }),

  registerStudent: (payload: StudentRegisterRequest) =>
    apiRequest<RegisterPendingResponse>('/auth/register/student', {
      method: 'POST',
      auth: false,
      body: payload,
    }),

  registerFaculty: (payload: FacultyRegisterRequest) =>
    apiRequest<RegisterPendingResponse>('/auth/register/faculty', {
      method: 'POST',
      auth: false,
      body: payload,
    }),

  resendVerification: (email: string) =>
    apiRequest<{ message: string; expires_in_minutes: number; uses_deep_link?: boolean }>(
      '/auth/resend-verification',
      { method: 'POST', auth: false, body: { email: email.trim().toLowerCase() } }
    ),

  verifyEmail: async (token: string): Promise<TokenResponse> => {
    const res = await apiRequest<TokenResponse>('/auth/verify-email', {
      method: 'POST',
      auth: false,
      body: { token: token.trim() },
    });
    await storeTokens(res.access_token, res.refresh_token);
    await cacheUserSummary(res.user);
    return res;
  },

  login: async (email: string, password: string, deviceLabel = 'CampusLine Expo Client'): Promise<TokenResponse> => {
    const res = await apiRequest<TokenResponse>('/auth/login', {
      method: 'POST',
      auth: false,
      body: { email: email.trim().toLowerCase(), password, device_label: deviceLabel },
    });
    await storeTokens(res.access_token, res.refresh_token);
    await cacheUserSummary(res.user);
    return res;
  },

  activateAccount: async (token: string, password: string): Promise<TokenResponse> => {
    const res = await apiRequest<TokenResponse>('/auth/activate-account', {
      method: 'POST',
      auth: false,
      body: { token: token.trim(), password },
    });
    await storeTokens(res.access_token, res.refresh_token);
    await cacheUserSummary(res.user);
    return res;
  },

  getMe: async (): Promise<UserOut> => {
    const user = await apiRequest<UserOut>('/auth/me');
    await cacheUserSummary(user);
    return user;
  },

  getResponsibilities: () =>
    apiRequest<ResponsibilitiesOut>('/auth/me/responsibilities'),

  requestPasswordReset: (email: string) =>
    apiRequest<{ message: string }>('/auth/password-reset/request', {
      method: 'POST',
      auth: false,
      body: { email: email.trim().toLowerCase() },
    }),

  confirmPasswordReset: (token: string, newPassword: string) =>
    apiRequest<{ message: string }>('/auth/password-reset/confirm', {
      method: 'POST',
      auth: false,
      body: { token: token.trim(), new_password: newPassword },
    }),

  logout: async (): Promise<void> => {
    // BL-07 safeguard: synchronously tear down all active WebSockets before revoking session
    wsRegistry.disconnectAll();
    try {
      await apiRequest('/auth/logout', { method: 'POST', retryOn401: false });
    } catch {
      // Best-effort server revoke; always clear local credentials
    } finally {
      await clearTokens();
      await clearCachedUserSummary();
    }
  },
};
