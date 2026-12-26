import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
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
import { formatStatusLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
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
  const { palette } = useTheme();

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

  const statusColor = (st: ApplicationStatus) => {
    if (st === 'approved') return palette.success;
    if (st === 'rejected') return palette.danger;
    if (st === 'pending') return palette.accent;
    return palette.textMuted;
  };

  if (user?.role !== 'student') {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
        <View style={[styles.inner, { padding: 16 }]}>
          <Card>
            <Banner
              tone="info"
              text="Student membership applications apply to student accounts only."
            />
            <PrimaryButton
              title="Back to Clubs Counter"
              variant="secondary"
              onPress={() => router.replace('/(student)/clubs')}
            />
          </Card>
        </View>
      </SafeAreaView>
    );
  }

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
            Track your club membership requests and withdraw any pending application.
          </Text>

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
                      backgroundColor: active ? palette.primary : palette.surface,
                      borderColor: active ? palette.primary : palette.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? palette.primaryText : palette.text,
                      fontSize: 12,
                      fontWeight: active ? '700' : '500',
                    }}
                  >
                    {st === 'all' ? 'All' : formatStatusLabel(st)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {error ? <Banner tone="error" text={error} /> : null}
          {feedback ? <Banner tone="success" text={feedback} /> : null}

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : applications.length === 0 ? (
            <Card>
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                No applications found
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                {statusFilter === 'all'
                  ? 'You have not applied to any clubs yet.'
                  : `You have no ${statusFilter} applications.`}
              </Text>
              <PrimaryButton
                title="Explore Clubs Counter"
                variant="secondary"
                onPress={() => router.replace('/(student)/clubs')}
              />
            </Card>
          ) : (
            applications.map((app) => {
              const color = statusColor(app.status);
              const answerEntries = Object.entries(app.answers_json || {});
              return (
                <Card key={app.id}>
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
                      <Text style={[styles.clubName, { color: palette.text }]}>
                        {app.club_name || 'Club'}
                      </Text>
                    </Pressable>
                    <View style={[styles.statusPill, { backgroundColor: `${color}1F`, borderColor: color }]}>
                      <Text style={{ color, fontSize: 11, fontWeight: '800' }}>
                        {formatStatusLabel(app.status)}
                      </Text>
                    </View>
                  </View>

                  <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                    Submitted {formatTimestampInCollegeTz(app.created_at, user?.college?.timezone)}
                  </Text>

                  {answerEntries.length > 0 ? (
                    <View style={[styles.answersBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                      {answerEntries.map(([k, v]) => (
                        <Text key={k} style={{ color: palette.text, fontSize: 12.5, lineHeight: 18 }}>
                          <Text style={{ fontWeight: '700' }}>{k}: </Text>
                          {Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}
                        </Text>
                      ))}
                    </View>
                  ) : null}

                  {app.review_note ? (
                    <Banner tone={app.status === 'rejected' ? 'warning' : 'info'} text={`Reviewer note: ${app.review_note}`} />
                  ) : null}

                  {app.status === 'pending' ? (
                    <PrimaryButton
                      title="Withdraw Application"
                      variant="danger"
                      loading={busyId === app.id}
                      onPress={() => confirmWithdraw(app)}
                    />
                  ) : null}
                </Card>
              );
            })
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
  filterRow: { gap: 8, paddingVertical: 2 },
  filterChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  clubName: { fontSize: 16.5, fontWeight: '800' },
  statusPill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  answersBox: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 },
});
