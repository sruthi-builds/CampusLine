import React, { useEffect, useRef, useState } from 'react';
import { Alert, Image, Platform, StyleSheet, Text, View } from 'react-native';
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
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

const LIVENESS_PROMPT = 'Center your face, turn slightly left, then blink once';

export default function IDCheckScreen() {
  const { accessToken, refreshUser } = useAuth();
  const t = useDestination('campus');
  const navigation = useNavigation();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const submittedRef = useRef(false);

  const [step, setStep] = useState<'id' | 'selfie' | 'review'>('id');
  const [idUri, setIdUri] = useState<string | null>(null);
  const [selfieUri, setSelfieUri] = useState<string | null>(null);
  const [livenessConfirmed, setLivenessConfirmed] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasUnsavedCaptures = Boolean(idUri || selfieUri);

  // Warn before leaving the verification route when unsaved captures exist in memory.
  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', (e) => {
      if (!hasUnsavedCaptures || submittedRef.current) {
        return;
      }
      e.preventDefault();

      const message =
        'Leaving ID verification now will discard your unsaved captured photos from this session.';

      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined' && window.confirm(`Discard captured photos?\n\n${message}`)) {
          navigation.dispatch(e.data.action);
        }
        return;
      }

      Alert.alert('Discard captured photos?', message, [
        { text: 'Stay Here', style: 'cancel' },
        {
          text: 'Discard & Exit',
          style: 'destructive',
          onPress: () => navigation.dispatch(e.data.action),
        },
      ]);
    });

    return unsubscribe;
  }, [hasUnsavedCaptures, navigation]);

  if (!permission) {
    return (
      <DestinationScreen theme="campus" kicker="Live Identity Gate" title="ID Verification">
        <DestPanel theme="campus">
          <Text style={{ color: t.textMuted }}>Checking camera permissions…</Text>
        </DestPanel>
      </DestinationScreen>
    );
  }

  if (!permission.granted) {
    return (
      <DestinationScreen theme="campus" kicker="Live Identity Gate" title="ID Verification">
        <DestPanel theme="campus">
          <DestBanner
            theme="campus"
            text="Camera access is mandatory for live ID verification. Gallery uploads are disabled for security."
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
      // Native iOS/Android encode JPEG by default; `imageType: 'jpg'` ensures JPEG on web as well.
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8, imageType: 'jpg' });
      if (!photo?.uri) return;
      if (isUnsupportedHeifUri(photo.uri)) {
        setError(
          'HEIC/HEIF camera images are not supported by the server. Please capture a JPEG, PNG, or WebP photo.'
        );
        return;
      }
      if (step === 'id') {
        setIdUri(photo.uri);
        // If selfie was already captured (retaking ID only), return straight to review.
        setStep(selfieUri ? 'review' : 'selfie');
      } else {
        setSelfieUri(photo.uri);
        setStep('review');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Camera capture failed');
    } finally {
      setCapturing(false);
    }
  };

  const goBackToIdPhoto = () => {
    setError(null);
    setStep('id');
  };

  const retakeIdOnly = () => {
    setError(null);
    setIdUri(null);
    setStep('id');
  };

  const retakeSelfieOnly = () => {
    setError(null);
    setSelfieUri(null);
    setLivenessConfirmed(false);
    setStep('selfie');
  };

  const retakeBoth = () => {
    setError(null);
    setIdUri(null);
    setSelfieUri(null);
    setLivenessConfirmed(false);
    setStep('id');
  };

  const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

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

  const submit = async () => {
    if (!idUri || !selfieUri || !accessToken) return;
    setError(null);
    setLoading(true);
    try {
      const form = new FormData();
      await appendImage(form, 'id_card', idUri, 'id_card.jpg');
      await appendImage(form, 'selfie', selfieUri, 'selfie.jpg');
      form.append('capture_source', 'camera');
      form.append('liveness_prompt', LIVENESS_PROMPT);
      form.append('liveness_confirmed', String(livenessConfirmed));

      await apiRequest('/verification/id-check', {
        method: 'POST',
        token: accessToken,
        body: form,
      });
      submittedRef.current = true;
      await refreshUser();
      router.replace('/status');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Live Identity Gate"
      title="ID Verification"
      subtitle="Camera-only encrypted ID card and liveness selfie submission."
    >
      <DestPanel theme="campus">
        <Text style={[styles.heading, { color: t.text, fontFamily: SERIF_FONT }]}>
          {step === 'id'
            ? 'Step 1 of 2: Capture College ID Card'
            : step === 'selfie'
            ? 'Step 2 of 2: Live Selfie'
            : 'Review & Encrypt Submission'}
        </Text>
        <DestBanner
          theme="campus"
          text={
            step === 'id'
              ? 'Hold your physical college ID flat in good lighting. No gallery uploads are accepted.'
              : step === 'selfie'
              ? `Liveness prompt: ${LIVENESS_PROMPT}`
              : 'Your images are encrypted with AES-256-GCM at rest and routed to the Founder Review Queue.'
          }
          tone="info"
        />
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}

        {step !== 'review' ? (
          <View style={[styles.cameraBox, { borderColor: t.accent }]}>
            <CameraView
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing={step === 'selfie' ? 'front' : 'back'}
              active
              onMountError={(e) => setError(`Camera error: ${e.message}`)}
            />
          </View>
        ) : null}

        {step === 'id' ? (
          <>
            <DestButton
              theme="campus"
              title={idUri ? 'Capture New ID Card Photo' : 'Capture ID Card Photo'}
              onPress={capture}
              loading={capturing}
            />
            {idUri ? (
              <View style={styles.preservedBox}>
                <Text style={[styles.miniLabel, { color: t.textMuted }]}>
                  Current ID photo (preserved)
                </Text>
                <Image source={{ uri: idUri }} style={styles.miniPreview} />
                <DestButton
                  theme="campus"
                  title={selfieUri ? 'Keep ID & Return to Review' : 'Keep ID & Continue to Selfie'}
                  variant="secondary"
                  disabled={capturing}
                  onPress={() => setStep(selfieUri ? 'review' : 'selfie')}
                />
              </View>
            ) : null}
          </>
        ) : null}

        {step === 'selfie' ? (
          <>
            <DestButton
              theme="campus"
              title={selfieUri ? 'Capture New Live Selfie' : 'Capture Live Selfie'}
              onPress={capture}
              loading={capturing}
            />
            {selfieUri ? (
              <View style={styles.preservedBox}>
                <Text style={[styles.miniLabel, { color: t.textMuted }]}>
                  Current selfie (preserved)
                </Text>
                <Image source={{ uri: selfieUri }} style={styles.miniPreview} />
                <DestButton
                  theme="campus"
                  title="Keep Selfie & Continue to Review"
                  variant="secondary"
                  disabled={capturing}
                  onPress={() => setStep('review')}
                />
              </View>
            ) : null}
            <DestButton
              theme="campus"
              title="Back to ID Photo"
              variant="secondary"
              disabled={capturing}
              onPress={goBackToIdPhoto}
            />
          </>
        ) : null}

        {step === 'review' ? (
          <>
            <View style={styles.previewRow}>
              <View style={styles.previewCol}>
                <Text style={[styles.miniLabel, { color: t.textMuted }]}>College ID Card</Text>
                {idUri ? <Image source={{ uri: idUri }} style={styles.preview} /> : null}
                <DestButton
                  theme="campus"
                  title="Retake ID Photo"
                  variant="secondary"
                  onPress={retakeIdOnly}
                />
              </View>
              <View style={styles.previewCol}>
                <Text style={[styles.miniLabel, { color: t.textMuted }]}>Live Selfie</Text>
                {selfieUri ? <Image source={{ uri: selfieUri }} style={styles.preview} /> : null}
                <DestButton
                  theme="campus"
                  title="Retake Selfie"
                  variant="secondary"
                  onPress={retakeSelfieOnly}
                />
              </View>
            </View>
            <DestButton
              theme="campus"
              title={livenessConfirmed ? 'Liveness Prompt Completed ✓' : 'Confirm I Completed the Liveness Prompt'}
              variant="secondary"
              onPress={() => setLivenessConfirmed(!livenessConfirmed)}
            />
            <DestButton
              theme="campus"
              title="Submit for Founder Review"
              onPress={submit}
              loading={loading}
              disabled={!idUri || !selfieUri || !livenessConfirmed}
            />
            <DestButton
              theme="campus"
              title="Retake Both Photos"
              variant="secondary"
              onPress={retakeBoth}
            />
          </>
        ) : null}
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 18, fontWeight: '800' },
  cameraBox: { height: 320, borderRadius: 14, overflow: 'hidden', borderWidth: 1.5 },
  previewRow: { flexDirection: 'row', gap: 10 },
  previewCol: { flex: 1, gap: 8 },
  preview: { width: '100%', height: 150, borderRadius: 12, backgroundColor: '#111' },
  preservedBox: { gap: 8, paddingTop: 4 },
  miniLabel: { fontSize: 12, fontWeight: '700' },
  miniPreview: { width: 140, height: 95, borderRadius: 10, backgroundColor: '#111' },
});
