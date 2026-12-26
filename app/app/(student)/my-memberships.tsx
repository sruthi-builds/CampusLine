import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton } from '@/components/UI';
import { formatRoleLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubRole } from '@/types/clubs';

export default function MyMembershipsScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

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
    <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load({ silent: true });
            }}
            tintColor={palette.primary}
          />
        }
      >
        <View style={styles.inner}>
          <Text style={[styles.subtitle, { color: palette.textMuted }]}>
            Official active club memberships and roles assigned to your account. Following a club
            does not appear here.
          </Text>

          {error ? (
            <Card>
              <Banner tone="error" text={error} />
              <PrimaryButton title="Retry" variant="secondary" onPress={() => void load()} />
            </Card>
          ) : null}

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : memberships.length === 0 ? (
            <Card>
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                No official memberships yet
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                Explore the Clubs Ticket Counter and submit a membership application to join a club.
              </Text>
              <PrimaryButton title="Explore Clubs Counter" onPress={goBackToClubs} />
            </Card>
          ) : (
            memberships.map((m) => (
              <Pressable
                key={m.id}
                onPress={() =>
                  router.push({ pathname: '/(student)/club/[clubId]', params: { clubId: m.club_id } })
                }
              >
                <Card>
                  <View style={styles.headerRow}>
                    <Text style={[styles.clubName, { color: palette.text }]}>
                      {m.club_name || 'Club'}
                    </Text>
                    <View
                      style={[
                        styles.rolePill,
                        { backgroundColor: `${palette.primary}1F`, borderColor: palette.primary },
                      ]}
                    >
                      <Text style={{ color: palette.primary, fontSize: 11, fontWeight: '800' }}>
                        {formatRoleLabel(m.role)}
                      </Text>
                    </View>
                  </View>
                  {m.custom_title ? (
                    <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                      Title (display only): {m.custom_title}
                    </Text>
                  ) : null}
                  <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                    Active since {formatTimestampInCollegeTz(m.created_at, user?.college?.timezone)}
                  </Text>
                  {m.role === 'student_coordinator' ? (
                    <PrimaryButton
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
                </Card>
              </Pressable>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 16, paddingBottom: 40 },
  inner: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 12 },
  subtitle: { fontSize: 13.5, lineHeight: 20 },
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  clubName: { fontSize: 16.5, fontWeight: '800', flex: 1 },
  rolePill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
});
