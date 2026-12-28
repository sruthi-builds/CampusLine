import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { router, useLocalSearchParams } from 'expo-router';
import { API_BASE_URL, apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
import { pickAndUploadImage } from '@/utils/mediaUpload';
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
import type { ClubSummary, PageOut } from '@/types/clubs';
import { formatPrice, type EventItem, type EventRegistration } from '@/types/events';

export default function ManageEventsScreen() {
  const { user, accessToken } = useAuth();
  const params = useLocalSearchParams<{ eventId?: string; scannerOnly?: string }>();
  const t = useDestination('events');
  const isCollegeAdmin = user?.role === 'college_admin';
  const scannerOnlyMode = !isCollegeAdmin && (params.scannerOnly === '1' || user?.role === 'student');

  const [clubs, setClubs] = useState<ClubSummary[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [regs, setRegs] = useState<EventRegistration[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [sessionOpen, setSessionOpen] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanResult, setScanResult] = useState<{
    ok: boolean;
    text: string;
    studentMeta?: string;
    idImageUri?: string | null;
    idImageLoading?: boolean;
  } | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [sheetVersions, setSheetVersions] = useState<{ id: string; version_number: number; created_at: string }[]>([]);
  const [conflicts, setConflicts] = useState<{ event_id: string; title: string; venue: string; reasons: string[] }[]>([]);
  const [analytics, setAnalytics] = useState<{
    capacity?: number;
    total_applications: number;
    total_registration_records?: number;
    pending_payment_registrations?: number;
    waitlist_offered_registrations?: number;
    pending_applications: number;
    confirmed_registrations: number;
    attended_count?: number;
    cancelled_registrations: number;
    waitlisted_registrations: number;
    refunded_registrations: number;
    is_paid?: boolean;
  } | null>(null);
  const [scanners, setScanners] = useState<{ id: string; user_id: string; user_name: string; user_email: string; user_role: string }[]>([]);
  const [scannableEventIds, setScannableEventIds] = useState<Set<string>>(new Set());
  const [scannerQuery, setScannerQuery] = useState('');
  const [scannerCandidates, setScannerCandidates] = useState<{ id: string; name: string; email: string; role: string }[]>([]);

  // Create form
  const [clubId, setClubId] = useState('');
  const [title, setTitle] = useState('');
  const [venue, setVenue] = useState('Main Auditorium');
  const [deliveryMode, setDeliveryMode] = useState<'offline' | 'online' | 'hybrid'>('offline');
  const [eligibilityText, setEligibilityText] = useState('');
  const [conflictOverrideReason, setConflictOverrideReason] = useState('');
  const [capacity, setCapacity] = useState('');
  const [priceRupees, setPriceRupees] = useState('');
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [externalRegUrl, setExternalRegUrl] = useState('');
  const [odEligible, setOdEligible] = useState(true);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    try {
      if (scannerOnlyMode) {
        const scRows = await apiRequest<EventItem[]>('/events/my-scannable', { token: accessToken });
        setEvents(scRows);
        setScannableEventIds(new Set(scRows.map((e) => e.id)));
        setClubs([]);
        if (params.eventId && scRows.some((e) => e.id === params.eventId)) {
          setSelectedEventId(params.eventId);
        }
      } else {
        const [cResp, eResp, scRows] = await Promise.all([
          apiRequest<PageOut<ClubSummary>>('/clubs?member_only=true&limit=100', { token: accessToken }),
          apiRequest<EventItem[]>('/events?include_drafts=true', { token: accessToken }),
          isCollegeAdmin
            ? Promise.resolve([] as EventItem[])
            : apiRequest<EventItem[]>('/events/my-scannable', { token: accessToken }).catch(() => [] as EventItem[]),
        ]);
        setClubs(cResp.items);
        if (!clubId && cResp.items[0]) setClubId(cResp.items[0].id);
        setEvents(eResp);
        setScannableEventIds(new Set(scRows.map((e) => e.id)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load events.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId, params.eventId, scannerOnlyMode]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events', 'responsibilities'], load);

  const loadSheet = async (evId: string) => {
    if (!accessToken) return;
    setSelectedEventId(evId);
    setError(null);
    try {
      const [rRows, sRows, vRows, an, scRows] = await Promise.all([
        apiRequest<EventRegistration[]>(`/events/${evId}/registrations`, { token: accessToken }).catch((err) => {
          if (isCollegeAdmin || scannerOnlyMode) return [] as EventRegistration[];
          throw err;
        }),
        apiRequest<{ id: string; name: string; is_open: boolean }[]>(`/events/${evId}/attendance/sessions`, { token: accessToken }),
        apiRequest<{ id: string; version_number: number; created_at: string }[]>(`/events/${evId}/sheet/versions`, { token: accessToken }).catch((err) => {
          if (isCollegeAdmin || scannerOnlyMode) return [] as { id: string; version_number: number; created_at: string }[];
          throw err;
        }),
        apiRequest<NonNullable<typeof analytics>>(`/events/${evId}/analytics`, { token: accessToken }).catch(() => null),
        apiRequest<typeof scanners>(`/events/${evId}/scanners`, { token: accessToken }).catch(() => []),
      ]);
      setRegs(rRows);
      setSessionId(sRows[0]?.id || '');
      setSessionOpen(Boolean(sRows[0]?.is_open));
      setSheetVersions(vRows);
      setAnalytics(an);
      setScanners(Array.isArray(scRows) ? scRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load registration sheet.');
    }
  };

  const parseSchedule = (): { start: Date; end: Date } | null => {
    const okFmt = (d: string, tm: string) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d.trim()) && /^\d{2}:\d{2}$/.test(tm.trim());
    if (!okFmt(startDate, startTime) || !okFmt(endDate, endTime)) {
      setError('Enter Start and End Date (YYYY-MM-DD) and Time (HH:MM).');
      return null;
    }
    const [sy, sm, sd] = startDate.trim().split('-').map(Number);
    const [sh, smin] = startTime.trim().split(':').map(Number);
    const [ey, em, ed] = endDate.trim().split('-').map(Number);
    const [eh, emin] = endTime.trim().split(':').map(Number);
    if (sm < 1 || sm > 12 || sd < 1 || sd > 31 || sh > 23 || smin > 59) {
      setError('Invalid start date or time.');
      return null;
    }
    if (em < 1 || em > 12 || ed < 1 || ed > 31 || eh > 23 || emin > 59) {
      setError('Invalid end date or time.');
      return null;
    }
    const start = new Date(sy, sm - 1, sd, sh, smin, 0, 0);
    const end = new Date(ey, em - 1, ed, eh, emin, 0, 0);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      setError('Invalid schedule date or time.');
      return null;
    }
    if (end <= start) {
      setError('End date and time must be later than start date and time.');
      return null;
    }
    return { start, end };
  };

  const openDedicatedPage = (path: string) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const w = window.open(path, '_blank', 'noopener,noreferrer');
      if (w) return;
    }
    router.push(path as never);
  };

  const createEvent = async () => {
    if (!accessToken || !clubId || !title.trim() || busy) return;
    const sched = parseSchedule();
    if (!sched) return;
    const parsedCap = parseInt(capacity.trim(), 10);
    if (!Number.isFinite(parsedCap) || parsedCap < 1) {
      setError('Enter Seats / Maximum Participants (minimum 1).');
      return;
    }
    const parsedFee = priceRupees.trim() === '' ? 0 : parseFloat(priceRupees.trim());
    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      setError('Registration fee must be 0 (free) or a positive amount in ₹.');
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
          venue: venue.trim() || 'TBD',
          delivery_mode: deliveryMode,
          eligibility_text: eligibilityText.trim(),
          conflict_override_reason: conflictOverrideReason.trim() || null,
          start_at: sched.start.toISOString(),
          end_at: sched.end.toISOString(),
          capacity: parsedCap,
          price_paise: Math.round(parsedFee * 100),
          od_eligible: odEligible,
          waitlist_enabled: true,
          tags: tagsText.split(',').map((s) => s.trim()).filter(Boolean),
          external_reg_url: externalRegUrl.trim() || null,
        }),
      });
      setTitle('');
      setCapacity('');
      setPriceRupees('');
      setStartDate('');
      setStartTime('');
      setEndDate('');
      setEndTime('');
      setConflictOverrideReason('');
      setTagsText('');
      setExternalRegUrl('');
      setConflicts([]);
      setFeedback(`Published "${created.title}"!`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Event creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const startSessionAndScan = async (evId: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      let activeSession = sessionId;
      if (!activeSession) {
        const s = await apiRequest<{ id: string }>(`/events/${evId}/attendance/sessions`, {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify({ name: 'Main Check-in' }),
        });
        activeSession = s.id;
        setSessionId(s.id);
      }
      if (qrInput.trim()) {
        const rec = await apiRequest<{ user_name: string }>(`/events/${evId}/attendance/scan`, {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify({ session_id: activeSession, qr_payload: qrInput.trim() }),
        });
        setQrInput('');
        setFeedback(`Checked in ${rec.user_name}!`);
        await loadSheet(evId);
      } else {
        setFeedback('Check-in session ready. Paste or scan a student QR pass payload.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const downloadCsv = async (path: string, filename: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`${API_BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
        setFeedback(`Downloaded ${filename}.`);
      } else {
        const mimeType = filename.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv';
        const baseUri = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (!baseUri) throw new Error('Device cache directory unavailable.');
        const destUri = `${baseUri}${filename}`;
        const dl = await FileSystem.downloadAsync(`${API_BASE_URL}${path}`, destUri, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(dl.uri, { mimeType, dialogTitle: filename });
          setFeedback(`Ready to share/save ${filename}.`);
        } else {
          setFeedback(`Saved ${filename} to app cache.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const manualCheckIn = async (evId: string, registrationId: string, name: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      let activeSession = sessionId;
      if (!activeSession) {
        const s = await apiRequest<{ id: string }>(`/events/${evId}/attendance/sessions`, {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify({ name: 'Main Check-in' }),
        });
        activeSession = s.id;
        setSessionId(s.id);
      }
      await apiRequest(`/events/${evId}/attendance/manual`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ session_id: activeSession, registration_id: registrationId }),
      });
      setFeedback(`Manually checked in ${name}.`);
      await loadSheet(evId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual check-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const openQrScanner = async () => {
    if (!selectedEventId) return;
    setScanResult(null);
    if (!cameraPermission?.granted) {
      const req = await requestCameraPermission();
      if (!req.granted) {
        setError('Camera permission is required to scan student QR passes.');
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = async (payload: string) => {
    if (!accessToken || !selectedEventId || scanBusy) return;
    setScanBusy(true);
    try {
      let activeSession = sessionId;
      if (!activeSession || !sessionOpen) {
        const s = await apiRequest<{ id: string }>(`/events/${selectedEventId}/attendance/sessions`, {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify({ name: 'Gate Check-in' }),
        });
        activeSession = s.id;
        setSessionId(s.id);
        setSessionOpen(true);
      }
      const rec = await apiRequest<{
        user_name: string;
        user_email?: string;
        student_reg_number?: string | null;
        student_stream?: string | null;
        student_batch?: string | null;
        has_id_image?: boolean;
        id_image_path?: string | null;
      }>(`/events/${selectedEventId}/attendance/scan`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ session_id: activeSession, qr_payload: payload.trim() }),
      });
      const metaParts = [
        rec.student_reg_number,
        rec.student_stream,
        rec.student_batch,
        rec.user_email,
      ].filter(Boolean);
      const studentMeta = metaParts.join(' · ');
      setScanResult({
        ok: true,
        text: `ACCEPTED — ${rec.user_name}`,
        studentMeta,
        idImageUri: null,
        idImageLoading: Boolean(rec.has_id_image && rec.id_image_path),
      });
      if (rec.has_id_image && rec.id_image_path) {
        try {
          const dataUrl = await fetchAuthorizedImageDataUrl(rec.id_image_path, accessToken);
          setScanResult((prev) =>
            prev?.ok ? { ...prev, idImageUri: dataUrl, idImageLoading: false } : prev
          );
        } catch {
          setScanResult((prev) =>
            prev?.ok ? { ...prev, idImageUri: null, idImageLoading: false } : prev
          );
        }
      }
      await loadSheet(selectedEventId);
    } catch (err) {
      setScanResult({ ok: false, text: `REJECTED — ${err instanceof Error ? err.message : 'Invalid QR pass'}` });
    } finally {
      setTimeout(() => setScanBusy(false), 1200);
    }
  };

  const closeAttendanceSession = async () => {
    if (!accessToken || !selectedEventId || !sessionId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${selectedEventId}/attendance/sessions/${sessionId}/close`, {
        method: 'PATCH',
        token: accessToken,
      });
      setSessionOpen(false);
      setFeedback('Attendance session closed.');
      await loadSheet(selectedEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not close attendance session.');
    } finally {
      setBusy(false);
    }
  };

  const togglePublishEvent = async (ev: EventItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${ev.id}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({ is_published: !ev.is_published }),
      });
      setFeedback(`${ev.title} marked ${!ev.is_published ? 'published' : 'draft'}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update publish status.');
    } finally {
      setBusy(false);
    }
  };

  const toggleCancelEvent = async (ev: EventItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${ev.id}`, {
        method: 'PATCH',
        token: accessToken,
        body: JSON.stringify({ is_cancelled: !ev.is_cancelled }),
      });
      setFeedback(`${ev.title} marked ${!ev.is_cancelled ? 'cancelled' : 'active'}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update event status.');
    } finally {
      setBusy(false);
    }
  };

  const filteredRegs = regs.filter((r) => {
    const q = attendeeSearch.trim().toLowerCase();
    if (!q) return true;
    return (r.user_name || '').toLowerCase().includes(q) || (r.user_email || '').toLowerCase().includes(q);
  });

  if (loading) {
    return (
      <DestinationScreen theme="events" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="events"
      kicker="Riverside Box Office"
      title={isCollegeAdmin ? 'Manage Events' : 'Manage Events & Attendance'}
      subtitle={
        isCollegeAdmin
          ? 'Create and publish events, review attendance and registration totals, snapshot sheets, and export OD logs.'
          : 'Publish attractions to the London Eye, check in QR passes, snapshot sheets, and export OD logs.'
      }
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}

      {!scannerOnlyMode ? (
      <DestPanel theme="events">
        <Text style={[styles.title, { color: t.accent }]}>Create Event</Text>
        <Text style={{ color: t.textMuted, fontSize: 12 }}>
          Club: {clubs.find((c) => c.id === clubId)?.name || 'Create a club first'}
        </Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder="Event title"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <TextInput
          value={venue}
          onChangeText={setVenue}
          placeholder="Venue (or 'Online')"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <View style={styles.row}>
          {(['offline', 'online', 'hybrid'] as const).map((m) => (
            <DestButton
              key={m}
              theme="events"
              title={m.charAt(0).toUpperCase() + m.slice(1)}
              variant={deliveryMode === m ? 'primary' : 'secondary'}
              onPress={() => setDeliveryMode(m)}
            />
          ))}
        </View>
        <TextInput
          value={eligibilityText}
          onChangeText={setEligibilityText}
          placeholder="Eligibility (optional, e.g., Open to all CSE & AI students)"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        {conflicts.length > 0 ? (
          <TextInput
            value={conflictOverrideReason}
            onChangeText={setConflictOverrideReason}
            placeholder="Conflict override reason (recorded in audit log)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
        ) : null}
        <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
          Schedule ({user?.college?.timezone || 'Asia/Kolkata'}) — supports multi-day events
        </Text>
        <View style={styles.row}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Start Date (YYYY-MM-DD)</Text>
            <TextInput
              value={startDate}
              onChangeText={setStartDate}
              placeholder="2027-01-15"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Start Time (24h HH:MM)</Text>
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
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>End Date (YYYY-MM-DD)</Text>
            <TextInput
              value={endDate}
              onChangeText={setEndDate}
              placeholder="2027-01-15"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>End Time (24h HH:MM)</Text>
            <TextInput
              value={endTime}
              onChangeText={setEndTime}
              placeholder="12:30"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
          </View>
        </View>
        <View style={styles.row}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Seats / Maximum Participants</Text>
            <TextInput
              value={capacity}
              onChangeText={setCapacity}
              placeholder="e.g., 50"
              keyboardType="number-pad"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <Text style={{ color: t.textMuted, fontSize: 10.5 }}>Required before waitlist opens</Text>
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Registration Fee (₹ INR)</Text>
            <TextInput
              value={priceRupees}
              onChangeText={setPriceRupees}
              placeholder="0 = Free event"
              keyboardType="decimal-pad"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <Text style={{ color: t.textMuted, fontSize: 10.5 }}>Enter 0 for free, or fee in ₹</Text>
          </View>
        </View>
        <TextInput
          value={tagsText}
          onChangeText={setTagsText}
          placeholder="Tags (comma-separated, e.g., ai, workshop)"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <TextInput
          value={externalRegUrl}
          onChangeText={setExternalRegUrl}
          placeholder="External registration URL (optional)"
          autoCapitalize="none"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <DestButton
          theme="events"
          title={`OD Eligible: ${odEligible ? 'YES' : 'NO'}`}
          variant="secondary"
          onPress={() => setOdEligible((v) => !v)}
        />
        <DestButton
          theme="events"
          title="Check Schedule & Venue Conflicts"
          variant="secondary"
          onPress={async () => {
            if (!accessToken || !clubId) return;
            const sched = parseSchedule();
            if (!sched) return;
            setError(null);
            try {
              const res = await apiRequest<{ has_conflicts: boolean; conflicts: typeof conflicts }>(
                `/events/check-conflicts?club_id=${encodeURIComponent(clubId)}&venue=${encodeURIComponent(venue.trim() || 'TBD')}&start_at=${encodeURIComponent(sched.start.toISOString())}&end_at=${encodeURIComponent(sched.end.toISOString())}`,
                { token: accessToken }
              );
              setConflicts(res.conflicts || []);
              setFeedback(res.has_conflicts ? `Warning: ${res.conflicts.length} overlapping event(s) found — provide an override reason to proceed.` : 'No venue or schedule conflicts detected.');
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Conflict check failed.');
            }
          }}
        />
        {conflicts.length > 0 ? (
          <DestBanner
            theme="events"
            tone="warning"
            text={`Conflicts: ${conflicts.map((c) => `${c.title} @ ${c.venue} (${c.reasons.join(', ')})`).join(' · ')}`}
          />
        ) : null}
        <DestButton theme="events" title="Publish Event" loading={busy} onPress={() => void createEvent()} />
      </DestPanel>
      ) : null}

      <DestPanel theme="events">
        <Text style={[styles.title, { color: t.accent }]}>College Events ({events.length})</Text>
        {events.map((ev) => (
          <View key={ev.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
            <View style={styles.rowBetween}>
              <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>{ev.title}</Text>
              {ev.is_cancelled ? <DestBadge theme="events" label="Cancelled" tone="danger" /> : null}
            </View>
            <Text style={{ color: t.accent, fontSize: 12.5, fontWeight: '700' }}>
              {formatPrice(ev.price_paise, ev.currency)} · {ev.seats_taken}/{ev.capacity} seats held
              {ev.waitlist_count > 0 ? ` · ${ev.waitlist_count} waitlisted` : ''}
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12 }}>
              {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
            </Text>
            <View style={styles.rowWrap}>
              {!scannerOnlyMode ? (
                <>
                  <DestButton
                    theme="events"
                    title="View Details"
                    variant="secondary"
                    onPress={() => router.push(`/(manage)/event-detail/${ev.id}` as never)}
                  />
                  <DestButton
                    theme="events"
                    title="Open Sheet"
                    variant="secondary"
                    onPress={() => openDedicatedPage(`/(manage)/event-sheet/${ev.id}`)}
                  />
                </>
              ) : null}
              <DestButton
                theme="events"
                title={scannerOnlyMode ? 'Open QR Scanner' : 'Open Attendance'}
                variant="secondary"
                onPress={() => openDedicatedPage(`/(manage)/event-attendance/${ev.id}`)}
              />
              {!scannerOnlyMode ? (
                <>
                  <DestButton
                    theme="events"
                    title={ev.is_published ? 'Move to Draft' : 'Publish'}
                    variant="secondary"
                    loading={busy}
                    onPress={() => void togglePublishEvent(ev)}
                  />
                  <DestButton
                    theme="events"
                    title="Upload Poster"
                    variant="secondary"
                    loading={busy}
                    onPress={async () => {
                      if (!accessToken) return;
                      setBusy(true);
                      setError(null);
                      try {
                        const up = await pickAndUploadImage(`/events/${ev.id}/poster`, accessToken, [16, 9]);
                        if (up) {
                          setFeedback(`Uploaded poster for "${ev.title}".`);
                          await load();
                        }
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Poster upload failed.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                  <DestButton
                    theme="events"
                    title={ev.is_cancelled ? 'Re-open' : 'Cancel Event'}
                    variant={ev.is_cancelled ? 'secondary' : 'danger'}
                    loading={busy}
                    onPress={() => void toggleCancelEvent(ev)}
                  />
                </>
              ) : null}
            </View>
          </View>
        ))}
      </DestPanel>

      {selectedEventId ? (
        <DestPanel theme="events">
          {analytics ? (
            <View style={[styles.box, { borderColor: t.accent, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.accent, fontWeight: '800', fontSize: 13.5 }}>
                Event Registration Overview {analytics.is_paid ? '(Paid Event)' : '(Free Event)'}
              </Text>
              <Text style={{ color: t.text, fontSize: 12.5 }}>
                Confirmed: {analytics.confirmed_registrations}
                {typeof analytics.capacity === 'number' ? `/${analytics.capacity}` : ''}
                {typeof analytics.attended_count === 'number' ? ` · Attended: ${analytics.attended_count}/${analytics.confirmed_registrations}` : ''}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Pending pay: {analytics.pending_payment_registrations ?? 0} · WL offered: {analytics.waitlist_offered_registrations ?? 0} · Waitlist: {analytics.waitlisted_registrations} · Refunded: {analytics.refunded_registrations} · Cancelled: {analytics.cancelled_registrations} · All records: {analytics.total_registration_records ?? analytics.total_applications}
              </Text>
            </View>
          ) : null}
          {isCollegeAdmin || !scannableEventIds.has(selectedEventId) ? (
            <>
              <Text style={[styles.title, { color: t.accent }]}>Attendance & Registration Sheet ({regs.length})</Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {isCollegeAdmin
                  ? 'Read-only attendance view'
                  : 'QR scanning is disabled by default. Assign an eligible Vertical Member below to check in attendees for this event.'}
              </Text>
            </>
          ) : (
            <>
              <Text style={[styles.title, { color: t.accent }]}>QR Check-In & Sheet ({regs.length})</Text>
              <TextInput
                value={qrInput}
                onChangeText={setQrInput}
                placeholder="Paste signed QR payload (cl1....)"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <View style={styles.rowWrap}>
                <DestButton
                  theme="events"
                  title={sessionId ? 'Verify & Check In QR' : 'Open Check-In Session'}
                  loading={busy}
                  onPress={() => void startSessionAndScan(selectedEventId)}
                />
                {Platform.OS !== 'web' ? (
                  <DestButton
                    theme="events"
                    title="Scan QR with Camera"
                    variant="secondary"
                    onPress={() => void openQrScanner()}
                  />
                ) : null}
                {sessionId && sessionOpen ? (
                  <DestButton
                    theme="events"
                    title="Close Session"
                    variant="danger"
                    loading={busy}
                    onPress={() => void closeAttendanceSession()}
                  />
                ) : null}
              </View>
            </>
          )}
          {!isCollegeAdmin && !scannerOnlyMode ? (
            <View style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.accent, fontWeight: '800', fontSize: 13.5 }}>
                Assigned QR Scanners ({scanners.length})
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                Assign event staff to scan QR tickets for this event.
              </Text>
              {scanners.map((sc) => (
                <View key={sc.id} style={[styles.rowBetween, { paddingTop: 4 }]}>
                  <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                    {sc.user_name} ({sc.user_role}) · {sc.user_email}
                  </Text>
                  <DestButton
                    theme="events"
                    title="Revoke"
                    variant="danger"
                    onPress={async () => {
                      if (!accessToken) return;
                      try {
                        await apiRequest(`/events/${selectedEventId}/scanners/${sc.id}`, {
                          method: 'DELETE',
                          token: accessToken,
                        });
                        setFeedback(`Revoked QR duty for ${sc.user_name}.`);
                        await loadSheet(selectedEventId);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Could not revoke scanner.');
                      }
                    }}
                  />
                </View>
              ))}
              <View style={styles.row}>
                <TextInput
                  value={scannerQuery}
                  onChangeText={setScannerQuery}
                  placeholder="Search member by name or email..."
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { flex: 1, backgroundColor: t.surface, borderColor: t.border, color: t.text }]}
                />
                <DestButton
                  theme="events"
                  title="Find"
                  variant="secondary"
                  onPress={async () => {
                    if (!accessToken || !scannerQuery.trim()) return;
                    try {
                      const rows = await apiRequest<{ id: string; name: string; email: string; role: string }[]>(
                        `/directory?q=${encodeURIComponent(scannerQuery.trim())}`,
                        { token: accessToken }
                      );
                      setScannerCandidates(rows.filter((r) => r.role !== 'college_admin'));
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Search failed.');
                    }
                  }}
                />
              </View>
              {scannerCandidates.map((cand) => (
                <View key={cand.id} style={[styles.rowBetween, { paddingTop: 4 }]}>
                  <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                    {cand.name} ({cand.role}) · {cand.email}
                  </Text>
                  <DestButton
                    theme="events"
                    title="Assign Duty"
                    variant="secondary"
                    onPress={async () => {
                      if (!accessToken) return;
                      try {
                        await apiRequest(`/events/${selectedEventId}/scanners`, {
                          method: 'POST',
                          token: accessToken,
                          body: JSON.stringify({ user_id: cand.id }),
                        });
                        setFeedback(`Assigned QR duty to ${cand.name}.`);
                        setScannerCandidates([]);
                        setScannerQuery('');
                        await loadSheet(selectedEventId);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Could not assign scanner.');
                      }
                    }}
                  />
                </View>
              ))}
            </View>
          ) : null}
          <DestButton
            theme="events"
            title="Save Sheet Snapshot"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken) return;
              const v = await apiRequest<{ version_number: number }>(`/events/${selectedEventId}/sheet/snapshot`, {
                method: 'POST',
                token: accessToken,
              });
              setFeedback(`Saved sheet snapshot v${v.version_number}.`);
              await loadSheet(selectedEventId);
            }}
          />
          {sheetVersions.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
                Sheet Versions (restore preserves payment status)
              </Text>
              {sheetVersions.slice(0, 5).map((v) => (
                <DestButton
                  key={v.id}
                  theme="events"
                  title={`Restore v${v.version_number}`}
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    try {
                      await apiRequest(`/events/${selectedEventId}/sheet/versions/${v.id}/restore`, {
                        method: 'POST',
                        token: accessToken,
                      });
                      setFeedback(`Restored sheet v${v.version_number} without altering payments.`);
                      await loadSheet(selectedEventId);
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Restore failed.');
                    }
                  }}
                />
              ))}
            </View>
          ) : null}
          <View style={styles.rowWrap}>
            <DestButton
              theme="events"
              title="Download Reg CSV"
              variant="secondary"
              loading={busy}
              onPress={() =>
                void downloadCsv(`/events/${selectedEventId}/registrations/export`, `event-${selectedEventId}-registrations.csv`)
              }
            />
            <DestButton
              theme="events"
              title="Download Reg XLSX"
              variant="secondary"
              loading={busy}
              onPress={() =>
                void downloadCsv(`/events/${selectedEventId}/registrations/export.xlsx`, `event-${selectedEventId}-registrations.xlsx`)
              }
            />
            <DestButton
              theme="events"
              title="Download OD CSV"
              variant="secondary"
              loading={busy}
              onPress={() =>
                void downloadCsv(`/events/${selectedEventId}/od/export`, `event-${selectedEventId}-od.csv`)
              }
            />
          </View>
          <TextInput
            value={attendeeSearch}
            onChangeText={setAttendeeSearch}
            placeholder="Search attendee name or email"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          {filteredRegs.map((r) => (
            <View key={r.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '700' }}>
                {r.user_name || r.user_email} · {r.status}
                {r.od_marked ? ' · OD ✓' : ''}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {r.user_email} · {formatPrice(r.amount_paise)}
              </Text>
              <View style={styles.rowWrap}>
                {!isCollegeAdmin && r.status === 'confirmed' ? (
                  <DestButton
                    theme="events"
                    title="Manual Check-In"
                    variant="secondary"
                    loading={busy}
                    onPress={() => void manualCheckIn(selectedEventId, r.id, r.user_name || r.user_email || 'attendee')}
                  />
                ) : null}
                <DestButton
                  theme="events"
                  title={r.od_marked ? 'Unmark OD' : 'Mark OD'}
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusy(true);
                    try {
                      await apiRequest(`/events/${selectedEventId}/registrations/${r.id}`, {
                        method: 'PATCH',
                        token: accessToken,
                        body: JSON.stringify({ od_marked: !r.od_marked }),
                      });
                      await loadSheet(selectedEventId);
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not update OD.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </View>
            </View>
          ))}
        </DestPanel>
      ) : null}

      {!isCollegeAdmin ? (
      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => {
          setScanResult(null);
          setScannerOpen(false);
        }}
      >
        <View style={styles.scannerRoot}>
          <CameraView
            style={styles.camera}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              if (data) void handleBarcodeScanned(data);
            }}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerHeading}>Scan Student QR Ticket</Text>
            {scanResult ? (
              <View style={{ gap: 8 }}>
                <DestBanner
                  theme="events"
                  tone={scanResult.ok ? 'success' : 'error'}
                  text={scanResult.text}
                />
                {scanResult.ok && scanResult.studentMeta ? (
                  <Text style={{ color: '#E5E7EB', fontSize: 12.5 }}>{scanResult.studentMeta}</Text>
                ) : null}
                {scanResult.ok && scanResult.idImageLoading ? (
                  <View style={styles.scannedIdLoading}>
                    <ActivityIndicator color="#F5CF7E" />
                    <Text style={{ color: '#CBD5E1', fontSize: 12 }}>Loading verified college ID…</Text>
                  </View>
                ) : null}
                {scanResult.ok && scanResult.idImageUri ? (
                  <View style={styles.scannedIdWrap}>
                    <Image
                      source={{ uri: scanResult.idImageUri }}
                      style={styles.scannedIdImage}
                      resizeMode="contain"
                    />
                  </View>
                ) : null}
              </View>
            ) : (
              <Text style={{ color: '#E5E7EB', fontSize: 13 }}>Point camera at the QR pass in student Wallet.</Text>
            )}
            <DestButton
              theme="events"
              title="Done Scanning"
              onPress={() => {
                setScanResult(null);
                setScannerOpen(false);
              }}
            />
          </View>
        </View>
      </Modal>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 16.5, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5 },
  row: { flexDirection: 'row', gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  box: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
  scannerRoot: { flex: 1, backgroundColor: '#000' },
  camera: { flex: 1 },
  scannerOverlay: { padding: 20, gap: 12, backgroundColor: '#0B1220' },
  scannerHeading: { color: '#F9FAFB', fontSize: 18, fontWeight: '800' },
  scannedIdLoading: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  scannedIdWrap: {
    width: '100%',
    height: 150,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    overflow: 'hidden',
    backgroundColor: '#020617',
  },
  scannedIdImage: { width: '100%', height: '100%' },
});
