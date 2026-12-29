import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest } from '../api/client';
import { CityRiverBackdrop } from '../components/art/CityRiverBackdrop';
import { isCollegeVerified, useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

/**
 * Unified single-ID camera-only verification wired to POST /api/v1/verification/id-check.
 * Never allows gallery uploads, never requires a live selfie, and never fabricates placeholder ID images.
 */
export const VerificationScreen: React.FC = () => {
  const { theme } = useTheme();
  const { user, refreshUser, logout } = useAuth();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);

  const [idUri, setIdUri] = useState<string | null>(null);
  const [idBlob, setIdBlob] = useState<Blob | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const collegeOk = isCollegeVerified(user);
  const needsCapture = collegeOk && (user?.status === 'pending_id' || user?.status === 'retake');

  const captureWebCamera = async (): Promise<{ uri: string; blob: Blob } | null> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Camera is not available in this browser. Open CampusLine on a device with a camera.');
      return null;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    try {
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
      );
      if (!blob) return null;
      return { uri: URL.createObjectURL(blob), blob };
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  };

  const handleOpenOrCapture = async () => {
    setError(null);
    if (Platform.OS === 'web') {
      try {
        const captured = await captureWebCamera();
        if (captured) {
          setIdUri(captured.uri);
          setIdBlob(captured.blob);
        }
      } catch (e: any) {
        setError(e?.message || 'Camera permission was denied or no camera was detected.');
      }
      return;
    }
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setError('Camera access is required to capture your physical college ID card.');
        return;
      }
    }
    setCameraOpen(true);
  };

  const takeNativePhoto = async () => {
    if (!cameraRef.current) return;
    try {
      const pic = await cameraRef.current.takePictureAsync({ quality: 0.82 });
      if (pic?.uri) {
        setIdUri(pic.uri);
        setCameraOpen(false);
      }
    } catch (e: any) {
      setError(e?.message || 'Could not capture photo.');
    }
  };

  const handleSubmit = async () => {
    if (!idUri) {
      setError('Capture a live photo of your physical college ID card first.');
      return;
    }
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const form = new FormData();
      if (Platform.OS === 'web' && idBlob) {
        form.append('id_card', idBlob, 'college_id.jpg');
      } else {
        form.append('id_card', {
          uri: idUri,
          name: 'college_id.jpg',
          type: 'image/jpeg',
        } as any);
      }
      form.append('capture_source', 'camera');
      form.append('liveness_confirmed', 'false');

      const res = await apiRequest<any>('/verification/id-check', {
        method: 'POST',
        body: form,
      });
      setResultMsg(res?.message || 'College ID submitted successfully.');
      await refreshUser();
    } catch (e: any) {
      setError(e?.message || 'ID submission failed. Please retake a clear photo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <CityRiverBackdrop isDark={theme.isDark} />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.topRow}>
          <Text style={styles.brand}>CampusLine Verification</Text>
          <TouchableOpacity onPress={logout} style={[styles.logoutBtn, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}>
            <Ionicons name="log-out-outline" size={16} color={theme.text} />
            <Text style={{ color: theme.text, fontWeight: '700', fontSize: 12 }}>Log Out</Text>
          </TouchableOpacity>
        </View>

        <View style={[styles.card, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}>
          {!collegeOk ? (
            <View style={{ gap: 12 }}>
              <Ionicons name="time-outline" size={38} color={theme.accent} />
              <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text }}>
                Institution Pending Verification
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                {user?.college?.verification_state === 'suspended'
                  ? 'Your institution is currently suspended by CampusLine Founders.'
                  : 'Your institution has not yet been approved by a CampusLine Founder. Access will unlock automatically once approved.'}
              </Text>
              <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary }]} onPress={refreshUser}>
                <Text style={styles.btnText}>Check Status Again</Text>
              </TouchableOpacity>
            </View>
          ) : !needsCapture ? (
            <View style={{ gap: 12 }}>
              <Ionicons
                name={user?.status === 'rejected' || user?.status === 'disabled' ? 'alert-circle-outline' : 'hourglass-outline'}
                size={38}
                color={user?.status === 'rejected' || user?.status === 'disabled' ? theme.danger : theme.accent}
              />
              <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text }}>
                Account Status: {user?.status?.replace('_', ' ').toUpperCase()}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                {user?.disabled_reason ||
                  resultMsg ||
                  'Your account is currently awaiting review or activation. Refresh once updated.'}
              </Text>
              <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary }]} onPress={refreshUser}>
                <Text style={styles.btnText}>Refresh Account Status</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Ionicons name="id-card-outline" size={28} color={theme.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text }}>Capture Your College ID</Text>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                    Camera-only · encrypted privately · also sets your initial profile avatar
                  </Text>
                </View>
              </View>

              {error ? (
                <View style={styles.errBox}>
                  <Text style={{ color: '#DC2626', fontWeight: '700', fontSize: 12.5 }}>{error}</Text>
                </View>
              ) : null}
              {resultMsg ? (
                <View style={styles.okBox}>
                  <Text style={{ color: '#059669', fontWeight: '700', fontSize: 12.5 }}>{resultMsg}</Text>
                </View>
              ) : null}

              {cameraOpen && Platform.OS !== 'web' ? (
                <View style={styles.cameraWrap}>
                  <CameraView ref={cameraRef} style={styles.camera} facing="back" />
                  <View style={styles.camActions}>
                    <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card }]} onPress={() => setCameraOpen(false)}>
                      <Text style={{ color: theme.text, fontWeight: '800' }}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]} onPress={takeNativePhoto}>
                      <Text style={styles.btnText}>Capture Photo</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : idUri ? (
                <View style={{ gap: 10 }}>
                  <Image source={{ uri: idUri }} style={styles.preview} resizeMode="cover" />
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]} onPress={handleOpenOrCapture}>
                      <Text style={{ color: theme.text, fontWeight: '800' }}>Retake</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.btn, { flex: 1.5, backgroundColor: theme.success }]} onPress={handleSubmit} disabled={busy}>
                      {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.btnText}>Submit & Activate</Text>}
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <TouchableOpacity style={[styles.captureBox, { borderColor: theme.primary, backgroundColor: theme.card }]} onPress={handleOpenOrCapture}>
                  <Ionicons name="camera" size={38} color={theme.primary} />
                  <Text style={{ color: theme.text, fontWeight: '900', fontSize: 15, marginTop: 8 }}>
                    Open Camera for College ID
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12, textAlign: 'center', marginTop: 4 }}>
                    No gallery uploads, no selfie required. Your original ID stays AES-256-GCM encrypted and private.
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flexGrow: 1, padding: 18, paddingTop: 48, maxWidth: 540, width: '100%', alignSelf: 'center' },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  brand: { color: '#FFF', fontSize: 20, fontWeight: '900', textShadowColor: 'rgba(15,23,42,0.6)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  card: { borderRadius: 24, padding: 20, borderWidth: 1 },
  captureBox: { borderWidth: 2, borderStyle: 'dashed', borderRadius: 18, padding: 28, alignItems: 'center', justifyContent: 'center' },
  cameraWrap: { borderRadius: 18, overflow: 'hidden', gap: 10 },
  camera: { width: '100%', height: 260 },
  camActions: { flexDirection: 'row', gap: 10 },
  preview: { width: '100%', height: 210, borderRadius: 16, backgroundColor: '#1E293B' },
  btn: { paddingVertical: 13, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: '#FFF', fontWeight: '800', fontSize: 14 },
  errBox: { backgroundColor: 'rgba(220,38,38,0.12)', padding: 10, borderRadius: 12 },
  okBox: { backgroundColor: 'rgba(5,150,105,0.12)', padding: 10, borderRadius: 12 },
});
