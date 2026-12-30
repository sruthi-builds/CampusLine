import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ImageStyle, Platform, StyleProp, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  buildV1Url,
  getAccessToken,
  refreshAccessTokenSingleFlight,
} from '../api/http';

interface Props {
  /** Relative or /api/v1 path, e.g. `/founder/id-queue/{id}/files/id_card` */
  path: string;
  style?: StyleProp<ImageStyle>;
  resizeMode?: 'cover' | 'contain';
  cacheKey?: string | number;
}

/**
 * Cross-platform authenticated image component for AES-encrypted ID cards, avatars,
 * club logos, and event posters.
 * - Prefixes `/api/v1` via `buildV1Url`
 * - Retries once on 401 via single-flight refresh
 * - Never writes `no-store` private ID cards to disk cache
 * - Shows a clear fallback placeholder on error instead of spinning indefinitely
 */
export const AuthImage: React.FC<Props> = ({ path, style, resizeMode = 'cover', cacheKey }) => {
  const [src, setSrc] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [retriedNative, setRetriedNative] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setSrc(null);
    setFailed(false);
    setRetriedNative(false);

    (async () => {
      const tok = await getAccessToken();
      if (!active) return;
      if (!tok) {
        setFailed(true);
        return;
      }
      const fullUrl = buildV1Url(path);

      if (Platform.OS === 'web') {
        try {
          let res = await fetch(fullUrl, {
            headers: { Authorization: `Bearer ${tok}` },
            cache: 'no-store',
          });
          if (res.status === 401) {
            const refreshed = await refreshAccessTokenSingleFlight();
            if (refreshed && active) {
              res = await fetch(fullUrl, {
                headers: { Authorization: `Bearer ${refreshed}` },
                cache: 'no-store',
              });
            }
          }
          if (!res.ok) {
            if (active) setFailed(true);
            return;
          }
          const blob = await res.blob();
          objectUrl = URL.createObjectURL(blob);
          if (active) setSrc(objectUrl);
        } catch {
          if (active) setFailed(true);
        }
      } else {
        setToken(tok);
        setSrc(fullUrl);
      }
    })();

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, cacheKey]);

  const handleNativeError = async () => {
    if (Platform.OS === 'web' || retriedNative) {
      setFailed(true);
      return;
    }
    setRetriedNative(true);
    const refreshed = await refreshAccessTokenSingleFlight();
    if (refreshed) {
      setToken(refreshed);
      const base = buildV1Url(path);
      const sep = base.includes('?') ? '&' : '?';
      setSrc(`${base}${sep}_rt=${Date.now()}`);
    } else {
      setFailed(true);
    }
  };

  if (failed) {
    return (
      <View
        style={[
          style as any,
          { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E293B', padding: 8 },
        ]}
      >
        <Ionicons name="image-outline" size={22} color="#64748B" />
        <Text style={{ color: '#94A3B8', fontSize: 10, fontWeight: '700', marginTop: 4 }}>
          Image unavailable
        </Text>
      </View>
    );
  }

  if (!src) {
    return (
      <View style={[style as any, { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E293B' }]}>
        <ActivityIndicator color="#38BDF8" />
      </View>
    );
  }

  return (
    <Image
      source={
        Platform.OS === 'web'
          ? { uri: src }
          : {
              uri: src,
              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
              cache: 'reload',
            }
      }
      style={style}
      resizeMode={resizeMode}
      onError={handleNativeError}
    />
  );
};
