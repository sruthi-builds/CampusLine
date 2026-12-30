import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { verificationApi } from '../api/services/verificationApi';
import type { PickedUploadFile } from '../api/multipart';
import type { VerificationStatusOut } from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

/**
 * Live College ID Card Verification (Backend V1 `POST /api/v1/verification/id-check`).
 *
 * Security & Integration 1 rules:
 * - Strictly live camera capture ONLY (`capture_source = "camera"`, NO gallery uploads).
 * - Synthetic web canvas fallback (I1-E2) has been removed completely.
 * - Blocks submission when `user.status === "rejected"` (BL-09 safeguard).
 * - Handles all 8 Backend V1 user statuses honestly.
 */
export const VerificationScreen: React.FC = () => {
  const { theme } = useTheme();
  const { user, refreshUser, logout } = useAuth();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<any>(null);

  const [statusData, setStatusData] = useState<VerificationStatusOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // Web live webcam stream ref (strictly real getUserMedia, never synthetic canvas!)
  const webVideoRef = useRef<any>(null);
  const webStreamRef = useRef<any>(null);
  const [webCamReady, setWebCamReady] = useState(false);

  const loadState = async () => {
    try {
      const st = await verificationApi.getStatus();
      setStatusData(st);
    } catch (e: any) {
      setError(e.message || 'Could not fetch verification status.');
    }
  };

  useEffect(() => {
    void loadState();
  }, []);

  const stopWebCamera = () => {
    if (webStreamRef.current) {
      try {
        webStreamRef.current.getTracks().forEach((t: any) => t.stop());
      } catch {}
      webStreamRef.current = null;
    }
    setWebCamReady(false);
  };

  useEffect(() => {
    return () => stopWebCamera();
  }, []);

  const startWebCamera = async () => {
    setError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError(
        'No live webcam API available in this browser. Please open CampusLine on your mobile phone or a browser with camera permissions to capture your physical College ID.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      webStreamRef.current = stream;
      setWebCamReady(true);
      setTimeout(() => {
        if (webVideoRef.current) {
          webVideoRef.current.srcObject = stream;
          webVideoRef.current.play?.().catch(() => {});
        }
      }, 60);
    } catch (err: any) {
      setError(
        `Camera access denied or unavailable (${err?.message || 'permission blocked'}). Live camera capture is required — gallery uploads and simulated images are not permitted.`
      );
    }
  };

  const captureWebFrameBlob = async (): Promise<PickedUploadFile> => {
    const video = webVideoRef.current;
    if (!video || !webStreamRef.current || !video.videoWidth) {
      throw new Error('Start your live webcam preview first before capturing your College ID.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to read frame from webcam.');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.88)
    );
    if (!blob || blob.size < 256) {
      throw new Error('Captured webcam image was empty. Hold your College ID steady and try again.');
    }
    stopWebCamera();
    return {
      name: `college_id_${Date.now()}.jpg`,
      mimeType: 'image/jpeg',
      size: blob.size,
      webFile: blob,
    };
  };

  const captureAndSubmit = async () => {
    // BL-09 frontend safeguard: never allow rejected accounts to hit /id-check
    if (user?.status === 'rejected') {
      setError('This account verification was rejected. Contact your College Administrator or Founder support.');
      return;
    }

    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      let uploadFile: PickedUploadFile;

      if (Platform.OS === 'web') {
        if (!webCamReady) {
          await startWebCamera();
          setBusy(false);
          return;
        }
        uploadFile = await captureWebFrameBlob();
      } else {
        if (!permission?.granted) {
          const perm = await requestPermission();
          if (!perm.granted) {
            throw new Error('Camera permission is required. Gallery uploads are disabled for security.');
          }
          setBusy(false);
          return;
        }
        const photo = await cameraRef.current?.takePictureAsync({ quality: 0.82 });
        if (!photo?.uri) {
          throw new Error('Could not capture photo from live camera.');
        }
        uploadFile = {
          uri: photo.uri,
          name: `college_id_${Date.now()}.jpg`,
          mimeType: 'image/jpeg',
        };
      }

      const res = await verificationApi.submitIdCheck(uploadFile);
      setInfo(res.message || 'College ID submitted successfully.');
      await Promise.all([refreshUser(), loadState()]);
    } catch (e: any) {
      setError(e.message || 'Verification upload failed.');
    } finally {
      setBusy(false);
    }
  };

  const currentStatus = user?.status ?? 'pending_id';
  const latest = statusData?.latest_submission;
  const checkFlags: string[] = Array.isArray(latest?.checks?.flags) ? latest!.checks!.flags : [];

  const isTerminalGate =
    currentStatus === 'rejected' ||
    currentStatus === 'disabled' ||
    currentStatus === 'graduated' ||
    currentStatus === 'pending_activation';

  const canCaptureId =
    currentStatus === 'pending_id' || currentStatus === 'retake';

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.bg }} contentContainerStyle={styles.container}>
      <View style={styles.headerRow}>
        <View>
          <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
            CAMPUS IDENTITY SECURITY
          </Text>
          <Text style={{ fontSize: 24, fontWeight: '900', color: theme.text }}>
            {isTerminalGate ? 'Account Status' : 'Live College ID Check'}
          </Text>
        </View>
        <TouchableOpacity onPress={logout} style={[styles.logoutBtn, { borderColor: theme.border }]}>
          <Ionicons name="log-out-outline" size={18} color={theme.danger} />
          <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12 }}>Log Out</Text>
        </TouchableOpacity>
      </View>

      {statusData?.verification_suspended && (
        <View style={[styles.warnBox, { marginBottom: 14 }]}>
          <Ionicons name="pause-circle" size={18} color="#D97706" />
          <Text style={{ color: '#D97706', flex: 1, fontWeight: '700', fontSize: 12.5 }}>
            Your college’s automatic verification is temporarily paused. New submissions enter administrator review.
          </Text>
        </View>
      )}

      {/* Terminal / Non-Capture Account Gates (BL-09 protects rejected!) */}
      {isTerminalGate && (
        <View style={[styles.statusCard, { backgroundColor: theme.card, borderColor: theme.danger }]}>
          <Ionicons
            name={currentStatus === 'graduated' ? 'school-outline' : 'lock-closed-outline'}
            size={36}
            color={currentStatus === 'graduated' ? theme.accent : theme.danger}
          />
          <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text, marginTop: 10 }}>
            {currentStatus === 'rejected'
              ? 'Verification Rejected'
              : currentStatus === 'disabled'
                ? 'Account Disabled'
                : currentStatus === 'graduated'
                  ? 'Account Graduated'
                  : 'Activation Pending'}
          </Text>
          <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 8, lineHeight: 20 }}>
            {currentStatus === 'rejected'
              ? latest?.review_reason ||
                'Your College ID verification was rejected. Resubmission is disabled for rejected accounts; contact your College Administrator or Founder support.'
              : currentStatus === 'disabled'
                ? user?.disabled_reason || 'Your account has been disabled by an administrator.'
                : currentStatus === 'graduated'
                  ? 'Your student graduation year has passed. Student club roles have been archived.'
                  : 'Please complete account activation from your college email link.'}
          </Text>
          <TouchableOpacity
            style={[styles.btn, { backgroundColor: theme.primary, marginTop: 18, width: '100%' }]}
            onPress={() => {
              void refreshUser();
              void loadState();
            }}
          >
            <Text style={styles.btnText}>Refresh Status</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Pending Manual Review (`id_review`) */}
      {currentStatus === 'id_review' && (
        <View style={[styles.statusCard, { backgroundColor: theme.card, borderColor: theme.warning }]}>
          <Ionicons name="hourglass-outline" size={34} color={theme.warning} />
          <Text style={{ fontSize: 18, fontWeight: '800', color: theme.text, marginTop: 8 }}>
            In Administrator / Founder Review Queue
          </Text>
          <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 6, lineHeight: 20 }}>
            Your encrypted live College ID photo has been securely stored and is awaiting review.
          </Text>
          {checkFlags.length > 0 && (
            <View style={{ marginTop: 12, width: '100%', padding: 12, borderRadius: 12, backgroundColor: theme.primarySoft }}>
              <Text style={{ fontWeight: '800', fontSize: 12, color: theme.text }}>Automated Quality Checks:</Text>
              {checkFlags.map((f, idx) => (
                <Text key={idx} style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                  • {f}
                </Text>
              ))}
            </View>
          )}
          <TouchableOpacity
            style={[styles.btn, { backgroundColor: theme.primary, marginTop: 16, width: '100%' }]}
            onPress={() => {
              void refreshUser();
              void loadState();
            }}
          >
            <Text style={styles.btnText}>Refresh Verification Status</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Live Camera ID Capture (`pending_id` or `retake`) */}
      {canCaptureId && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
          {currentStatus === 'retake' && latest?.review_reason ? (
            <View style={styles.warnBox}>
              <Ionicons name="warning" size={18} color="#DC2626" />
              <Text style={{ color: '#DC2626', flex: 1, fontWeight: '700', fontSize: 13 }}>
                Retake requested: {latest.review_reason}
              </Text>
            </View>
          ) : null}

          <Text style={{ fontSize: 15, color: theme.text, fontWeight: '800', marginBottom: 4 }}>
            Hold your physical College ID card clearly inside the frame
          </Text>
          <Text style={{ fontSize: 12.5, color: theme.textMuted, marginBottom: 14 }}>
            Gallery uploads are disabled for safety. Your ID photo is AES-encrypted at rest and every access is audit-logged.
          </Text>

          <View style={[styles.camFrame, { borderColor: theme.primary }]}>
            {Platform.OS !== 'web' && permission?.granted ? (
              <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
            ) : Platform.OS === 'web' && webCamReady ? (
              React.createElement('video', {
                ref: webVideoRef,
                autoPlay: true,
                playsInline: true,
                muted: true,
                style: { width: '100%', height: '100%', objectFit: 'cover' },
              })
            ) : (
              <View style={styles.camPlaceholder}>
                <Ionicons name="card-outline" size={56} color={theme.primary} />
                <Text style={{ color: theme.text, fontWeight: '800', marginTop: 8 }}>
                  {Platform.OS === 'web' ? 'Live Webcam Required' : 'Live Back Camera Required'}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4, textAlign: 'center' }}>
                  {Platform.OS === 'web'
                    ? 'Tap Start Live Webcam below to capture your physical College ID.'
                    : 'Tap Grant Camera Permission to capture your physical College ID.'}
                </Text>
              </View>
            )}
          </View>

          {info ? (
            <Text style={{ color: '#10B981', fontWeight: '700', marginTop: 10 }}>{info}</Text>
          ) : null}
          {error ? (
            <Text style={{ color: theme.danger, fontWeight: '700', marginTop: 10 }}>{error}</Text>
          ) : null}

          <TouchableOpacity
            style={[styles.btn, { backgroundColor: theme.primary, marginTop: 16 }]}
            onPress={captureAndSubmit}
            disabled={busy}
          >
            {busy ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <>
                <Ionicons name="camera" size={18} color="#FFF" />
                <Text style={styles.btnText}>
                  {Platform.OS === 'web'
                    ? webCamReady
                      ? 'Capture & Submit Live ID Card'
                      : 'Start Live Webcam'
                    : permission?.granted
                      ? 'Capture & Submit Live ID Card'
                      : 'Grant Camera Permission'}
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 52, maxWidth: 520, width: '100%', alignSelf: 'center' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1 },
  statusCard: { borderRadius: 26, padding: 24, borderWidth: 1.5, alignItems: 'center' },
  card: { borderRadius: 26, padding: 20, borderWidth: 1.2 },
  warnBox: { flexDirection: 'row', gap: 8, backgroundColor: 'rgba(220,38,38,0.1)', padding: 12, borderRadius: 12, marginBottom: 12, alignItems: 'center' },
  camFrame: { height: 260, borderRadius: 20, borderWidth: 2, overflow: 'hidden', justifyContent: 'center', alignItems: 'center', backgroundColor: '#0F172A24' },
  camPlaceholder: { alignItems: 'center', padding: 20 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: 14 },
  btnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
});
