import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ClubDetail } from '@/types/clubs';
import { formatPrice, type EventItem, type EventRegistration } from '@/types/events';

interface ConflictRow {
  event_id: string;
  title: string;
  club_name?: string;
  venue: string;
  reasons: string[];
}

interface AnalyticsResp {
  capacity: number;
  is_paid: boolean;
  confirmed_registrations: number;
  attended_count: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  total_registration_records: number;
}

interface ScannerRow {
  id: string;
  event_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
}

interface DirUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

const CATEGORIES = ['Activity', 'Workshop', 'Technical', 'Cultural', 'Seminar', 'Competition'] as const;

function parseDateTimeInput(dateStr: string, timeStr: string): Date | null {
  const d = dateStr.trim();
  const tm = timeStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(tm)) return null;
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = tm.split(':').map(Number);
  if (m < 1 || m > 12 || day < 1 || day > 31 || hh > 23 || mm > 59) return null;
  const out = new Date(y, m - 1, day, hh, mm, 0, 0);
  return Number.isNaN(out.getTime()) ? null : out;
}

function toLocalDateStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toLocalTimeStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Dedicated Student Club Head event creation & management workspace.
 * Lives strictly under `/(student)/` — never redirects Club Heads into the faculty-only `/(manage)/` layout.
 * Reuses the existing `/events` API and validation logic; backend RBAC remains authoritative.
 */
export default function ClubHeadEventsScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('events');

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Create form state (empty defaults — explicit input required)
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<string>('Activity');
  const [deliveryMode, setDeliveryMode] = useState<'offline' | 'online' | 'hybrid'>('offline');
  const [venue, setVenue] = useState('');
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('');
  const [regCloseDate, setRegCloseDate] = useState('');
  const [regCloseTime, setRegCloseTime] = useState('');
  const [capacity, setCapacity] = useState('');
  const [eligibilityText, setEligibilityText] = useState('');
  const [priceRupees, setPriceRupees] = useState('');
  const [odEligible, setOdEligible] = useState(true);
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [publishNow, setPublishNow] = useState(true);
  const [conflictOverrideReason, setConflictOverrideReason] = useState('');
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);

  // Selected event inspection / edit / registrations / scanners
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [analytics, setAnalytics] = useState<AnalyticsResp | null>(null);
  const [regs, setRegs] = useState<EventRegistration[]>([]);
  const [scanners, setScanners] = useState<ScannerRow[]>([]);
  const [dirQuery, setDirQuery] = useState('');
  const [dirMatches, setDirMatches] = useState<DirUser[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editVenue, setEditVenue] = useState('');
  const [editStartDate, setEditStartDate] = useState('');
  const [editStartTime, setEditStartTime] = useState('');
  const [editEndDate, setEditEndDate] = useState('');
  const [editEndTime, setEditEndTime] = useState('');
  const [editRegCloseDate, setEditRegCloseDate] = useState('');
  const [editRegCloseTime, setEditRegCloseTime] = useState('');
  const [editCapacity, setEditCapacity] = useState('');
  const [editEligibility, setEditEligibility] = useState('');
  const [editFeeRupees, setEditFeeRupees] = useState('');

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const [detail, evRows] = await Promise.all([
        apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken }),
        apiRequest<EventItem[]>(`/events?club_id=${clubId}&include_drafts=true`, { token: accessToken }),
      ]);
      setClub(detail);
      setEvents(Array.isArray(evRows) ? evRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load club events.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events', 'clubs', 'appointments', 'responsibilities'], load);

  const inspectEvent = async (evId: string) => {
    if (!accessToken) return;
    setSelectedEventId(evId);
    setError(null);
    try {
      const [an, rRows, scRows] = await Promise.all([
        apiRequest<AnalyticsResp>(`/events/${evId}/analytics`, { token: accessToken }),
        apiRequest<EventRegistration[]>(`/events/${evId}/registrations`, { token: accessToken }),
        apiRequest<ScannerRow[]>(`/events/${evId}/scanners`, { token: accessToken }),
      ]);
      setAnalytics(an);
      setRegs(Array.isArray(rRows) ? rRows : []);
      setScanners(Array.isArray(scRows) ? scRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load event details.');
    }
  };

  const checkConflicts = async () => {
    if (!accessToken || !clubId) return;
    const start = parseDateTimeInput(startDate, startTime);
    const end = parseDateTimeInput(endDate, endTime);
    if (!start || !end || end <= start) {
      setError('Enter valid Start and End dates (YYYY-MM-DD) and times (HH:MM), with End after Start.');
      return;
    }
    setError(null);
    try {
      const params = new URLSearchParams({
        club_id: clubId,
        venue: venue.trim() || 'TBD',
        start_at: start.toISOString(),
        end_at: end.toISOString(),
      });
      const rows = await apiRequest<ConflictRow[]>(`/events/check-conflicts?${params.toString()}`, {
        token: accessToken,
      });
      setConflicts(Array.isArray(rows) ? rows : []);
      if (rows.length === 0) setFeedback('No scheduling conflicts detected.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Conflict check failed.');
    }
  };

  const createClubEvent = async () => {
    if (!accessToken || !clubId || busy) return;
    if (title.trim().length < 2) {
      setError('Enter an activity or event title (at least 2 characters).');
      return;
    }
    if (venue.trim().length < 2) {
      setError('Enter a venue (or "Online").');
      return;
    }
    const start = parseDateTimeInput(startDate, startTime);
    const end = parseDateTimeInput(endDate, endTime);
    if (!start || !end) {
      setError('Enter valid Start and End Date (YYYY-MM-DD) and Time (HH:MM).');
      return;
    }
    if (end <= start) {
      setError('End date and time must be later than start date and time.');
      return;
    }
    let regCloseIso: string | null = null;
    if (regCloseDate.trim() || regCloseTime.trim()) {
      const rc = parseDateTimeInput(regCloseDate, regCloseTime);
      if (!rc) {
        setError('Enter both Registration Deadline Date (YYYY-MM-DD) and Time (HH:MM), or leave both empty.');
        return;
      }
      if (rc > end) {
        setError('Registration deadline must be on or before the event end time.');
        return;
      }
      regCloseIso = rc.toISOString();
    }
    const capNum = parseInt(capacity.trim(), 10);
    if (!Number.isFinite(capNum) || capNum < 1) {
      setError('Enter maximum seats/capacity (minimum 1).');
      return;
    }
    const feeNum = priceRupees.trim() === '' ? 0 : parseFloat(priceRupees.trim());
    if (!Number.isFinite(feeNum) || feeNum < 0) {
      setError('Registration fee must be empty/0 (free) or a positive amount in ₹.');
      return;
    }

    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const created = await apiRequest<EventItem>('/events', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          club_id: clubId,
          title: title.trim(),
          description: description.trim(),
          category,
          venue: venue.trim(),
          delivery_mode: deliveryMode,
          eligibility_text: eligibilityText.trim(),
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          reg_close_at: regCloseIso,
          capacity: capNum,
          price_paise: Math.round(feeNum * 100),
          od_eligible: odEligible,
          waitlist_enabled: waitlistEnabled,
          is_published: publishNow,
          conflict_override_reason: conflictOverrideReason.trim() || null,
        }),
      });
      setTitle('');
      setDescription('');
      setVenue('');
      setStartDate('');
      setStartTime('');
      setEndDate('');
      setEndTime('');
      setRegCloseDate('');
      setRegCloseTime('');
      setCapacity('');
      setEligibilityText('');
      setPriceRupees('');
      setConflictOverrideReason('');
      setConflicts([]);
      setFeedback(`${created.is_published ? 'Published' : 'Saved draft'} "${created.title}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create event.');
    } finally {
      setBusy(false);
    }
  };

  const togglePublish = async (ev: EventItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${ev.id}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({ is_published: !ev.is_published }),
      });
      setFeedback(ev.is_published ? `Moved "${ev.title}" to draft.` : `Published "${ev.title}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update publish status.');
    } finally {
      setBusy(false);
    }
  };

  const cancelOrDeleteEvent = async (ev: EventItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const resp = await apiRequest<{ result: string }>(`/events/${ev.id}`, {
        method: 'DELETE',
        token: accessToken,
      });
      setFeedback(`Event "${ev.title}" ${resp.result}.`);
      if (selectedEventId === ev.id) setSelectedEventId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove event.');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (ev: EventItem) => {
    setEditingId(ev.id);
    setEditTitle(ev.title);
    setEditVenue(ev.venue);
    setEditStartDate(toLocalDateStr(ev.start_at));
    setEditStartTime(toLocalTimeStr(ev.start_at));
    setEditEndDate(toLocalDateStr(ev.end_at));
    setEditEndTime(toLocalTimeStr(ev.end_at));
    setEditRegCloseDate(ev.reg_close_at ? toLocalDateStr(ev.reg_close_at) : '');
    setEditRegCloseTime(ev.reg_close_at ? toLocalTimeStr(ev.reg_close_at) : '');
    setEditCapacity(String(ev.capacity));
    setEditEligibility(ev.eligibility_text || '');
    setEditFeeRupees(ev.price_paise > 0 ? String(ev.price_paise / 100) : '');
  };

  const saveEdit = async () => {
    if (!accessToken || !editingId || busy) return;
    const start = parseDateTimeInput(editStartDate, editStartTime);
    const end = parseDateTimeInput(editEndDate, editEndTime);
    if (!start || !end || end <= start) {
      setError('Enter valid Start/End dates and times with End after Start.');
      return;
    }
    let regCloseIso: string | null = null;
    if (editRegCloseDate.trim() || editRegCloseTime.trim()) {
      const rc = parseDateTimeInput(editRegCloseDate, editRegCloseTime);
      if (!rc || rc > end) {
        setError('Registration deadline must be valid and on or before End time.');
        return;
      }
      regCloseIso = rc.toISOString();
    }
    const capNum = parseInt(editCapacity.trim(), 10);
    if (!Number.isFinite(capNum) || capNum < 1) {
      setError('Capacity must be at least 1.');
      return;
    }
    const feeNum = editFeeRupees.trim() === '' ? 0 : parseFloat(editFeeRupees.trim());
    if (!Number.isFinite(feeNum) || feeNum < 0) {
      setError('Registration fee must be 0 or positive.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${editingId}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({
          title: editTitle.trim(),
          venue: editVenue.trim(),
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          reg_close_at: regCloseIso,
          capacity: capNum,
          eligibility_text: editEligibility.trim(),
          price_paise: Math.round(feeNum * 100),
        }),
      });
      setEditingId(null);
      setFeedback('Event updated.');
      await load();
      if (selectedEventId) await inspectEvent(selectedEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save event changes.');
    } finally {
      setBusy(false);
    }
  };

  const searchScanners = async () => {
    if (!accessToken || !dirQuery.trim()) return;
    setError(null);
    try {
      const rows = await apiRequest<DirUser[]>(
        `/directory?q=${encodeURIComponent(dirQuery.trim())}`,
        { token: accessToken }
      );
      setDirMatches(Array.isArray(rows) ? rows.filter((u) => u.role !== 'college_admin') : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  };

  const assignScanner = async (target: DirUser) => {
    if (!accessToken || !selectedEventId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${selectedEventId}/scanners`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ user_id: target.id }),
      });
      setFeedback(`Assigned QR scanning duty to ${target.name}.`);
      setDirQuery('');
      setDirMatches([]);
      await inspectEvent(selectedEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign scanner.');
    } finally {
      setBusy(false);
    }
  };

  const revokeScanner = async (sc: ScannerRow) => {
    if (!accessToken || !selectedEventId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${selectedEventId}/scanners/${sc.id}`, {
        method: 'DELETE',
        token: accessToken,
      });
      setFeedback(`Revoked QR scanning duty for ${sc.user_name}.`);
      await inspectEvent(selectedEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke scanner.');
    } finally {
      setBusy(false);
    }
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(student)/my-memberships');
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="events" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  const isClubHead = Boolean(user?.role === 'student' && club?.my_roles.includes('club_head'));
  if (!club || !isClubHead) {
    return (
      <DestinationScreen theme="events" kicker="Club Events" title="Restricted">
        <DestPanel theme="events">
          <DestBanner
            theme="events"
            tone="error"
            text={error || 'Active Club Head appointment for this club is required.'}
          />
          <DestButton theme="events" title="Back" variant="secondary" onPress={goBack} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  const tz = user?.college?.timezone;
  const selectedEv = events.find((e) => e.id === selectedEventId) || null;

  return (
    <DestinationScreen
      theme="events"
      kicker="Club Head Event Desk"
      title={club.name}
      subtitle="Create and publish club activities and events, manage registrations, and assign event-specific QR scanners. College-wide fests remain administrator-only."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}

      {/* Create Club Activity / Event */}
      <DestPanel theme="events">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Create Activity / Event
        </Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder="Event or activity title"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="Short description"
          placeholderTextColor={t.textMuted}
          multiline
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text, minHeight: 62 }]}
        />
        <Text style={[styles.label, { color: t.textMuted }]}>Category</Text>
        <DestChipRow
          theme="events"
          options={[...CATEGORIES]}
          value={category}
          onSelect={setCategory}
        />
        <Text style={[styles.label, { color: t.textMuted }]}>Delivery Mode</Text>
        <DestChipRow
          theme="events"
          options={['offline', 'online', 'hybrid']}
          value={deliveryMode}
          onSelect={(v) => setDeliveryMode(v as 'offline' | 'online' | 'hybrid')}
        />
        <TextInput
          value={venue}
          onChangeText={setVenue}
          placeholder="Venue (e.g. Robotics Lab, Auditorium, or Online)"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <Text style={[styles.label, { color: t.textMuted }]}>Start Date & Time (local; saved in UTC)</Text>
        <View style={styles.twoCol}>
          <TextInput
            value={startDate}
            onChangeText={setStartDate}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={startTime}
            onChangeText={setStartTime}
            placeholder="HH:MM"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
        </View>
        <Text style={[styles.label, { color: t.textMuted }]}>End Date & Time</Text>
        <View style={styles.twoCol}>
          <TextInput
            value={endDate}
            onChangeText={setEndDate}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={endTime}
            onChangeText={setEndTime}
            placeholder="HH:MM"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
        </View>
        <Text style={[styles.label, { color: t.textMuted }]}>Registration Deadline (optional)</Text>
        <View style={styles.twoCol}>
          <TextInput
            value={regCloseDate}
            onChangeText={setRegCloseDate}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={regCloseTime}
            onChangeText={setRegCloseTime}
            placeholder="HH:MM"
            placeholderTextColor={t.textMuted}
            style={[styles.input, styles.colInput, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
        </View>
        <View style={styles.twoCol}>
          <View style={styles.colInput}>
            <Text style={[styles.label, { color: t.textMuted }]}>Capacity (seats)</Text>
            <TextInput
              value={capacity}
              onChangeText={setCapacity}
              placeholder="e.g. 50"
              keyboardType="number-pad"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
          </View>
          <View style={styles.colInput}>
            <Text style={[styles.label, { color: t.textMuted }]}>Fee (₹, blank = free)</Text>
            <TextInput
              value={priceRupees}
              onChangeText={setPriceRupees}
              placeholder="0"
              keyboardType="decimal-pad"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
          </View>
        </View>
        <TextInput
          value={eligibilityText}
          onChangeText={setEligibilityText}
          placeholder="Eligibility (e.g. Open to all SNUC students)"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <View style={styles.rowWrap}>
          <Pressable
            onPress={() => setOdEligible((v) => !v)}
            style={[styles.toggleChip, { borderColor: odEligible ? t.accent : t.border, backgroundColor: odEligible ? t.surfaceAlt : 'transparent' }]}
          >
            <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>OD Eligible: {odEligible ? 'Yes' : 'No'}</Text>
          </Pressable>
          <Pressable
            onPress={() => setWaitlistEnabled((v) => !v)}
            style={[styles.toggleChip, { borderColor: waitlistEnabled ? t.accent : t.border, backgroundColor: waitlistEnabled ? t.surfaceAlt : 'transparent' }]}
          >
            <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>Waitlist: {waitlistEnabled ? 'On' : 'Off'}</Text>
          </Pressable>
          <Pressable
            onPress={() => setPublishNow((v) => !v)}
            style={[styles.toggleChip, { borderColor: publishNow ? t.accent : t.border, backgroundColor: publishNow ? t.surfaceAlt : 'transparent' }]}
          >
            <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>{publishNow ? 'Publish Immediately' : 'Save as Draft'}</Text>
          </Pressable>
        </View>
        {conflicts.length > 0 ? (
          <View style={[styles.conflictBox, { borderColor: '#F59E0B', backgroundColor: t.surfaceAlt }]}>
            <Text style={{ color: '#F59E0B', fontWeight: '800', fontSize: 12.5 }}>
              {conflicts.length} scheduling conflict(s) detected:
            </Text>
            {conflicts.slice(0, 4).map((c) => (
              <Text key={c.event_id} style={{ color: t.textMuted, fontSize: 11.5 }}>
                • {c.title} ({c.venue}) — {c.reasons.join(', ')}
              </Text>
            ))}
            <TextInput
              value={conflictOverrideReason}
              onChangeText={setConflictOverrideReason}
              placeholder="Override reason (required if overriding a conflict)"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surface, borderColor: t.border, color: t.text }]}
            />
          </View>
        ) : null}
        <View style={styles.rowWrap}>
          <DestButton theme="events" title="Check Schedule Conflicts" variant="secondary" onPress={() => void checkConflicts()} />
          <DestButton theme="events" title={publishNow ? 'Create & Publish' : 'Save Draft'} loading={busy} onPress={() => void createClubEvent()} />
        </View>
      </DestPanel>

      {/* Authorised Club Events List */}
      <DestPanel theme="events">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          {club.name} Events ({events.length})
        </Text>
        {events.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No events created for this club yet.</Text>
        ) : (
          events.map((ev) => (
            <View
              key={ev.id}
              style={[styles.eventBox, { backgroundColor: t.surfaceAlt, borderColor: selectedEventId === ev.id ? t.accent : t.border }]}
            >
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: t.text, fontWeight: '800', fontSize: 14.5 }}>{ev.title}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {ev.category} · {ev.venue} · {formatPrice(ev.price_paise, ev.currency)}
                  </Text>
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                    {formatTimestampInCollegeTz(ev.start_at, tz)} → {formatTimestampInCollegeTz(ev.end_at, tz)}
                  </Text>
                  {ev.reg_close_at ? (
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      Reg deadline: {formatTimestampInCollegeTz(ev.reg_close_at, tz)}
                    </Text>
                  ) : null}
                </View>
                <DestBadge
                  theme="events"
                  label={ev.is_cancelled ? 'Cancelled' : ev.is_published ? 'Published' : 'Draft'}
                  tone={ev.is_cancelled ? 'danger' : ev.is_published ? 'success' : 'secondary'}
                />
              </View>
              <View style={styles.rowWrap}>
                <DestButton theme="events" title="Registrations & Scanners" variant="secondary" onPress={() => void inspectEvent(ev.id)} />
                <DestButton theme="events" title="Edit" variant="secondary" onPress={() => startEdit(ev)} />
                <DestButton
                  theme="events"
                  title={ev.is_published ? 'Move to Draft' : 'Publish'}
                  variant="secondary"
                  loading={busy}
                  onPress={() => void togglePublish(ev)}
                />
                {!ev.is_cancelled ? (
                  <DestButton theme="events" title="Cancel / Delete" variant="danger" loading={busy} onPress={() => void cancelOrDeleteEvent(ev)} />
                ) : null}
              </View>

              {editingId === ev.id ? (
                <View style={[styles.editBox, { borderColor: t.border, backgroundColor: t.surface }]}>
                  <Text style={{ color: t.accent, fontWeight: '800', fontSize: 13 }}>Edit Event</Text>
                  <TextInput value={editTitle} onChangeText={setEditTitle} placeholder="Title" placeholderTextColor={t.textMuted} style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  <TextInput value={editVenue} onChangeText={setEditVenue} placeholder="Venue" placeholderTextColor={t.textMuted} style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  <View style={styles.twoCol}>
                    <TextInput value={editStartDate} onChangeText={setEditStartDate} placeholder="Start YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                    <TextInput value={editStartTime} onChangeText={setEditStartTime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  </View>
                  <View style={styles.twoCol}>
                    <TextInput value={editEndDate} onChangeText={setEditEndDate} placeholder="End YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                    <TextInput value={editEndTime} onChangeText={setEditEndTime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  </View>
                  <View style={styles.twoCol}>
                    <TextInput value={editRegCloseDate} onChangeText={setEditRegCloseDate} placeholder="Deadline YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                    <TextInput value={editRegCloseTime} onChangeText={setEditRegCloseTime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  </View>
                  <View style={styles.twoCol}>
                    <TextInput value={editCapacity} onChangeText={setEditCapacity} placeholder="Capacity" keyboardType="number-pad" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                    <TextInput value={editFeeRupees} onChangeText={setEditFeeRupees} placeholder="Fee ₹" keyboardType="decimal-pad" placeholderTextColor={t.textMuted} style={[styles.input, styles.colInput, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  </View>
                  <TextInput value={editEligibility} onChangeText={setEditEligibility} placeholder="Eligibility" placeholderTextColor={t.textMuted} style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]} />
                  <View style={styles.rowWrap}>
                    <DestButton theme="events" title="Save Changes" loading={busy} onPress={() => void saveEdit()} />
                    <DestButton theme="events" title="Discard" variant="secondary" onPress={() => setEditingId(null)} />
                  </View>
                </View>
              ) : null}
            </View>
          ))
        )}
      </DestPanel>

      {/* Selected Event: Registrations, Analytics & QR Scanner Duty (NO scanning here!) */}
      {selectedEv ? (
        <DestPanel theme="events">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            {selectedEv.title} · Details
          </Text>
          {analytics ? (
            <View style={styles.rowWrap}>
              <DestBadge theme="events" label={`Confirmed: ${analytics.confirmed_registrations}/${analytics.capacity}`} tone="success" />
              <DestBadge theme="events" label={`Attended: ${analytics.attended_count}`} tone="secondary" />
              <DestBadge theme="events" label={`Pending pay: ${analytics.pending_payment_registrations}`} tone="accent" />
              <DestBadge theme="events" label={`Waitlist: ${analytics.waitlisted_registrations}`} tone="secondary" />
              <DestBadge theme="events" label={`Cancelled: ${analytics.cancelled_registrations}`} tone="danger" />
            </View>
          ) : null}

          <Text style={[styles.subTitle, { color: t.text }]}>Registrations ({regs.length})</Text>
          {regs.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 12.5 }}>No registrations yet.</Text>
          ) : (
            regs.map((r) => (
              <View key={r.id} style={[styles.regRow, { borderColor: t.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontWeight: '700', fontSize: 13 }}>{r.user_name}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{r.user_email}</Text>
                </View>
                <DestBadge theme="events" label={r.od_marked ? `${r.status} · OD` : r.status} tone={r.status === 'confirmed' ? 'success' : 'secondary'} />
              </View>
            ))
          )}

          <Text style={[styles.subTitle, { color: t.text, marginTop: 8 }]}>
            Assigned QR Scanners ({scanners.length})
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12 }}>
            Club Heads cannot scan QR tickets by default. Assign eligible Vertical Members to scan this event.
          </Text>
          {scanners.map((sc) => (
            <View key={sc.id} style={[styles.regRow, { borderColor: t.border }]}>
              <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                {sc.user_name} ({sc.user_role}) · {sc.user_email}
              </Text>
              <DestButton theme="events" title="Revoke" variant="danger" loading={busy} onPress={() => void revokeScanner(sc)} />
            </View>
          ))}
          <TextInput
            value={dirQuery}
            onChangeText={setDirQuery}
            placeholder="Search member to assign QR scanning duty"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <DestButton theme="events" title="Search Users" variant="secondary" onPress={() => void searchScanners()} />
          {dirMatches.map((m) => (
            <View key={m.id} style={[styles.regRow, { borderColor: t.border }]}>
              <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                {m.name} ({m.role}) · {m.email}
              </Text>
              <DestButton theme="events" title="Assign" loading={busy} onPress={() => void assignScanner(m)} />
            </View>
          ))}
        </DestPanel>
      ) : null}

      <DestButton theme="events" title="Back" variant="secondary" onPress={goBack} />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sectionTitle: { fontSize: 17, fontWeight: '900' },
  subTitle: { fontSize: 14, fontWeight: '800', marginTop: 4 },
  label: { fontSize: 11.5, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5 },
  twoCol: { flexDirection: 'row', gap: 8 },
  colInput: { flex: 1 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  toggleChip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  conflictBox: { borderWidth: 1.2, borderRadius: 12, padding: 10, gap: 6 },
  eventBox: { borderWidth: 1.2, borderRadius: 14, padding: 12, gap: 8 },
  editBox: { borderWidth: 1, borderRadius: 12, padding: 10, gap: 8, marginTop: 4 },
  regRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 6, borderTopWidth: 1 },
});
