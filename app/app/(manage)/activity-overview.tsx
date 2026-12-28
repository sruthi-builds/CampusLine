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
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { SERIF_FONT } from '@/theme/destinations';

interface CoordinatedClubSummary {
  id: string;
  name: string;
  category: string;
  roles: string[];
  event_count: number;
  upcoming_event_count: number;
  confirmed_registrations: number;
}

interface OverviewTotals {
  clubs_count: number;
  events_count: number;
  upcoming_events_count: number;
  fests_count: number;
  confirmed_registrations: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  attended_count: number;
  total_registration_records: number;
}

interface ActivityEventRow {
  id: string;
  title: string;
  category: string;
  club_id: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  is_upcoming: boolean;
  is_published: boolean;
  is_paid: boolean;
  capacity: number;
  confirmed_registrations: number;
  attended_count: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  total_registration_records: number;
}

interface ActivityFestRow {
  id: string;
  name: string;
  start_at: string;
  end_at: string;
  reg_close_at: string | null;
  is_upcoming: boolean;
  is_published: boolean;
  sub_event_count: number;
  pass_confirmed: number;
  pass_pending_payment: number;
  pass_cancelled: number;
  pass_refunded: number;
}

interface FacultyActivityOverviewResp {
  coordinated_clubs: CoordinatedClubSummary[];
  totals: OverviewTotals;
  events: ActivityEventRow[];
  fests: ActivityFestRow[];
}

/** Club Activity Overview — replaces Wallet for Faculty accounts (zero personal payment data). */
export default function FacultyActivityOverviewScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [data, setData] = useState<FacultyActivityOverviewResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!accessToken) return;
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const resp = await apiRequest<FacultyActivityOverviewResp>('/events/faculty/activity-overview', {
          token: accessToken,
        });
        setData(resp);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load club activity overview.');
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

  useSyncRefetch(['events', 'clubs', 'appointments', 'responsibilities'], () => load({ silent: true }));

  const tz = user?.college?.timezone;
  const upcomingEvents = (data?.events || []).filter((e) => e.is_upcoming);
  const pastEvents = (data?.events || []).filter((e) => !e.is_upcoming);

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Faculty Coordination Desk"
      title="Club Activity Overview"
      subtitle="Live registration counts and upcoming schedules for your coordinated clubs and campus fests."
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
      ) : !data ? null : (
        <>
          {/* Aggregate KPI Tiles (counts only, no payment amounts/personal payment info) */}
          <DestPanel theme="clubs">
            <Text style={[styles.sectionTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
              Summary
            </Text>
            <View style={styles.kpiGrid}>
              <View style={[styles.kpiBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={[styles.kpiNum, { color: t.accent }]}>{data.totals.clubs_count}</Text>
                <Text style={[styles.kpiLabel, { color: t.textMuted }]}>Coordinated Clubs</Text>
              </View>
              <View style={[styles.kpiBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={[styles.kpiNum, { color: t.accent }]}>{data.totals.confirmed_registrations}</Text>
                <Text style={[styles.kpiLabel, { color: t.textMuted }]}>Confirmed Regs</Text>
              </View>
              <View style={[styles.kpiBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={[styles.kpiNum, { color: t.accent }]}>{data.totals.upcoming_events_count}</Text>
                <Text style={[styles.kpiLabel, { color: t.textMuted }]}>Upcoming Events</Text>
              </View>
              <View style={[styles.kpiBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={[styles.kpiNum, { color: t.accent }]}>{data.totals.attended_count}</Text>
                <Text style={[styles.kpiLabel, { color: t.textMuted }]}>Checked In</Text>
              </View>
            </View>
            <View style={styles.badgeWrap}>
              <DestBadge theme="clubs" label={`Pending pay: ${data.totals.pending_payment_registrations}`} tone="accent" />
              <DestBadge theme="clubs" label={`Waitlist: ${data.totals.waitlisted_registrations}`} tone="secondary" />
              <DestBadge theme="clubs" label={`WL offered: ${data.totals.waitlist_offered_registrations}`} tone="secondary" />
              <DestBadge theme="clubs" label={`Cancelled: ${data.totals.cancelled_registrations}`} tone="danger" />
              <DestBadge theme="clubs" label={`Refunded: ${data.totals.refunded_registrations}`} tone="secondary" />
            </View>
          </DestPanel>

          {/* Coordinated / Advised Clubs */}
          <DestPanel theme="clubs">
            <Text style={[styles.sectionTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
              Your Clubs ({data.coordinated_clubs.length})
            </Text>
            {data.coordinated_clubs.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                You do not currently hold an active Faculty Coordinator or Advisor appointment for any club.
              </Text>
            ) : (
              data.coordinated_clubs.map((c) => (
                <Pressable
                  key={c.id}
                  onPress={() => router.push(`/(manage)/manage-club/${c.id}` as never)}
                  style={[styles.rowCard, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: t.text, fontWeight: '800', fontSize: 14.5 }}>{c.name}</Text>
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      {c.category} · {c.roles.map((r) => r.replace(/_/g, ' ')).join(', ')}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      {c.event_count} events ({c.upcoming_event_count} upcoming)
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ color: t.accent, fontWeight: '900', fontSize: 16 }}>
                      {c.confirmed_registrations}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 10.5 }}>confirmed</Text>
                  </View>
                </Pressable>
              ))
            )}
          </DestPanel>

          {/* Upcoming Events */}
          <DestPanel theme="clubs">
            <Text style={[styles.sectionTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
              Upcoming Activities & Events ({upcomingEvents.length})
            </Text>
            {upcomingEvents.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No upcoming events under your clubs.</Text>
            ) : (
              upcomingEvents.map((ev) => (
                <Pressable
                  key={ev.id}
                  onPress={() => router.push(`/(manage)/event-detail/${ev.id}` as never)}
                  style={[styles.rowCard, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}
                >
                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={styles.rowHeader}>
                      <Text style={{ color: t.text, fontWeight: '800', fontSize: 14, flex: 1 }} numberOfLines={1}>
                        {ev.title}
                      </Text>
                      <DestBadge
                        theme="clubs"
                        label={ev.is_published ? (ev.is_paid ? 'Paid' : 'Free') : 'Draft'}
                        tone={ev.is_published ? 'success' : 'secondary'}
                      />
                    </View>
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      {ev.club_name} · {ev.venue}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      {formatTimestampInCollegeTz(ev.start_at, tz)}
                    </Text>
                    <View style={styles.badgeWrap}>
                      <DestBadge theme="clubs" label={`Attended ${ev.attended_count}`} tone="secondary" />
                      <DestBadge theme="clubs" label={`Pending ${ev.pending_payment_registrations}`} tone="accent" />
                      <DestBadge theme="clubs" label={`WL ${ev.waitlisted_registrations}`} tone="secondary" />
                      {ev.cancelled_registrations > 0 ? (
                        <DestBadge theme="clubs" label={`Cancelled ${ev.cancelled_registrations}`} tone="danger" />
                      ) : null}
                      {ev.refunded_registrations > 0 ? (
                        <DestBadge theme="clubs" label={`Refunded ${ev.refunded_registrations}`} tone="secondary" />
                      ) : null}
                    </View>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ color: t.accent, fontWeight: '900', fontSize: 15 }}>
                      {ev.confirmed_registrations}/{ev.capacity}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 10.5 }}>confirmed</Text>
                  </View>
                </Pressable>
              ))
            )}
          </DestPanel>

          {/* College-Wide Fests (counts only) */}
          <DestPanel theme="clubs">
            <Text style={[styles.sectionTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
              College Fests ({data.fests.length})
            </Text>
            {data.fests.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No published college fests.</Text>
            ) : (
              data.fests.map((f) => (
                <Pressable
                  key={f.id}
                  onPress={() => router.push(`/(manage)/fest-detail/${f.id}` as never)}
                  style={[styles.rowCard, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}
                >
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: t.text, fontWeight: '800', fontSize: 14 }}>{f.name}</Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      {formatTimestampInCollegeTz(f.start_at, tz)} · {f.sub_event_count} sub-events
                    </Text>
                    <View style={styles.badgeWrap}>
                      <DestBadge theme="clubs" label={`Passes: ${f.pass_confirmed}`} tone="success" />
                      <DestBadge theme="clubs" label={`Pending: ${f.pass_pending_payment}`} tone="accent" />
                      {f.pass_cancelled > 0 ? (
                        <DestBadge theme="clubs" label={`Cancelled: ${f.pass_cancelled}`} tone="danger" />
                      ) : null}
                      {f.pass_refunded > 0 ? (
                        <DestBadge theme="clubs" label={`Refunded: ${f.pass_refunded}`} tone="secondary" />
                      ) : null}
                    </View>
                  </View>
                </Pressable>
              ))
            )}
          </DestPanel>

          {pastEvents.length > 0 ? (
            <DestPanel theme="clubs">
              <Text style={[styles.sectionTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
                Past Club Events ({pastEvents.length})
              </Text>
              {pastEvents.map((ev) => (
                <Pressable
                  key={ev.id}
                  onPress={() => router.push(`/(manage)/event-detail/${ev.id}` as never)}
                  style={[styles.rowCard, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: t.text, fontWeight: '700', fontSize: 13.5 }} numberOfLines={1}>
                      {ev.title}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      {ev.club_name} · {formatTimestampInCollegeTz(ev.start_at, tz)}
                    </Text>
                  </View>
                  <Text style={{ color: t.accent, fontWeight: '800', fontSize: 13 }}>
                    {ev.confirmed_registrations} reg · {ev.attended_count} in
                  </Text>
                </Pressable>
              ))}
            </DestPanel>
          ) : null}
        </>
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: 40, alignItems: 'center' },
  sectionTitle: { fontSize: 17, fontWeight: '900' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiBox: {
    width: '47%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 2,
  },
  kpiNum: { fontSize: 22, fontWeight: '900' },
  kpiLabel: { fontSize: 11.5, fontWeight: '600' },
  badgeWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  rowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
