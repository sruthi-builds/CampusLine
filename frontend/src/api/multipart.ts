import { Platform, Share } from 'react-native';
import { File as ExpoFile, Paths } from 'expo-file-system';
import {
  ApiError,
  buildV1Url,
  extractFastApiDetail,
  getAccessToken,
  refreshAccessTokenSingleFlight,
} from './http';

export interface PickedUploadFile {
  uri?: string;
  name: string;
  mimeType: string;
  size?: number | null;
  webFile?: globalThis.File | Blob;
}

export interface FileValidationRule {
  maxBytes: number;
  allowedExtensions?: string[];
  allowedMimePrefixes?: string[];
  allowedExactMimes?: string[];
}

export const IMAGE_UPLOAD_RULE: FileValidationRule = {
  maxBytes: 10 * 1024 * 1024, // 10 MB
  allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp'],
  allowedExactMimes: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
};

export const BULK_IMPORT_FILE_RULE: FileValidationRule = {
  maxBytes: 5 * 1024 * 1024, // 5 MB
  allowedExtensions: ['.csv', '.xlsx'],
  allowedExactMimes: [
    'text/csv',
    'application/csv',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
};

export const INSTITUTION_DOC_RULE: FileValidationRule = {
  maxBytes: 10 * 1024 * 1024, // 10 MB
  allowedExtensions: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  allowedExactMimes: ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
};

/**
 * Validates size & extension/MIME client-side before sending multipart upload.
 * Protects Backend V1's unbounded `await upload.read()` from OOM on oversized files.
 */
export function validatePickedFile(file: PickedUploadFile, rule: FileValidationRule): void {
  if (typeof file.size === 'number' && file.size > rule.maxBytes) {
    const mb = (rule.maxBytes / (1024 * 1024)).toFixed(0);
    throw new Error(`File "${file.name}" exceeds the ${mb} MB upload limit.`);
  }
  const lowerName = (file.name || '').toLowerCase();
  const extOk =
    !rule.allowedExtensions ||
    rule.allowedExtensions.some((ext) => lowerName.endsWith(ext));
  const mime = (file.mimeType || '').toLowerCase();
  const mimeOk =
    (!rule.allowedExactMimes && !rule.allowedMimePrefixes) ||
    (rule.allowedExactMimes?.includes(mime) ?? false) ||
    (rule.allowedMimePrefixes?.some((p) => mime.startsWith(p)) ?? false);

  if (!extOk && !mimeOk) {
    throw new Error(
      `Unsupported file format (${file.name}). Allowed: ${(rule.allowedExtensions || []).join(', ')}`
    );
  }
}

export function appendFileToFormData(formData: FormData, fieldName: string, file: PickedUploadFile): void {
  if (Platform.OS === 'web') {
    if (file.webFile) {
      formData.append(fieldName, file.webFile, file.name);
      return;
    }
    throw new Error('Missing browser File/Blob payload for multipart upload.');
  }
  if (!file.uri) {
    throw new Error('Missing native file URI for multipart upload.');
  }
  formData.append(fieldName, {
    uri: file.uri,
    name: file.name,
    type: file.mimeType || 'application/octet-stream',
  } as any);
}

/**
 * Uploads multipart/form-data to Backend V1 without manually overriding Content-Type
 * so fetch generates the multipart boundary cleanly across iOS, Android, and Web.
 */
export async function uploadMultipart<T = any>(
  path: string,
  formData: FormData,
  options: {
    auth?: boolean;
    retryOn401?: boolean;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const { auth = true, retryOn401 = true, headers: extraHeaders, signal } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extraHeaders,
  };
  if (auth) {
    const token = await getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(buildV1Url(path), {
      method: 'POST',
      headers,
      body: formData,
      signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'Upload failed — unable to reach CampusLine server.', err, true);
  }

  if (res.status === 401 && auth && retryOn401) {
    const refreshed = await refreshAccessTokenSingleFlight();
    if (refreshed) {
      return uploadMultipart<T>(path, formData, {
        auth,
        retryOn401: false,
        headers: extraHeaders,
        signal,
      });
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

/**
 * Cross-platform file picker using native Expo SDK 58 `File.pickFileAsync` on iOS/Android
 * (zero extra native pods!) and `<input type="file">` on Web.
 */
export async function pickLocalFile(options: {
  acceptWeb: string;
  mimeTypesNative: string[];
}): Promise<PickedUploadFile | null> {
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') return null;
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = options.acceptWeb;
      input.onchange = () => {
        const f = input.files?.[0];
        if (!f) {
          resolve(null);
          return;
        }
        resolve({
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          size: f.size,
          webFile: f,
        });
      };
      input.oncancel = () => resolve(null);
      input.click();
    });
  }

  const picked = await ExpoFile.pickFileAsync({
    multipleFiles: false,
    mimeTypes: options.mimeTypesNative,
  });
  if (!picked || (picked as any).canceled) return null;
  const nativeFile = ((picked as any).result ?? picked) as ExpoFile;
  if (!nativeFile?.uri) return null;
  const name = nativeFile.name || `upload${nativeFile.extension || ''}`;
  const lower = name.toLowerCase();
  const inferredMime =
    (nativeFile as any).type ||
    (lower.endsWith('.csv')
      ? 'text/csv'
      : lower.endsWith('.xlsx')
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : lower.endsWith('.pdf')
          ? 'application/pdf'
          : lower.endsWith('.png')
            ? 'image/png'
            : lower.endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg');

  return {
    uri: nativeFile.uri,
    name,
    mimeType: inferredMime,
    size: typeof (nativeFile as any).size === 'number' ? (nativeFile as any).size : null,
  };
}

/**
 * Authenticated binary export downloader (CSV / XLSX / PDF).
 * Never uses unauthenticated `Linking.openURL()` which triggers 401 on protected routes!
 */
export async function downloadAuthenticatedFile(
  path: string,
  filename: string,
  mimeType: string = 'text/csv',
  retryOn401: boolean = true
): Promise<{ ok: boolean; localUri?: string }> {
  const token = await getAccessToken();
  if (!token) {
    throw new ApiError(401, 'Sign in required to download protected files.');
  }
  const fullUrl = buildV1Url(path);

  if (Platform.OS === 'web') {
    const res = await fetch(fullUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401 && retryOn401) {
      const refreshed = await refreshAccessTokenSingleFlight();
      if (refreshed) return downloadAuthenticatedFile(path, filename, mimeType, false);
    }
    if (!res.ok) {
      const text = await res.text();
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {}
      throw new ApiError(res.status, extractFastApiDetail(parsed, res.status), parsed);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  }

  // Native iOS / Android: authenticated download into Expo cache + native preview/share sheet
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const target = new ExpoFile(Paths.cache, `${Date.now()}_${safeName}`);
  try {
    const downloaded = await ExpoFile.downloadFileAsync(fullUrl, target, {
      headers: { Authorization: `Bearer ${token}` },
      idempotent: true,
    });
    try {
      const canPrev = await downloaded.canPreview({ mimeType });
      if (canPrev) {
        await downloaded.preview({ title: filename, mimeType });
      } else {
        await Share.share({ url: downloaded.uri, title: filename });
      }
    } catch {
      await Share.share({ url: downloaded.uri, title: filename });
    }
    return { ok: true, localUri: downloaded.uri };
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (msg.includes('401') && retryOn401) {
      const refreshed = await refreshAccessTokenSingleFlight();
      if (refreshed) return downloadAuthenticatedFile(path, filename, mimeType, false);
    }
    throw new ApiError(0, `Could not download ${filename}: ${msg}`, err);
  }
}
