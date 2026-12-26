import React, { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

export default function WelcomeScreen() {
  const { user, loading } = useAuth();
  const { palette, resolved, toggle } = useTheme();

  useEffect(() => {
    if (loading || !user) return;
    if (user.role === 'founder' || user.status === 'active') {
      router.replace('/home');
    } else if (user.status === 'pending_id' || user.status === 'retake') {
      router.replace('/id-check');
    } else {
      router.replace('/status');
    }
  }, [loading, user]);

  if (loading) {
    return (
      <Screen scroll={false} edges={['top', 'left', 'right', 'bottom']}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.topRow}>
        <Text style={[styles.badge, { color: palette.accent }]}>STAGE 1 · VERIFIED ENTRY</Text>
        <Pressable onPress={toggle} style={[styles.themeBtn, { borderColor: palette.border }]}>
          <Text style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}>
            {resolved === 'dark' ? 'Day Mode' : 'Night Mode'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.hero}>
        <Text style={[styles.title, { color: palette.text }]}>CampusLine</Text>
        <Text style={[styles.subtitle, { color: palette.textMuted }]}>
          One verified home for college clubs, events, tickets, and campus conversations — built to
          replace WhatsApp chaos, Google Forms, and spreadsheets.
        </Text>
      </View>

      <Card>
        <PrimaryButton title="Log In" onPress={() => router.push('/login')} />
        <PrimaryButton
          title="Register with College Email"
          variant="secondary"
          onPress={() => router.push('/register')}
        />
        <PrimaryButton
          title="I Already Have a Verification Link"
          variant="secondary"
          onPress={() => router.push('/verify-email')}
        />
      </Card>

      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>How access stays safe</Text>
        <Text style={[styles.body, { color: palette.textMuted }]}>
          • Only approved college email domains can register (personal emails are rejected).{'\n'}
          • Your account is created only after clicking the single-use email link.{'\n'}
          • Everyone completes a camera-only live ID card + liveness selfie check.{'\n'}
          • ID images are encrypted at rest and founder views are audit-logged.
        </Text>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 },
  badge: { fontSize: 11, fontWeight: '800', letterSpacing: 1.1 },
  themeBtn: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  hero: { gap: 8, marginTop: 14, marginBottom: 4 },
  title: { fontSize: 38, fontWeight: '800', letterSpacing: -0.8 },
  subtitle: { fontSize: 16, lineHeight: 23 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  body: { fontSize: 13.5, lineHeight: 21 },
});
