export type AuthLinkMode = 'reset' | 'verify' | 'activate';

export interface ParsedAuthLink {
  mode: AuthLinkMode;
  token: string;
}

/**
 * Parse web URLs (`/reset-password?token=...`, `/verify-email?token=...`, `/activate?token=...`)
 * and native deep links (`campusline://reset-password?token=...`).
 */
export function parseAuthActionUrl(rawUrl: string | null | undefined): ParsedAuthLink | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const normalized = trimmed.replace(/^campusline:\/\//i, 'https://campusline.local/');
    const url = new URL(normalized);
    const path = url.pathname.replace(/\/+$/, '').toLowerCase();
    const token = (url.searchParams.get('token') || '').trim();
    if (!token) return null;

    if (path.endsWith('/reset-password') || path === 'reset-password') {
      return { mode: 'reset', token };
    }
    if (path.endsWith('/verify-email') || path === 'verify-email') {
      return { mode: 'verify', token };
    }
    if (path.endsWith('/activate') || path === 'activate') {
      return { mode: 'activate', token };
    }
    return null;
  } catch {
    return null;
  }
}
