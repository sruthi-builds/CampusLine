import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router, useNavigation } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { isCollegeVerified, useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

interface StatusResp {
  user_role?: string;
  user_status: string;
  id_submitted?: boolean;
  id_photo_locked?: boolean;
  college_verified?: boolean;
  college_verification_state?: 'verified' | 'unverified' | 'suspended';
  verification_suspended?: boolean;
}

interface SubmitResp {
  id: string;
  user_status: string;
  verification_status?: string;
  message?: string;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export default function IDCheckScreen() {
  const { user, accessToken, refreshUser } = useAuth();
  const t = useDestination('campus');
  const navigation = useNavigation();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const submittedRef = useRef(false);
  const submittingRef = useRef(false);

  const [checkingStatus, setCheckingStatus] = useState(true);
  const [step, setStep] = useState<'id' | 'review'>('id');
  const [idUri, setIdUri] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasUnsavedCapture = Boolean(idUri);

  // Never reopen camera capture if user already submitted / is already active.
  useEffect(() => {
    let active = true;
    const checkExisting = async () => {
      if (user && !isCollegeVerified(user)) {
        submittedRef.current = true;
        router.replace('/college-pending');
        return;
      }
      if (!accessToken) {
        if (active) setCheckingStatus(false);
        return;
      }
      try {
        const st = await apiRequest<StatusResp>('/verification/status', { token: accessToken });
        if (!active) return;
        if (st.college_verified === false) {
          submittedRef.current = true;
          router.replace(
            st.college_verification_state === 'suspended'
              ? '/college-pending?state=suspended'
              : '/college-pending?state=unverified'
          );
          return;
        }
        if (st.user_status === 'active' || user?.role === 'founder') {
          submittedRef.current = true;
          router.replace('/home');
          return;
        }
        if (st.user_status === 'id_review' || st.id_submitted) {
          submittedRef.current = true;
          router.replace('/status');
          return;
        }
      } catch {
        // Proceed to camera capture if status lookup temporarily fails; backend enforces immutability.
      } finally {
        if (active) setCheckingStatus(false);
      }
    };
    void checkExisting();
    return () => {
      active = false;
    };
  }, [accessToken, user]);

  // Warn before leaving when an unsaved capture exists in memory.
  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', (e) => {
      if (!hasUnsavedCapture || submittedRef.current) {
        return;
      }
      e.preventDefault();

      const message = 'Leaving now will discard your unsaved captured ID card photo from this session.';
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined' && window.confirm(`Discard captured photo?\n\n${message}`)) {
          navigation.dispatch(e.data.action);
        }
        return;
      }

      Alert.alert('Discard captured photo?', message, [
        { text: 'Stay Here', style: 'cancel' },
        {
          text: 'Discard & Exit',
          style: 'destructive',
          onPress: () => navigation.dispatch(e.data.action),
        },
      ]);
    });

    return unsubscribe;
  }, [hasUnsavedCapture, navigation]);

  if (checkingStatus) {
    return (
      <DestinationScreen theme="campus" kicker="Identity Check" title="Checking Status…">
        <DestPanel theme="campus">
          <View style={styles.center}>
            <ActivityIndicator size="large" color={t.accent} />
          </View>
        </DestPanel>
      </DestinationScreen>
    );
  }

  if (!permission) {
    return (
      <DestinationScreen theme="campus" kicker="Identity Check" title="College ID Card">
        <DestPanel theme="campus">
          <Text style={{ color: t.textMuted }}>Checking camera permissions…</Text>
        </DestPanel>
      </DestinationScreen>
    );
  }

  if (!permission.granted) {
    return (
      <DestinationScreen theme="campus" kicker="Identity Check" title="College ID Card">
        <DestPanel theme="campus">
          <DestBanner
            theme="campus"
            text="Camera access is required to photograph your physical college ID card. Gallery and file uploads are disabled for security."
            tone="warning"
          />
          <DestButton theme="campus" title="Grant Camera Permission" onPress={requestPermission} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  const isUnsupportedHeifUri = (uri: string): boolean => {
    const clean = uri.split('?')[0].toLowerCase();
    return clean.endsWith('.heic') || clean.endsWith('.heif');
  };

  const capture = async () => {
    setError(null);
    if (!cameraRef.current || capturing) return;
    setCapturing(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.85, imageType: 'jpg' });
      if (!photo?.uri) return;
      if (isUnsupportedHeifUri(photo.uri)) {
        setError(
          'HEIC/HEIF camera images are not supported by the server. Please capture a JPEG, PNG, or WebP photo.'
        );
        return;
      }
      setIdUri(photo.uri);
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Camera capture failed');
    } finally {
      setCapturing(false);
    }
  };

  const retakeId = () => {
    setError(null);
    setIdUri(null);
    setStep('id');
  };

  const guessImageMime = (uri: string): string => {
    const clean = uri.split('?')[0].toLowerCase();
    if (clean.endsWith('.heic') || clean.endsWith('.heif')) {
      throw new Error(
        'HEIC/HEIF images are not supported by the server. Please retake the photo in JPEG, PNG, or WebP format.'
      );
    }
    if (clean.endsWith('.png')) return 'image/png';
    if (clean.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  };

  const appendImage = async (form: FormData, field: string, uri: string, filename: string) => {
    if (Platform.OS === 'web') {
      const res = await fetch(uri);
      const blob = await res.blob();
      if (blob.type && !ALLOWED_IMAGE_MIME_TYPES.has(blob.type.toLowerCase())) {
        throw new Error('Only JPEG, PNG, or WebP camera images are supported.');
      }
      form.append(field, blob, filename);
      return;
    }
    const type = guessImageMime(uri);
    const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
    const safeName = filename.replace(/\.[^.]+$/, `.${ext}`);
    form.append(field, { uri, name: safeName, type } as unknown as Blob);
  };

  const submitCollegeId = async () => {
    if (!idUri || !accessToken || submittingRef.current || loading) return;
    submittingRef.current = true;
    setError(null);
    setLoading(true);
    try {
      const form = new FormData();
      await appendImage(form, 'id_card', idUri, 'id_card.jpg');
      form.append('capture_source', 'camera');

      const resp = await apiRequest<SubmitResp>('/verification/id-check', {
        method: 'POST',
        token: accessToken,
        body: form,
      });
      submittedRef.current = true;
      await refreshUser();
      if (resp.user_status === 'active') {
        router.replace('/home');
      } else {
        router.replace('/status');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed. Please try again.';
      const low = msg.toLowerCase();
      if (low.includes('already been submitted')) {
        submittedRef.current = true;
        await refreshUser();
        router.replace('/home');
        return;
      }
      setError(
        low.includes('network request failed') || low.includes('timed out')
          ? 'Upload could not reach the server. Your captured photo is preserved — tap Submit to retry.'
          : msg
      );
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Campus Identity"
      title="College ID Card"
      subtitle="Capture one clear photo of your physical college ID card using the camera. It is encrypted and kept private; you can upload a separate profile photo later in Profile."
    >
      <DestPanel theme="campus">
        <Text style={[styles.heading, { color: t.text, fontFamily: SERIF_FONT }]}>
          {step === 'id' ? 'Align & Capture Your College ID' : 'Preview & Confirm ID Card'}
        </Text>
        <DestBanner
          theme="campus"
          text={
            step === 'id'
              ? 'Hold your ID card flat inside the frame in good lighting. No selfie or founder approval is required. Gallery uploads are disabled.'
              : 'Check that your name and photo are clearly readable. After submitting, your ID document is stored encrypted and private, and your account activates immediately.'
          }
          tone="info"
        />
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}

        {step === 'id' ? (
          <>
            <View style={[styles.cardCameraBox, { borderColor: t.accent }]}>
              <CameraView
                ref={cameraRef}
                style={StyleSheet.absoluteFill}
                facing="back"
                active
                onMountError={(e) => setError(`Camera error: ${e.message}`)}
              />
              <View pointerEvents="none" style={styles.cardGuideWrap}>
                <View style={[styles.cardGuide, { borderColor: t.accent }]} />
              </View>
            </View>
            <DestButton
              theme="campus"
              title="Capture ID Card Photo"
              onPress={() => void capture()}
              loading={capturing}
            />
          </>
        ) : (
          <>
            {idUri ? (
              <View style={[styles.cardPreviewWrap, { borderColor: t.border }]}>
                <Image source={{ uri: idUri }} style={styles.cardPreview} resizeMode="contain" />
              </View>
            ) : null}
            <DestButton
              theme="campus"
              title="Submit College ID & Enter CampusLine"
              onPress={() => void submitCollegeId()}
              loading={loading}
              disabled={!idUri}
            />
            <DestButton
              theme="campus"
              title="Retake Photo"
              variant="secondary"
              disabled={loading}
              onPress={retakeId}
            />
          </>
        )}
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: 28, alignItems: 'center', justifyContent: 'center' },
  heading: { fontSize: 18, fontWeight: '800' },
  cardCameraBox: {
    width: '100%',
    aspectRatio: 1.33,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1.5,
    backgroundColor: '#000',
  },
  cardGuideWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  cardGuide: {
    width: '100%',
    aspectRatio: 1.586,
    borderRadius: 12,
    borderWidth: 2,
    borderStyle: 'dashed',
    backgroundColor: 'rgba(0,0,0,0.06)',
  },
  cardPreviewWrap: {
    width: '100%',
    aspectRatio: 1.586,
    borderRadius: 12,
    borderWidth: 1.5,
    overflow: 'hidden',
    backgroundColor: '#0A0D18',
  },
  cardPreview: { width: '100%', height: '100%' },
});
