import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { API_BASE_URL } from '@/api/client';

/** Pick a JPEG/PNG/WebP image (never forces camera-only ID paths — strictly for avatars, club logos, event posters). */
export async function pickAndUploadImage(
  endpoint: string,
  accessToken: string,
  aspect: [number, number] = [1, 1]
): Promise<Record<string, unknown> | null> {
  if (Platform.OS !== 'web') {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      throw new Error('Media library permission is required to choose an image.');
    }
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect,
    quality: 0.85,
  });
  if (result.canceled || !result.assets?.[0]) {
    return null;
  }
  const asset = result.assets[0];
  const form = new FormData();
  const mime = asset.mimeType || 'image/jpeg';
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const fileName = asset.fileName || `upload.${ext}`;

  if (Platform.OS === 'web') {
    const fetched = await fetch(asset.uri);
    const blob = await fetched.blob();
    form.append('file', blob, fileName);
  } else {
    form.append('file', { uri: asset.uri, name: fileName, type: mime } as unknown as Blob);
  }

  const res = await fetch(`${API_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  });
  if (!res.ok) {
    let msg = `Image upload failed (${res.status})`;
    try {
      const d = await res.json();
      if (typeof d?.detail === 'string') msg = d.detail;
    } catch {
      // ignore non-JSON
    }
    throw new Error(msg);
  }
  return (await res.json()) as Record<string, unknown>;
}
