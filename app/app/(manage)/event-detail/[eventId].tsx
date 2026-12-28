import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { formatPrice, type EventItem } from '@/types/events';

interface EventAnalytics {
  event_id: string;
  title: string;
  capacity: number;
  is_paid: boolean;
  total_registration_records?: number;
  total_applications: number;
  confirmed_registrations: number;
  attended_count?: number;
  pending_payment_registrations?: number;
  waitlist_offered_registrations?: number;
  waitlisted_registrations: number;
  refunded_registrations: number;
  cancelled_registrations: number;
}

function openDedicatedRoute(path: string): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const opened = window.open(path, '_blank', 'noopener,noreferrer');
    if (opened) return;
  }
  router.push(path as never);
}

function toDatePart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toTimePart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseLocalDateTime(dateStr: string, timeStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) || !/^\d{2}:\d{2}$/.test(timeStr.trim())) {
    return null;
  }
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const [hh, mm] = timeStr.trim().split(':').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
}

export default function EventDetailManageScreen() {
  const { eventId } = useLocalSearchParams<{ eventId?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('events');

  const [ev, setEv] = useState<EventItem | null>(null);
  const [analytics, setAnalytics] = useState<EventAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusCode, setStatusCode] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Schedule editor
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('');
  const [venueEdit, setVenueEdit] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [conflicts, setConflicts] = useState<{ event_id: string; title: string; venue: string; reasons: string[] }[]>([]);

  const load = useCallback(async () => {
    const id = typeof eventId === 'string' ? eventId.trim() : '';
    if (!id || !accessToken) {
      setEv(null);
      setAnalytics(null);
      setLoading(false);
      setError('Invalid event ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setStatusCode(null);
    setEv(null);
    setAnalytics(null);
    try {
      const [item, an] = await Promise.all([
        apiRequest<EventItem>(`/events/${encodeURIComponent(id)}`, { token: accessToken }),
        apiRequest<EventAnalytics>(`/events/${encodeURIComponent(id)}/analytics`, { token: accessToken }).catch(() => null),
      ]);
      setEv(item);
      setAnalytics(an);
      setStartDate(toDatePart(item.start_at));
      setStartTime(toTimePart(item.start_at));
      setEndDate(toDatePart(item.end_at));
      setEndTime(toTimePart(item.end_at));
      setVenueEdit(item.venue || '');
    } catch (err) {
      const st = (err as { status?: number })?.status ?? null;
      setStatusCode(st);
      setError(
        st === 404
          ? 'This event could not be found.'
          : st === 403
            ? 'You do not have permission to view this event.'
            : err instanceof Error
              ? err.message
              : 'Unable to load event.'
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events'], load);

  const checkScheduleConflicts = async () => {
    if (!ev || !accessToken) return;
    const s = parseLocalDateTime(startDate, startTime);
    const e = parseLocalDateTime(endDate, endTime);
    if (!s || !e) {
      setError('Enter valid dates (YYYY-MM-DD) and times (HH:MM).');
      return;
    }
    if (e <= s) {
      setError('End date/time must be later than start date/time.');
      return;
    }
    setError(null);
    try {
      const res = await apiRequest<{ has_conflicts: boolean; conflicts: typeof conflicts }>(
        `/events/check-conflicts?club_id=${encodeURIComponent(ev.club_id)}&venue=${encodeURIComponent(venueEdit.trim() || ev.venue)}&start_at=${encodeURIComponent(s.toISOString())}&end_at=${encodeURIComponent(e.toISOString())}&exclude_event_id=${encodeURIComponent(ev.id)}`,
        { token: accessToken }
      );
      setConflicts(res.conflicts || []);
      setFeedback(
        res.has_conflicts
          ? `Found ${res.conflicts.length} overlapping item(s). Provide a reason to override.`
          : 'No schedule or venue conflicts detected.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Conflict check failed.');
    }
  };

  const saveSchedule = async () => {
    if (!ev || !accessToken || busy) return;
    const s = parseLocalDateTime(startDate, startTime);
    const e = parseLocalDateTime(endDate, endTime);
    if (!s || !e) {
      setError('Enter valid dates (YYYY-MM-DD) and times (HH:MM).');
      return;
    }
    if (e <= s) {
      setError('End date/time must be later than start date/time.');
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/events/${encodeURIComponent(ev.id)}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({
          venue: venueEdit.trim() || ev.venue,
          start_at: s.toISOString(),
          end_at: e.toISOString(),
          conflict_override_reason: overrideReason.trim() || null,
        }),
      });
      setEditingSchedule(false);
      setConflicts([]);
      setOverrideReason('');
      setFeedback('Event schedule updated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update schedule.');
    } finally {
      setBusy(false);
    }
  };

  const togglePublish = async () => {
    if (!ev || !accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${encodeURIComponent(ev.id)}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({ is_published: !ev.is_published }),
      });
      setFeedback(ev.is_published ? 'Moved event to Draft.' : 'Event published.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update status.');
    } finally {
      setBusy(false);
    }
  };

  const toggleCancel = async () => {
    if (!ev || !accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${encodeURIComponent(ev.id)}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({ is_cancelled: !ev.is_cancelled }),
      });
      setFeedback(ev.is_cancelled ? 'Event re-opened.' : 'Event cancelled.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update event.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DestinationScreen
      theme="events"
      kicker="Event Details"
      title={ev ? ev.title : loading ? 'Loading Event...' : 'Event'}
      subtitle={ev ? `${ev.club_name} · ${ev.category}` : undefined}
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestButton
        theme="events"
        title="← Back"
        variant="secondary"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))}
      />
      {error ? (
        <DestPanel theme="events">
          <DestBanner theme="events" tone="error" text={error} />
          {statusCode === 404 || statusCode === 403 ? (
            <DestButton theme="events" title="Return to Home" variant="secondary" onPress={() => router.replace('/home')} />
          ) : null}
        </DestPanel>
      ) : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}
      {loading ? <ActivityIndicator color={t.accent} style={{ marginVertical: 20 }} /> : null}

      {ev ? (
        <>
          <DestPanel theme="events">
            <View style={styles.rowBetween}>
              <Text style={[styles.title, { color: t.text, flex: 1 }]}>{ev.title}</Text>
              <DestBadge
                theme="events"
                label={ev.is_cancelled ? 'Cancelled' : ev.is_published ? 'Published' : 'Draft'}
                tone={ev.is_cancelled ? 'danger' : ev.is_published ? 'success' : 'secondary'}
              />
            </View>
            {ev.description ? <Text style={{ color: t.textMuted, fontSize: 13.5 }}>{ev.description}</Text> : null}
            <Text style={{ color: t.accent, fontSize: 13, fontWeight: '700' }}>
              Starts: {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
            </Text>
            <Text style={{ color: t.accent, fontSize: 13, fontWeight: '700' }}>
              Ends: {formatTimestampInCollegeTz(ev.end_at, user?.college?.timezone)}
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
              Venue: {ev.venue} · Fee: {formatPrice(ev.price_paise, ev.currency)} · Seats: {ev.capacity} · OD: {ev.od_eligible ? 'Eligible' : 'No'}
            </Text>
            {ev.eligibility_text ? (
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>Eligibility: {ev.eligibility_text}</Text>
            ) : null}

            <View style={styles.rowWrap}>
              <DestButton
                theme="events"
                title="Open Registration Sheet"
                onPress={() => openDedicatedRoute(`/(manage)/event-sheet/${ev.id}`)}
              />
              <DestButton
                theme="events"
                title="Open Attendance"
                variant="secondary"
                onPress={() => openDedicatedRoute(`/(manage)/event-attendance/${ev.id}`)}
              />
            </View>

            <View style={styles.rowWrap}>
              <DestButton
                theme="events"
                title={editingSchedule ? 'Close Schedule Editor' : 'Edit Schedule'}
                variant="secondary"
                onPress={() => setEditingSchedule((v) => !v)}
              />
              <DestButton
                theme="events"
                title={ev.is_published ? 'Move to Draft' : 'Publish'}
                variant="secondary"
                loading={busy}
                onPress={() => void togglePublish()}
              />
              <DestButton
                theme="events"
                title={ev.is_cancelled ? 'Re-open Event' : 'Cancel Event'}
                variant={ev.is_cancelled ? 'secondary' : 'danger'}
                loading={busy}
                onPress={() => void toggleCancel()}
              />
            </View>
          </DestPanel>

          {analytics ? (
            <DestPanel theme="events">
              <Text style={[styles.sectionTitle, { color: t.accent }]}>
                Registration & Attendance Summary
              </Text>
              <Text style={{ color: t.text, fontSize: 14, fontWeight: '800' }}>
                Confirmed: {analytics.confirmed_registrations}/{analytics.capacity} seats
                {typeof analytics.attended_count === 'number'
                  ? ` · Attended: ${analytics.attended_count}/${analytics.confirmed_registrations}`
                  : ''}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                Pending pay: {analytics.pending_payment_registrations ?? 0} · WL offered: {analytics.waitlist_offered_registrations ?? 0} · Waitlist: {analytics.waitlisted_registrations} · Refunded: {analytics.refunded_registrations} · Cancelled: {analytics.cancelled_registrations} · All records: {analytics.total_registration_records ?? analytics.total_applications}
              </Text>
            </DestPanel>
          ) : null}

          {editingSchedule ? (
            <DestPanel theme="events">
              <Text style={[styles.sectionTitle, { color: t.accent }]}>
                Edit Schedule ({user?.college?.timezone || 'Asia/Kolkata'})
              </Text>
              <Text style={[styles.label, { color: t.textMuted }]}>Venue</Text>
              <TextInput
                value={venueEdit}
                onChangeText={setVenueEdit}
                placeholder="Venue name or Online"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Start Date (YYYY-MM-DD)</Text>
                  <TextInput
                    value={startDate}
                    onChangeText={setStartDate}
                    placeholder="2027-01-15"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Start Time (HH:MM)</Text>
                  <TextInput
                    value={startTime}
                    onChangeText={setStartTime}
                    placeholder="09:30"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </View>
              </View>
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>End Date (YYYY-MM-DD)</Text>
                  <TextInput
                    value={endDate}
                    onChangeText={setEndDate}
                    placeholder="2027-01-15"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>End Time (HH:MM)</Text>
                  <TextInput
                    value={endTime}
                    onChangeText={setEndTime}
                    placeholder="12:30"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </View>
              </View>
              {conflicts.length > 0 ? (
                <>
                  <DestBanner
                    theme="events"
                    tone="warning"
                    text={`Conflicts: ${conflicts.map((c) => `${c.title} @ ${c.venue} (${c.reasons.join(', ')})`).join(' · ')}`}
                  />
                  <Text style={[styles.label, { color: t.textMuted }]}>Override Reason (required to proceed)</Text>
                  <TextInput
                    value={overrideReason}
                    onChangeText={setOverrideReason}
                    placeholder="Explain why this overlap is authorised"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </>
              ) : null}
              <View style={styles.rowWrap}>
                <DestButton theme="events" title="Check Conflicts" variant="secondary" onPress={() => void checkScheduleConflicts()} />
                <DestButton theme="events" title="Save Schedule" loading={busy} onPress={() => void saveSchedule()} />
              </View>
            </DestPanel>
          ) : null}
        </>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: '900' },
  sectionTitle: { fontSize: 15.5, fontWeight: '800' },
  label: { fontSize: 12, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
