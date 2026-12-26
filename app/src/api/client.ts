import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '') || 'http://127.0.0.1:8000/api/v1';

const ACCESS_KEY = 'campusline_access_token';
const REFRESH_KEY = 'campusline_refresh_token';

async function readItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  }
  return SecureStore.getItemAsync(key);
}

async function writeItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function deleteItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

export const tokenStorage = {
  getAccess: () => readItem(ACCESS_KEY),
  getRefresh: () => readItem(REFRESH_KEY),
  saveTokens: async (access: string, refresh: string) => {
    await Promise.all([writeItem(ACCESS_KEY, access), writeItem(REFRESH_KEY, refresh)]);
  },
  clear: async () => {
    await Promise.all([deleteItem(ACCESS_KEY), deleteItem(REFRESH_KEY)]);
  },
};

export interface ApiError extends Error {
  status: number;
}

const REQUEST_TIMEOUT_MS = 20_000;

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { token?: string | null; timeoutMs?: number } = {}
): Promise<T> {
  const { token, headers, timeoutMs = REQUEST_TIMEOUT_MS, signal: externalSignal, ...rest } = options;
  const authHeader: Record<string, string> = {};
  if (token) authHeader.Authorization = `Bearer ${token}`;

  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...rest,
      signal: controller.signal,
      headers: {
        ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
        ...authHeader,
        ...(headers as Record<string, string> | undefined),
      },
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('Request timed out — check server connection and Wi-Fi.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === 'string') message = data.detail;
      else if (Array.isArray(data?.detail)) message = data.detail[0]?.msg || message;
    } catch {
      // ignore non-JSON error body
    }
    const err = new Error(message) as ApiError;
    err.status = res.status;
    throw err;
  }

  return res.json() as Promise<T>;
}

export async function fetchAuthorizedImageDataUrl(
  path: string,
  token: string,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<string> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('Image request timed out — check server connection and Wi-Fi.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw new Error(`Unable to fetch private file (${res.status})`);
  const blob = await res.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image stream'));
    reader.readAsDataURL(blob);
  });
}
