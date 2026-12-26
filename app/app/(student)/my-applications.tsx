import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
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
import { formatStatusLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ApplicationStatus, ClubApplication, PageOut } from '@/types/clubs';

const STATUS_FILTERS: readonly ('all' | ApplicationStatus)[] = [
  'all',
  'pending',
  'approved',
  'rejected',
  'withdrawn',
];

export default function MyApplicationsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [applications, setApplications] = useState<ClubApplication[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!accessToken || user?.role !== 'student') {
        setLoading(false);
        return;
      }
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '100', offset: '0' });
        if (statusFilter !== 'all') params.set('status_filter', statusFilter);
        const data = await apiRequest<PageOut<ClubApplication>>(
          `/clubs/my/applications?${params.toString()}`,
          { token: accessToken }
        );
        setApplications(data.items);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load applications.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [accessToken, statusFilter, user?.role]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const withdraw = async (app: ClubApplication) => {
    if (!accessToken || busyId) return;
    setBusyId(app.id);
    setError(null);
    setFeedback(null);
    try {
      const updated = await apiRequest<ClubApplication>(
        `/clubs/${app.club_id}/applications/${app.id}`,
        { method: 'DELETE', token: accessToken }
      );
      setApplications((prev) =>
        statusFilter === 'pending'
          ? prev.filter((item) => item.id !== app.id)
          : prev.map((item) => (item.id === app.id ? updated : item))
      );
      setFeedback(`Withdrew your application to ${app.club_name || 'the club'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not withdraw application.');
    } finally {
      setBusyId(null);
    }
  };

  const confirmWithdraw = (app: ClubApplication) => {
    if (Platform.OS === 'web') {
      if (
        typeof window !== 'undefined' &&
        window.confirm(`Withdraw your pending application to ${app.club_name || 'this club'}?`)
      ) {
        void withdraw(app);
      }
      return;
    }
    Alert.alert(
      'Withdraw application?',
      `Your pending request for ${app.club_name || 'this club'} will be marked withdrawn.`,
      [
        { text: 'Keep Pending', style: 'cancel' },
        { text: 'Withdraw', style: 'destructive', onPress: () => void withdraw(app) },
      ]
    );
  };

  const statusTone = (st: ApplicationStatus): 'success' | 'danger' | 'accent' | 'secondary' => {
    if (st === 'approved') return 'success';
    if (st === 'rejected') return 'danger';
    if (st === 'pending') return 'accent';
    return 'secondary';
  };

  if (user?.role !== 'student') {
    return (
      <DestinationScreen theme="clubs" kicker="Railway Station" title="My Applications">
        <DestPanel theme="clubs">
          <DestBanner
            theme="clubs"
            tone="info"
            text="Student membership applications apply to student accounts only."
          />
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

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Railway Station"
      title="My Applications"
      subtitle="Track your club membership requests and withdraw any pending application."
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void load({ silent: true });
      }}
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {STATUS_FILTERS.map((st) => {
          const active = st === statusFilter;
          return (
            <Pressable
              key={st}
              onPress={() => setStatusFilter(st)}
              style={[
                styles.filterChip,
                {
                  backgroundColor: active ? t.accent : t.surface,
                  borderColor: active ? t.accent : t.border,
                },
              ]}
            >
              <Text
                style={{
                  color: active ? t.onAccent : t.text,
                  fontSize: 12,
                  fontWeight: active ? '800' : '600',
                }}
              >
                {st === 'all' ? 'All' : formatStatusLabel(st)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {error ? <DestBanner theme="clubs" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      ) : applications.length === 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.emptyTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            No applications found
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            {statusFilter === 'all'
              ? 'You have not applied to any clubs yet.'
              : `You have no ${statusFilter} applications.`}
          </Text>
          <DestButton
            theme="clubs"
            title="Explore Clubs Counter"
            variant="secondary"
            onPress={() => router.replace('/(student)/clubs')}
          />
        </DestPanel>
      ) : (
        applications.map((app) => {
          const answerEntries = Object.entries(app.answers_json || {});
          return (
            <DestPanel key={app.id} theme="clubs">
              <View style={styles.headerRow}>
                <Pressable
                  style={{ flex: 1 }}
                  onPress={() =>
                    router.push({
                      pathname: '/(student)/club/[clubId]',
                      params: { clubId: app.club_id },
                    })
                  }
                >
                  <Text style={[styles.clubName, { color: t.text, fontFamily: SERIF_FONT }]}>
                    {app.club_name || 'Club'}
                  </Text>
                </Pressable>
                <DestBadge
                  theme="clubs"
                  label={formatStatusLabel(app.status)}
                  tone={statusTone(app.status)}
                />
              </View>

              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Submitted {formatTimestampInCollegeTz(app.created_at, user?.college?.timezone)}
              </Text>

              {answerEntries.length > 0 ? (
                <View style={[styles.answersBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                  {answerEntries.map(([k, v]) => (
                    <Text key={k} style={{ color: t.text, fontSize: 12.5, lineHeight: 18 }}>
                      <Text style={{ fontWeight: '700', color: t.accentSecondary }}>{k}: </Text>
                      {Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}
                    </Text>
                  ))}
                </View>
              ) : null}

              {app.review_note ? (
                <DestBanner
                  theme="clubs"
                  tone={app.status === 'rejected' ? 'warning' : 'info'}
                  text={`Reviewer note: ${app.review_note}`}
                />
              ) : null}

              {app.status === 'pending' ? (
                <DestButton
                  theme="clubs"
                  title="Withdraw Application"
                  variant="danger"
                  loading={busyId === app.id}
                  onPress={() => confirmWithdraw(app)}
                />
              ) : null}
            </DestPanel>
          );
        })
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  filterRow: { gap: 8, paddingVertical: 2 },
  filterChip: {
    borderWidth: 1.2,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 6.5,
  },
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  clubName: { fontSize: 17.5, fontWeight: '900' },
  answersBox: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 },
});
