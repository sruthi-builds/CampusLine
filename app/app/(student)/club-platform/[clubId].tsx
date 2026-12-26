import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ImageBackground, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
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
import type { ClubDetail } from '@/types/clubs';

/**
 * Top-down Club Station screen (Railway Station palette):
 * Left 30%: train carriage & rails (opens Forums inside the train).
 * Right 70%: station platform with Forums and Events tiles.
 */
export default function ClubPlatformScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { accessToken } = useAuth();
  const t = useDestination('clubs');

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
      <DestinationScreen theme="clubs" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  if (error || !club) {
    return (
      <DestinationScreen theme="clubs" kicker="Railway Station" title="Club Platform">
        <DestPanel theme="clubs">
          <DestBanner theme="clubs" tone="error" text={error || 'Club station not found.'} />
          <DestButton
            theme="clubs"
            title="Back to Clubs Counter"
            variant="secondary"
            onPress={() => router.replace('/(student)/clubs')}
          />
        </DestPanel>
      </DestinationScreen>
    );
  }

  const accent = club.ticket_color || t.accent;

  return (
    <ImageBackground source={t.wallpaper} style={styles.bg} resizeMode="cover">
      <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: t.scrim }]}>
        <View style={styles.station}>
          {/* Left 30%: Train & Rails */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enter train for club forums"
            onPress={openForums}
            style={[styles.trackLane, { backgroundColor: 'rgba(26, 14, 34, 0.9)' }]}
          >
            {Array.from({ length: 14 }).map((_, i) => (
              <View key={i} style={[styles.sleeper, { backgroundColor: '#5B405E' }]} />
            ))}
            <View style={[styles.rail, styles.railLeft]} />
            <View style={[styles.rail, styles.railRight]} />

            <View style={[styles.trainBody, { borderColor: t.accent }]}>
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

          {/* Antique brass/gold tactile safety line */}
          <View style={[styles.safetyStripe, { backgroundColor: t.accent }]} />

          {/* Right 70%: Station Platform over Railway wallpaper */}
          <View style={styles.platform}>
            <View style={[styles.signBoard, { backgroundColor: t.surface, borderColor: t.accent }]}>
              <Text style={[styles.stationTag, { color: t.accent }]}>RAILWAY PLATFORM</Text>
              <Text style={[styles.clubTitle, { color: t.text, fontFamily: SERIF_FONT }]} numberOfLines={2}>
                {club.name}
              </Text>
              <Text style={{ color: t.accentSecondary, fontSize: 12.5, fontWeight: '600' }}>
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
                  backgroundColor: t.surface,
                  borderColor: t.accent,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <View style={[styles.tileBadge, { backgroundColor: accent }]}>
                <Text style={styles.tileBadgeText}>TRACK 1 · TRAIN</Text>
              </View>
              <Text style={[styles.tileTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
                Forums & Chat
              </Text>
              <Text style={[styles.tileDesc, { color: t.textMuted }]}>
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
                  backgroundColor: t.surface,
                  borderColor: t.accentSecondary,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <View style={[styles.tileBadge, { backgroundColor: '#4C2D73' }]}>
                <Text style={[styles.tileBadgeText, { color: '#F5CF7E' }]}>WHEEL · FILTERED</Text>
              </View>
              <Text style={[styles.tileTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
                Club Events
              </Text>
              <Text style={[styles.tileDesc, { color: t.textMuted }]}>
                Open the London Eye Ferris Wheel filtered to events hosted by {club.name}.
              </Text>
            </Pressable>

            <DestButton
              theme="clubs"
              title="Back to Club Ticket"
              variant="secondary"
              onPress={() =>
                router.replace({ pathname: '/(student)/club/[clubId]', params: { clubId: club.id } })
              }
            />
          </View>
        </View>
      </SafeAreaView>
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  bg: { flex: 1, backgroundColor: '#2D1633' },
  safe: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  station: { flex: 1, flexDirection: 'row' },
  trackLane: {
    flex: 3,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    overflow: 'hidden',
  },
  sleeper: { width: '78%', height: 8, borderRadius: 2, opacity: 0.6 },
  rail: { position: 'absolute', top: 0, bottom: 0, width: 4, backgroundColor: '#C8B6E2', opacity: 0.7 },
  railLeft: { left: '20%' },
  railRight: { right: '20%' },
  trainBody: {
    position: 'absolute',
    top: '14%',
    bottom: '14%',
    width: '74%',
    backgroundColor: '#23102A',
    borderRadius: 20,
    borderWidth: 2.5,
    overflow: 'hidden',
    justifyContent: 'space-between',
    paddingBottom: 14,
    elevation: 6,
  },
  trainRoof: { paddingVertical: 12, paddingHorizontal: 6, alignItems: 'center', gap: 4 },
  trainLabel: { color: '#FFFFFF', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  trainSub: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', textAlign: 'center' },
  carriage: { alignItems: 'center', paddingHorizontal: 4, gap: 3 },
  carriageText: { color: '#FBF5EB', fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  carriageHint: { color: '#D4AF37', fontSize: 8.5, fontWeight: '800', textAlign: 'center' },
  windowRow: { alignItems: 'center', gap: 10 },
  window: { width: '62%', height: 22, borderRadius: 6, backgroundColor: '#F5CF7E', opacity: 0.75 },
  safetyStripe: { width: 7 },
  platform: { flex: 7, padding: 14, gap: 13, justifyContent: 'center' },
  signBoard: { borderRadius: 16, borderWidth: 1.8, padding: 14, gap: 4 },
  stationTag: { fontSize: 10, fontWeight: '900', letterSpacing: 1.2 },
  clubTitle: { fontSize: 21, fontWeight: '900' },
  tile: { borderRadius: 16, borderWidth: 1.5, padding: 15, gap: 7 },
  tileBadge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  tileBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  tileTitle: { fontSize: 18, fontWeight: '900' },
  tileDesc: { fontSize: 12.8, lineHeight: 18.5 },
});
