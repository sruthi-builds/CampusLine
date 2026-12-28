import React, { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import {
  DestBadge,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { nextAuthenticatedRoute, useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { SERIF_FONT } from '@/theme/destinations';

export default function WelcomeScreen() {
  const { user, loading } = useAuth();
  const { resolved, toggle } = useTheme();
  const t = useDestination('campus');

  useEffect(() => {
    if (loading || !user) return;
    router.replace(nextAuthenticatedRoute(user));
  }, [loading, user]);

  if (loading) {
    return (
      <DestinationScreen theme="campus" scroll={false} edges={['top', 'left', 'right', 'bottom']}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen theme="campus" edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.topRow}>
        <DestBadge theme="campus" label="CampusLine · Verified Entry" tone="accent" />
        <Pressable
          onPress={toggle}
          style={[styles.themeBtn, { backgroundColor: t.surface, borderColor: t.border }]}
        >
          <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>
            {resolved === 'dark' ? 'Day Mode' : 'Night Mode'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.hero}>
        <Text style={[styles.title, { color: t.text, fontFamily: SERIF_FONT }]}>CampusLine</Text>
        <Text style={[styles.subtitle, { color: t.textMuted }]}>
          One verified home for college clubs, events, tickets, and campus conversations — built to
          replace WhatsApp chaos, Google Forms, and spreadsheets.
        </Text>
      </View>

      <DestPanel theme="campus">
        <DestButton theme="campus" title="Log In" onPress={() => router.push('/login')} />
        <DestButton
          theme="campus"
          title="Register with College Email"
          variant="secondary"
          onPress={() => router.push('/register')}
        />
        <DestButton
          theme="campus"
          title="I Already Have a Verification Link"
          variant="secondary"
          onPress={() => router.push('/verify-email')}
        />
        <DestButton
          theme="campus"
          title="Register Your Institution"
          variant="secondary"
          onPress={() => router.push('/institution-apply')}
        />
      </DestPanel>

      <DestPanel theme="campus">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          How access stays safe
        </Text>
        <Text style={[styles.body, { color: t.textMuted }]}>
          • Only approved college email domains can register (personal emails are rejected).{'\n'}
          • Your account is created only after clicking the single-use email link.{'\n'}
          • Students and faculty from approved colleges submit one camera photo of their college ID card (no selfie or founder wait).{'\n'}
          • Original ID images stay encrypted and private; users can upload a separate profile photo later.{'\n'}
          • ID images are encrypted at rest and founder views are audit-logged.
        </Text>
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  themeBtn: { borderWidth: 1.2, paddingHorizontal: 13, paddingVertical: 6.5, borderRadius: 999 },
  hero: { gap: 8, marginTop: 18, marginBottom: 6 },
  title: { fontSize: 40, fontWeight: '900', letterSpacing: -0.6 },
  subtitle: { fontSize: 15.5, lineHeight: 23 },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 13.5, lineHeight: 21 },
});
