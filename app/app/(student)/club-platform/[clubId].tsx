import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubDetail } from '@/types/clubs';

/**
 * Top-down Club Station screen:
 * Left 30%: train carriage & rails (opens Forums inside the train).
 * Right 70%: station platform with Forums and Events tiles.
 */
export default function ClubPlatformScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { accessToken } = useAuth();
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken })
      .then(setClub)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load station.'))
      .finally(() => setLoading(false));
  }, [accessToken, clubId]);

  const openForums = () => {
    if (!clubId) return;
    router.push({ pathname: '/(student)/forums/[clubId]', params: { clubId } });
  };

  const openEvents = () => {
    if (!clubId) return;
    router.push({ pathname: '/(student)/events', params: { clubId } });
  };

  if (loading) {
    return (
      <Screen scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      </Screen>
    );
  }

  if (error || !club) {
    return (
      <Screen>
        <Banner tone="error" text={error || 'Club station not found.'} />
        <PrimaryButton
          title="Back to Clubs Counter"
          variant="secondary"
          onPress={() => router.replace('/(student)/clubs')}
        />
      </Screen>
    );
  }

  const accent = club.ticket_color || palette.primary;
  const railBg = isDark ? '#1A202C' : '#CBD5E1';
  const sleeperColor = isDark ? '#334155' : '#64748B';
  const platformBg = isDark ? '#1E2430' : '#F4EFE6';

  return (
    <Screen scroll={false} edges={['left', 'right', 'bottom']}>
      <View style={styles.station}>
        {/* Left 30%: Train & Rails */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Enter train for club forums"
          onPress={openForums}
          style={[styles.trackLane, { backgroundColor: railBg }]}
        >
          {Array.from({ length: 14 }).map((_, i) => (
            <View key={i} style={[styles.sleeper, { backgroundColor: sleeperColor }]} />
          ))}
          <View style={[styles.rail, styles.railLeft]} />
          <View style={[styles.rail, styles.railRight]} />

          <View style={[styles.trainBody, { borderColor: accent }]}>
            <View style={[styles.trainRoof, { backgroundColor: accent }]}>
              <Text style={styles.trainLabel}>LINE</Text>
              <Text style={styles.trainSub} numberOfLines={2}>
                {club.name.slice(0, 12).toUpperCase()}
              </Text>
            </View>
            <View style={styles.carriage}>
              <Text style={styles.carriageText}>FORUMS</Text>
              <Text style={styles.carriageHint}>TAP TO BOARD →</Text>
            </View>
            <View style={styles.windowRow}>
              <View style={styles.window} />
              <View style={styles.window} />
              <View style={styles.window} />
            </View>
            <View style={styles.carriage}>
              <Text style={styles.carriageHint}>DEPARTURES</Text>
            </View>
          </View>
        </Pressable>

        {/* Yellow tactile safety line */}
        <View style={styles.safetyStripe} />

        {/* Right 70%: Station Platform */}
        <View style={[styles.platform, { backgroundColor: platformBg }]}>
          <View style={[styles.signBoard, { backgroundColor: palette.surface, borderColor: accent }]}>
            <Text style={[styles.stationTag, { color: accent }]}>STATION PLATFORM</Text>
            <Text style={[styles.clubTitle, { color: palette.text }]} numberOfLines={2}>
              {club.name}
            </Text>
            <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
              {club.member_count} members · {club.category}
            </Text>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open club forums departure board"
            onPress={openForums}
            style={({ pressed }) => [
              styles.tile,
              {
                backgroundColor: palette.surface,
                borderColor: accent,
                opacity: pressed ? 0.88 : 1,
              },
            ]}
          >
            <View style={[styles.tileBadge, { backgroundColor: accent }]}>
              <Text style={styles.tileBadgeText}>TRACK 1 · TRAIN</Text>
            </View>
            <Text style={[styles.tileTitle, { color: palette.text }]}>Forums & Chat</Text>
            <Text style={[styles.tileDesc, { color: palette.textMuted }]}>
              Step aboard the railway departure board for public, invite-only, and hidden club forums.
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open club events Ferris wheel"
            onPress={openEvents}
            style={({ pressed }) => [
              styles.tile,
              {
                backgroundColor: palette.surface,
                borderColor: palette.primary,
                opacity: pressed ? 0.88 : 1,
              },
            ]}
          >
            <View style={[styles.tileBadge, { backgroundColor: palette.primary }]}>
              <Text style={styles.tileBadgeText}>WHEEL · FILTERED</Text>
            </View>
            <Text style={[styles.tileTitle, { color: palette.text }]}>Club Events</Text>
            <Text style={[styles.tileDesc, { color: palette.textMuted }]}>
              Open the Ferris Wheel filtered to events hosted by {club.name}.
            </Text>
          </Pressable>

          <PrimaryButton
            title="Back to Club Ticket"
            variant="secondary"
            onPress={() =>
              router.replace({ pathname: '/(student)/club/[clubId]', params: { clubId: club.id } })
            }
          />
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  station: { flex: 1, flexDirection: 'row', minHeight: 560 },
  trackLane: {
    flex: 3,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    overflow: 'hidden',
  },
  sleeper: { width: '78%', height: 8, borderRadius: 2, opacity: 0.55 },
  rail: { position: 'absolute', top: 0, bottom: 0, width: 4, backgroundColor: '#94A3B8' },
  railLeft: { left: '20%' },
  railRight: { right: '20%' },
  trainBody: {
    position: 'absolute',
    top: '14%',
    bottom: '14%',
    width: '74%',
    backgroundColor: '#0F172A',
    borderRadius: 20,
    borderWidth: 3,
    overflow: 'hidden',
    justifyContent: 'space-between',
    paddingBottom: 14,
    elevation: 6,
  },
  trainRoof: { paddingVertical: 12, paddingHorizontal: 6, alignItems: 'center', gap: 4 },
  trainLabel: { color: '#FFFFFF', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  trainSub: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', textAlign: 'center' },
  carriage: { alignItems: 'center', paddingHorizontal: 4, gap: 3 },
  carriageText: { color: '#F8FAFC', fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  carriageHint: { color: '#FACC15', fontSize: 8.5, fontWeight: '800', textAlign: 'center' },
  windowRow: { alignItems: 'center', gap: 10 },
  window: { width: '62%', height: 22, borderRadius: 6, backgroundColor: '#38BDF8', opacity: 0.7 },
  safetyStripe: { width: 8, backgroundColor: '#FACC15' },
  platform: { flex: 7, padding: 16, gap: 14, justifyContent: 'center' },
  signBoard: { borderRadius: 14, borderWidth: 2, padding: 14, gap: 4 },
  stationTag: { fontSize: 10.5, fontWeight: '900', letterSpacing: 1.2 },
  clubTitle: { fontSize: 20, fontWeight: '900' },
  tile: { borderRadius: 16, borderWidth: 2, padding: 16, gap: 8 },
  tileBadge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  tileBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  tileTitle: { fontSize: 18, fontWeight: '900' },
  tileDesc: { fontSize: 13, lineHeight: 19 },
});
