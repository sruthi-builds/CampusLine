import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatRoleLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ClubRole } from '@/types/clubs';

export default function MyMembershipsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [memberships, setMemberships] = useState<ClubRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!accessToken) return;
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const data = await apiRequest<ClubRole[]>('/clubs/my/memberships', { token: accessToken });
        setMemberships(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load memberships.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const goBackToClubs = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(student)/clubs');
    }
  };

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Railway Station"
      title="My Memberships"
      subtitle="Official active club memberships and station roles assigned to your account. Following a club does not appear here."
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void load({ silent: true });
      }}
    >
      {error ? (
        <DestPanel theme="clubs">
          <DestBanner theme="clubs" tone="error" text={error} />
          <DestButton theme="clubs" title="Retry" variant="secondary" onPress={() => void load()} />
        </DestPanel>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      ) : memberships.length === 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.emptyTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            No official memberships yet
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            Explore the Clubs Ticket Counter and join or apply to board your first club station.
          </Text>
          <DestButton theme="clubs" title="Explore Clubs Counter" onPress={goBackToClubs} />
        </DestPanel>
      ) : (
        memberships.map((m) => (
          <Pressable
            key={m.id}
            onPress={() =>
              router.push({ pathname: '/(student)/club/[clubId]', params: { clubId: m.club_id } })
            }
          >
            <DestPanel theme="clubs">
              <View style={styles.headerRow}>
                <Text style={[styles.clubName, { color: t.text, fontFamily: SERIF_FONT }]}>
                  {m.club_name || 'Club'}
                </Text>
                <DestBadge theme="clubs" label={formatRoleLabel(m.role)} tone="accent" />
              </View>
              {m.custom_title ? (
                <Text style={{ color: t.accentSecondary, fontSize: 13, fontWeight: '600' }}>
                  Title (display only): {m.custom_title}
                </Text>
              ) : null}
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Active since {formatTimestampInCollegeTz(m.created_at, user?.college?.timezone)}
              </Text>
              {m.role === 'student_coordinator' ? (
                <DestButton
                  theme="clubs"
                  title="Open Coordinator Desk"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: '/(student)/coordinator/[clubId]',
                      params: { clubId: m.club_id },
                    })
                  }
                />
              ) : null}
            </DestPanel>
          </Pressable>
        ))
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  clubName: { fontSize: 17.5, fontWeight: '900', flex: 1 },
});
