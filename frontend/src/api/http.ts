import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import type { FestPassPurchaseOut, TokenResponse, UserOut, WalletTicketOut } from './types';

export const API_V1_PREFIX = '/api/v1';

const ACCESS_KEY = 'campusline_v1_access_token';
const REFRESH_KEY = 'campusline_v1_refresh_token';
const API_URL_KEY = 'campusline_api_base_url';
const USER_CACHE_KEY = 'campusline_v1_offline_user';
const WALLET_CACHE_KEY = 'campusline_v1_offline_wallet';
const FEST_PASSES_CACHE_KEY = 'campusline_v1_offline_fest_passes';

/**
 * Normalizes an API server URL to its host origin (no trailing slash, no trailing `/api/v1`).
 * Accepts both `https://campusline-api.onrender.com` and `https://campusline-api.onrender.com/api/v1`
 * (as well as local dev URLs such as `http://localhost:8001` or `http://192.168.1.10:8001/api/v1`).
 */
export function normalizeApiBaseUrl(rawUrl: string): string {
  let clean = (rawUrl || '').trim();
  if (!clean) return '';
  clean = clean.replace(/\/+$/, '');
  while (/\/api\/v1$/i.test(clean)) {
    clean = clean.replace(/\/api\/v1$/i, '').replace(/\/+$/, '');
  }
  return clean;
}

export function isProductionBuild(): boolean {
  if (typeof __DEV__ !== 'undefined') {
    return !__DEV__;
  }
  return process.env.NODE_ENV === 'production';
}

export function isLocalOrLanApiUrl(url: string): boolean {
  const normalized = normalizeApiBaseUrl(url);
  if (!normalized) return false;
  let host = '';
  try {
    host = new URL(normalized).hostname.toLowerCase();
  } catch {
    const match = normalized.match(/^[a-z]+:\/\/(\[[^\]]+\]|[^/:?#]+)/i);
    host = (match?.[1] || '').toLowerCase();
  }
  if (!host) return false;
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

/**
 * Prevents stale localhost, Android emulator, or LAN-IP overrides stored in AsyncStorage
 * from hijacking a production build configured with a deployed HTTPS `EXPO_PUBLIC_API_URL`.
 */
export function shouldIgnoreSavedOverride(
  savedUrl: string,
  options?: { isProd?: boolean; envUrl?: string }
): boolean {
  const cleanSaved = normalizeApiBaseUrl(savedUrl);
  if (!cleanSaved) return true;
  const prod = options?.isProd ?? isProductionBuild();
  const rawEnv = options?.envUrl !== undefined ? options.envUrl : process.env.EXPO_PUBLIC_API_URL || '';
  const cleanEnv = normalizeApiBaseUrl(rawEnv);
  const hasRemoteHttpsEnv = Boolean(
    cleanEnv && /^https:\/\//i.test(cleanEnv) && !isLocalOrLanApiUrl(cleanEnv)
  );
  return prod && hasRemoteHttpsEnv && isLocalOrLanApiUrl(cleanSaved);
}

export function detectDefaultApiUrl(): string {
  const envUrl = normalizeApiBaseUrl(process.env.EXPO_PUBLIC_API_URL || '');
  if (envUrl) return envUrl;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const host = window.location.hostname || 'localhost';
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    if (window.location.port === '8000' || window.location.port === '8001') {
      return normalizeApiBaseUrl(`${proto}//${window.location.host}`);
    }
    return normalizeApiBaseUrl(`${proto}//${host}:8001`);
  }
  // Android emulator uses 10.0.2.2; physical phones configure laptop LAN IP on Login/Settings
  return Platform.OS === 'android' ? 'http://10.0.2.2:8001' : 'http://localhost:8001';
}

let cachedApiBaseUrl = detectDefaultApiUrl();

export async function loadSavedApiUrl(): Promise<string> {
  const defaultUrl = detectDefaultApiUrl();
  cachedApiBaseUrl = defaultUrl;
  try {
    const saved = await AsyncStorage.getItem(API_URL_KEY);
    if (saved) {
      const cleanSaved = normalizeApiBaseUrl(saved);
      if (shouldIgnoreSavedOverride(cleanSaved)) {
        await AsyncStorage.removeItem(API_URL_KEY);
      } else if (cleanSaved) {
        cachedApiBaseUrl = cleanSaved;
      }
    }
  } catch {}
  return cachedApiBaseUrl;
}

export async function saveApiUrl(url: string): Promise<string> {
  const clean = normalizeApiBaseUrl(url);
  if (!clean) {
    return resetApiUrl();
  }
  if (shouldIgnoreSavedOverride(clean)) {
    cachedApiBaseUrl = detectDefaultApiUrl();
    try {
      await AsyncStorage.removeItem(API_URL_KEY);
    } catch {}
    return cachedApiBaseUrl;
  }
  cachedApiBaseUrl = clean;
  try {
    await AsyncStorage.setItem(API_URL_KEY, cachedApiBaseUrl);
  } catch {}
  return cachedApiBaseUrl;
}

export async function resetApiUrl(): Promise<string> {
  cachedApiBaseUrl = detectDefaultApiUrl();
  try {
    await AsyncStorage.removeItem(API_URL_KEY);
  } catch {}
  return cachedApiBaseUrl;
}

export function getApiBaseUrl(): string {
  return cachedApiBaseUrl;
}

export function getWsBaseUrl(): string {
  return getApiBaseUrl().replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
}

/**
 * Normalizes any endpoint path to Backend V1's `/api/v1` mount point while preserving
 * root health probes (`/healthz`, `/readyz`) and preventing duplicate `/api/v1` prefixes.
 */
export function resolveV1Path(path: string): string {
  if (!path) return API_V1_PREFIX;
  let normalized = path.trim();
  if (!normalized) return API_V1_PREFIX;
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  while (/^\/api\/v1(\/|$|\?)/i.test(normalized)) {
    normalized = normalized.replace(/^\/api\/v1/i, '') || '/';
  }
  if (
    normalized === '/healthz' ||
    normalized.startsWith('/healthz?') ||
    normalized === '/readyz' ||
    normalized.startsWith('/readyz?')
  ) {
    return normalized;
  }
  if (normalized === '/') return API_V1_PREFIX;
  return `${API_V1_PREFIX}${normalized}`;
}

export function buildV1Url(path: string): string {
  return `${getApiBaseUrl()}${resolveV1Path(path)}`;
}

export function buildQuery(params: Record<string, string | number | boolean | null | undefined>): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

// ---------------------------------------------------------------------------
// Secure Token Storage & Offline Caches
// ---------------------------------------------------------------------------

export async function storeTokens(access: string, refresh: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACCESS_KEY, access);
      window.localStorage.setItem(REFRESH_KEY, refresh);
    }
    return;
  }
  await SecureStore.setItemAsync(ACCESS_KEY, access);
  await SecureStore.setItemAsync(REFRESH_KEY, refresh);
}

export async function getAccessToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' ? window.localStorage.getItem(ACCESS_KEY) : null;
  }
  return SecureStore.getItemAsync(ACCESS_KEY);
}

export async function getRefreshToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' ? window.localStorage.getItem(REFRESH_KEY) : null;
  }
  return SecureStore.getItemAsync(REFRESH_KEY);
}

export async function clearTokens(): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ACCESS_KEY);
      window.localStorage.removeItem(REFRESH_KEY);
    }
    return;
  }
  await SecureStore.deleteItemAsync(ACCESS_KEY);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}

export async function cacheUserSummary(user: UserOut): Promise<void> {
  try {
    await AsyncStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
  } catch {}
}

export async function loadCachedUserSummary(): Promise<UserOut | null> {
  try {
    const raw = await AsyncStorage.getItem(USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as UserOut) : null;
  } catch {
    return null;
  }
}

export async function clearCachedUserSummary(): Promise<void> {
  try {
    await AsyncStorage.removeItem(USER_CACHE_KEY);
  } catch {}
}

export async function cacheWalletTickets(tickets: WalletTicketOut[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      WALLET_CACHE_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), tickets })
    );
  } catch {}
}

export async function loadCachedWalletTickets(): Promise<{ savedAt: string | null; tickets: WalletTicketOut[] }> {
  try {
    const raw = await AsyncStorage.getItem(WALLET_CACHE_KEY);
    if (!raw) return { savedAt: null, tickets: [] };
    return JSON.parse(raw);
  } catch {
    return { savedAt: null, tickets: [] };
  }
}

export async function cacheFestPasses(passes: FestPassPurchaseOut[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      FEST_PASSES_CACHE_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), passes })
    );
  } catch {}
}

export async function loadCachedFestPasses(): Promise<{ savedAt: string | null; passes: FestPassPurchaseOut[] }> {
  try {
    const raw = await AsyncStorage.getItem(FEST_PASSES_CACHE_KEY);
    if (!raw) return { savedAt: null, passes: [] };
    return JSON.parse(raw);
  } catch {
    return { savedAt: null, passes: [] };
  }
}

// ---------------------------------------------------------------------------
// Error Extraction & Single-Flight 401 Refresh (with BL-03 Re-hydration Hook)
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  status: number;
  data: any;
  isNetworkError: boolean;

  constructor(status: number, message: string, data?: any, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.isNetworkError = isNetworkError;
  }
}

export function extractFastApiDetail(parsed: any, status: number): string {
  if (parsed && typeof parsed === 'object') {
    const detail = parsed.detail ?? parsed.message;
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0];
      if (typeof first === 'string') return first;
      if (first && typeof first === 'object') {
        const loc = Array.isArray(first.loc) ? first.loc.filter((x: any) => x !== 'body').join('.') : '';
        return loc ? `${loc}: ${first.msg || 'Invalid value'}` : String(first.msg || 'Validation error');
      }
    }
  }
  if (typeof parsed === 'string' && parsed.trim()) return parsed.slice(0, 260);
  return `Request failed (${status})`;
}

type SessionHook = (newUser: UserOut | null) => void;
let sessionRefreshedHook: SessionHook | null = null;
let sessionExpiredHook: (() => void) | null = null;

export function registerSessionHooks(opts: {
  onRefreshed?: SessionHook;
  onExpired?: () => void;
}): void {
  sessionRefreshedHook = opts.onRefreshed ?? null;
  sessionExpiredHook = opts.onExpired ?? null;
}

/**
 * Single-flight token refresh mutex.
 *
 * Known Backend V1 workaround (BL-03):
 * `POST /api/v1/auth/refresh` commits before serializing `user`, so PostgreSQL
 * `SET LOCAL` RLS resets and `user.student_profile` / `user.faculty_profile`
 * come back `null`. We store the rotated tokens immediately and follow up with
 * `GET /api/v1/auth/me` so profiles remain intact.
 */
let inflightRefresh: Promise<string | null> | null = null;

export async function refreshAccessTokenSingleFlight(): Promise<string | null> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const refresh = await getRefreshToken();
    if (!refresh) return null;
    try {
      const res = await fetch(buildV1Url('/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refresh }),
      });

      if (res.status === 401 || res.status === 403) {
        await clearTokens();
        await clearCachedUserSummary();
        sessionExpiredHook?.();
        return null;
      }
      if (!res.ok) {
        return null;
      }

      const data = (await res.json()) as TokenResponse;
      if (!data?.access_token || !data?.refresh_token) return null;
      await storeTokens(data.access_token, data.refresh_token);

      // BL-03 workaround: hydrate fresh `/auth/me` so student_profile/faculty_profile are not null
      try {
        const meRes = await fetch(buildV1Url('/auth/me'), {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${data.access_token}`,
          },
        });
        if (meRes.ok) {
          const freshUser = (await meRes.json()) as UserOut;
          await cacheUserSummary(freshUser);
          sessionRefreshedHook?.(freshUser);
        } else if (data.user) {
          sessionRefreshedHook?.(data.user);
        }
      } catch {
        // Offline right after refresh — keep existing cached user intact
      }

      return data.access_token;
    } catch {
      // Network error — do NOT clear stored tokens so offline Wallet keeps working!
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

// ---------------------------------------------------------------------------
// Core JSON Request Function
// ---------------------------------------------------------------------------

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: any;
  auth?: boolean;
  retryOn401?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function apiRequest<T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, retryOn401 = true, headers: extraHeaders, signal } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extraHeaders,
  };
  if (body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = await getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(buildV1Url(path), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'Unable to reach CampusLine server. Check your connection or API URL.', err, true);
  }

  if (res.status === 401 && auth && retryOn401) {
    const newAccess = await refreshAccessTokenSingleFlight();
    if (newAccess) {
      return apiRequest<T>(path, { method, body, auth, retryOn401: false, headers: extraHeaders, signal });
    }
  }

  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    throw new ApiError(res.status, extractFastApiDetail(parsed, res.status), parsed, false);
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// Timezone-Aware Date & Currency Formatting Helpers
// ---------------------------------------------------------------------------

export function getUserTimezone(user?: UserOut | null): string {
  return user?.college?.timezone || 'Asia/Kolkata';
}

export function formatCollegeTime(
  isoString: string | null | undefined,
  timeZone: string = 'Asia/Kolkata',
  mode: 'full' | 'date' | 'time' | 'short' = 'short'
): string {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    if (mode === 'date') {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone,
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(d);
    }
    if (mode === 'time') {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(d);
    }
    if (mode === 'full') {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone,
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZoneName: 'short',
      }).format(d);
    }
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return isoString;
  }
}

/** Returns YYYY-MM-DD strictly in the college's IANA timezone (fixes UTC day-bucketing bug). */
export function getCollegeDayKey(dateOrIso: Date | string, timeZone: string = 'Asia/Kolkata'): string {
  const d = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
  if (isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const day = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${day}`;
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatRupees(paise: number, currency: string = 'INR'): string {
  if (!paise || paise <= 0) return 'Free';
  const rs = paise / 100;
  const symbol = currency.toUpperCase() === 'INR' ? '₹' : `${currency.toUpperCase()} `;
  return Number.isInteger(rs) ? `${symbol}${rs}` : `${symbol}${rs.toFixed(2)}`;
}
