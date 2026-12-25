import React, { useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

const LIVENESS_PROMPT = 'Center your face, turn slightly left, then blink once';

export default function IDCheckScreen() {
  const { accessToken, refreshUser } = useAuth();
  const { palette } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);

  const [step, setStep] = useState<'id' | 'selfie' | 'review'>('id');
  const [idUri, setIdUri] = useState<string | null>(null);
  const [selfieUri, setSelfieUri] = useState<string | null>(null);
  const [livenessConfirmed, setLivenessConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!permission) {
    return (
      <Screen>
        <Card>
          <Text style={{ color: palette.textMuted }}>Checking camera permissions…</Text>
        </Card>
      </Screen>
    );
  }

  if (!permission.granted) {
    return (
      <Screen>
        <Card>
          <Banner
            text="Camera access is mandatory for live ID verification. Gallery uploads are disabled for security."
            tone="warning"
          />
          <PrimaryButton title="Grant Camera Permission" onPress={requestPermission} />
        </Card>
      </Screen>
    );
  }

  const capture = async () => {
    setError(null);
    if (!cameraRef.current) return;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (!photo?.uri) return;
      if (step === 'id') {
        setIdUri(photo.uri);
        setStep('selfie');
      } else {
        setSelfieUri(photo.uri);
        setStep('review');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Camera capture failed');
    }
  };

  const appendImage = async (form: FormData, field: string, uri: string, filename: string) => {
    const res = await fetch(uri);
    const blob = await res.blob();
    if (typeof File !== 'undefined') {
      form.append(field, blob as Blob, filename);
    } else {
      form.append(field, { uri, name: filename, type: blob.type || 'image/jpeg' } as unknown as Blob);
    }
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
      await refreshUser();
      router.replace('/status');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Card>
        <Text style={[styles.heading, { color: palette.text }]}>
          {step === 'id'
            ? 'Step 1 of 2: Capture College ID Card'
            : step === 'selfie'
            ? 'Step 2 of 2: Live Selfie'
            : 'Review & Encrypt Submission'}
        </Text>
        <Banner
          text={
            step === 'id'
              ? 'Hold your physical college ID flat in good lighting. No gallery uploads are accepted.'
              : step === 'selfie'
              ? `Liveness prompt: ${LIVENESS_PROMPT}`
              : 'Your images are encrypted with AES-256-GCM at rest and routed to the Founder Review Queue.'
          }
          tone="info"
        />
        {error ? <Banner text={error} tone="error" /> : null}

        {step !== 'review' ? (
          <>
            <View style={[styles.cameraBox, { borderColor: palette.border }]}>
              <CameraView
                ref={cameraRef}
                style={StyleSheet.absoluteFill}
                facing={step === 'selfie' ? 'front' : 'back'}
              />
            </View>
            <PrimaryButton
              title={step === 'id' ? 'Capture ID Card Photo' : 'Capture Live Selfie'}
              onPress={capture}
            />
          </>
        ) : (
          <>
            <View style={styles.previewRow}>
              {idUri ? <Image source={{ uri: idUri }} style={styles.preview} /> : null}
              {selfieUri ? <Image source={{ uri: selfieUri }} style={styles.preview} /> : null}
            </View>
            <PrimaryButton
              title={livenessConfirmed ? 'Liveness Prompt Completed ✓' : 'Confirm I Completed the Liveness Prompt'}
              variant="secondary"
              onPress={() => setLivenessConfirmed(!livenessConfirmed)}
            />
            <PrimaryButton
              title="Submit for Founder Review"
              onPress={submit}
              loading={loading}
              disabled={!livenessConfirmed}
            />
            <PrimaryButton
              title="Retake Photos"
              variant="secondary"
              onPress={() => {
                setIdUri(null);
                setSelfieUri(null);
                setLivenessConfirmed(false);
                setStep('id');
              }}
            />
          </>
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 17, fontWeight: '700' },
  cameraBox: { height: 320, borderRadius: 14, overflow: 'hidden', borderWidth: 1 },
  previewRow: { flexDirection: 'row', gap: 10 },
  preview: { flex: 1, height: 150, borderRadius: 12, backgroundColor: '#111' },
});
