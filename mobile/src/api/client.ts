import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

const ACCESS_KEY = 'campusline_access_token';
const REFRESH_KEY = 'campusline_refresh_token';
const API_URL_KEY = 'campusline_api_base_url_v2';
const WALLET_CACHE_KEY = 'campusline_offline_wallet_v1';

export const DEFAULT_API_BASE_URL = 'https://campusline-api.onrender.com/api/v1';

function normalizeApiBaseUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (!clean) return DEFAULT_API_BASE_URL;
  if (clean.endsWith('/api/v1')) return clean;
  if (clean.endsWith('/api')) return `${clean}/v1`;
  return `${clean}/api/v1`;
}

function detectDefaultApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim()) {
    return normalizeApiBaseUrl(envUrl);
  }
  return DEFAULT_API_BASE_URL;
}

let cachedApiBaseUrl = detectDefaultApiUrl();

export async function loadSavedApiUrl(): Promise<string> {
  try {
    const envUrl = process.env.EXPO_PUBLIC_API_URL;
    // Always prefer explicit build-time EXPO_PUBLIC_API_URL unless user manually overrides via Server modal.
    const saved = await AsyncStorage.getItem(API_URL_KEY);
    if (saved) {
      cachedApiBaseUrl = normalizeApiBaseUrl(saved);
    } else if (envUrl && envUrl.trim()) {
      cachedApiBaseUrl = normalizeApiBaseUrl(envUrl);
    } else {
      cachedApiBaseUrl = DEFAULT_API_BASE_URL;
    }
  } catch {
    cachedApiBaseUrl = detectDefaultApiUrl();
  }
  return cachedApiBaseUrl;
}

export async function saveApiUrl(url: string): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) {
    cachedApiBaseUrl = detectDefaultApiUrl();
    try {
      await AsyncStorage.removeItem(API_URL_KEY);
    } catch {}
    return cachedApiBaseUrl;
  }
  cachedApiBaseUrl = normalizeApiBaseUrl(trimmed);
  try {
    await AsyncStorage.setItem(API_URL_KEY, cachedApiBaseUrl);
  } catch {}
  return cachedApiBaseUrl;
}

export function getApiBaseUrl(): string {
  return cachedApiBaseUrl;
}

export function getApiOrigin(): string {
  return getApiBaseUrl().replace(/\/api\/v1$/, '');
}

export function getWsBaseUrl(): string {
  return getApiBaseUrl().replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
}

export function resolveApiPath(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (cleanPath.startsWith('/api/v1/')) {
    return `${getApiOrigin()}${cleanPath}`;
  }
  return `${getApiBaseUrl()}${cleanPath}`;
}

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

export async function cacheWalletTickets(tickets: any[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      WALLET_CACHE_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), tickets })
    );
  } catch {}
}

export async function loadCachedWalletTickets(): Promise<{ savedAt: string | null; tickets: any[] }> {
  try {
    const raw = await AsyncStorage.getItem(WALLET_CACHE_KEY);
    if (!raw) return { savedAt: null, tickets: [] };
    return JSON.parse(raw);
  } catch {
    return { savedAt: null, tickets: [] };
  }
}

export function unwrapItems<T = any>(data: T[] | { items?: T[] } | null | undefined): T[] {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(status: number, message: string, data?: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let refreshInFlight: Promise<string | null> | null = null;

async function tryRefreshTokens(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refresh = await getRefreshToken();
    if (!refresh) return null;
    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refresh }),
      });
      if (!res.ok) {
        await clearTokens();
        return null;
      }
      const data = await res.json();
      await storeTokens(data.access_token, data.refresh_token);
      return data.access_token as string;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    body?: any;
    auth?: boolean;
    retryOn401?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const { method = 'GET', body, auth = true, retryOn401 = true, timeoutMs = 25000 } = options;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers: Record<string, string> = {};
  if (!isFormData && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (auth) {
    const token = await getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let res: Response;
  try {
    res = await fetch(resolveApiPath(path), {
      method,
      headers,
      signal: controller.signal,
      body: isFormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err: any) {
    if (timedOut) {
      throw new ApiError(0, 'Request timed out — please check your connection and try again.');
    }
    throw new ApiError(0, err?.message || 'Network error — could not reach the CampusLine server.');
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401 && auth && retryOn401) {
    const newAccess = await tryRefreshTokens();
    if (newAccess) {
      return apiRequest<T>(path, { method, body, auth, retryOn401: false, timeoutMs });
    }
  }

  if (res.status === 204) {
    return null as T;
  }

  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const detail =
      (parsed && typeof parsed === 'object' && (parsed.detail || parsed.message)) ||
      (typeof parsed === 'string' && parsed) ||
      `Request failed (${res.status})`;
    const message = Array.isArray(detail)
      ? detail[0]?.msg || 'Validation error'
      : String(detail);
    throw new ApiError(res.status, message, parsed);
  }
  return parsed as T;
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
      return new Intl.DateTimeFormat('en-IN', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    }
    if (mode === 'time') {
      return new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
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

export function formatRupees(paise: number | null | undefined): string {
  if (!paise || paise <= 0) return 'Free';
  const rs = paise / 100;
  return Number.isInteger(rs) ? `₹${rs}` : `₹${rs.toFixed(2)}`;
}
