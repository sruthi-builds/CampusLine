import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ImageStyle, Platform, StyleProp, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getAccessToken, resolveApiPath } from '../api/client';

interface Props {
  path: string; // e.g. /profile/avatar/{user_id} or /founder/id-queue/{id}/files/id_card
  style?: StyleProp<ImageStyle>;
  resizeMode?: 'cover' | 'contain';
  fallbackIcon?: React.ComponentProps<typeof Ionicons>['name'];
}

/**
 * Cross-platform authenticated image component for private AES-encrypted files and avatars.
 * Sends Bearer JWT on both native and web (web uses an ephemeral Blob URL cleaned up on unmount).
 */
export const AuthImage: React.FC<Props> = ({
  path,
  style,
  resizeMode = 'cover',
  fallbackIcon = 'image-outline',
}) => {
  const [src, setSrc] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    setSrc(null);

    (async () => {
      const tok = await getAccessToken();
      if (!active) return;
      if (!tok) {
        setFailed(true);
        return;
      }
      const fullUrl = resolveApiPath(path);

      if (Platform.OS === 'web') {
        try {
          const res = await fetch(fullUrl, { headers: { Authorization: `Bearer ${tok}` } });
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
  }, [path]);

  if (failed) {
    return (
      <View style={[style as any, { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E293B' }]}>
        <Ionicons name={fallbackIcon} size={22} color="#94A3B8" />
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
          : { uri: src, headers: token ? { Authorization: `Bearer ${token}` } : undefined }
      }
      style={style}
      resizeMode={resizeMode}
      onError={() => setFailed(true)}
    />
  );
};
