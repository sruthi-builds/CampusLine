import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { API_BASE_URL, apiRequest } from '@/api/client';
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
import type { ClubSummary, PageOut } from '@/types/clubs';
import { formatPrice, type EventItem, type EventRegistration } from '@/types/events';

export default function ManageEventsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('events');

  const [clubs, setClubs] = useState<ClubSummary[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [regs, setRegs] = useState<EventRegistration[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [sessionOpen, setSessionOpen] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanResult, setScanResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [sheetVersions, setSheetVersions] = useState<{ id: string; version_number: number; created_at: string }[]>([]);
  const [conflicts, setConflicts] = useState<{ event_id: string; title: string; venue: string; reasons: string[] }[]>([]);
  const [analytics, setAnalytics] = useState<{
    total_applications: number;
    pending_applications: number;
    confirmed_registrations: number;
    cancelled_registrations: number;
    waitlisted_registrations: number;
    successful_payments: number;
    amount_collected_paise: number;
    refunded_count: number;
    refunded_amount_paise: number;
    currency: string;
  } | null>(null);

  // Create form
  const [clubId, setClubId] = useState('');
  const [title, setTitle] = useState('');
  const [venue, setVenue] = useState('Main Auditorium');
  const [capacity, setCapacity] = useState('50');
  const [priceRupees, setPriceRupees] = useState('0');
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
      const [cResp, eResp] = await Promise.all([
        apiRequest<PageOut<ClubSummary>>('/clubs?member_only=true&limit=100', { token: accessToken }),
        apiRequest<EventItem[]>('/events?include_drafts=true', { token: accessToken }),
      ]);
      setClubs(cResp.items);
      if (!clubId && cResp.items[0]) setClubId(cResp.items[0].id);
      setEvents(eResp);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load events.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadSheet = async (evId: string) => {
    if (!accessToken) return;
    setSelectedEventId(evId);
    setError(null);
    try {
      const [rRows, sRows, vRows, an] = await Promise.all([
        apiRequest<EventRegistration[]>(`/events/${evId}/registrations`, { token: accessToken }),
        apiRequest<{ id: string; name: string; is_open: boolean }[]>(`/events/${evId}/attendance/sessions`, { token: accessToken }),
        apiRequest<{ id: string; version_number: number; created_at: string }[]>(`/events/${evId}/sheet/versions`, { token: accessToken }),
        apiRequest<NonNullable<typeof analytics>>(`/events/${evId}/analytics`, { token: accessToken }).catch(() => null),
      ]);
      setRegs(rRows);
      setSessionId(sRows[0]?.id || '');
      setSessionOpen(Boolean(sRows[0]?.is_open));
      setSheetVersions(vRows);
      setAnalytics(an);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load registration sheet.');
    }
  };

  const createEvent = async () => {
    if (!accessToken || !clubId || !title.trim() || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
      const created = await apiRequest<EventItem>('/events', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          club_id: clubId,
          title: title.trim(),
          venue: venue.trim() || 'TBD',
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          capacity: Math.max(1, parseInt(capacity, 10) || 50),
          price_paise: Math.max(0, Math.round((parseFloat(priceRupees) || 0) * 100)),
          od_eligible: odEligible,
          waitlist_enabled: true,
          tags: tagsText.split(',').map((s) => s.trim()).filter(Boolean),
          external_reg_url: externalRegUrl.trim() || null,
        }),
      });
      setTitle('');
      setTagsText('');
      setExternalRegUrl('');
      setConflicts([]);
      setFeedback(`Published "${created.title}" onto the Events Ferris Wheel!`);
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
      const rec = await apiRequest<{ user_name: string }>(`/events/${selectedEventId}/attendance/scan`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ session_id: activeSession, qr_payload: payload.trim() }),
      });
      setScanResult({ ok: true, text: `ACCEPTED — ${rec.user_name}` });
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
      title="Manage Events & Attendance"
      subtitle="Publish attractions to the London Eye, check in QR passes, snapshot sheets, and export OD logs."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}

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
          placeholder="Venue"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <View style={styles.row}>
          <TextInput
            value={capacity}
            onChangeText={setCapacity}
            placeholder="Capacity"
            keyboardType="number-pad"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={priceRupees}
            onChangeText={setPriceRupees}
            placeholder="Price (INR)"
            keyboardType="decimal-pad"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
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
            setError(null);
            try {
              const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
              const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
              const res = await apiRequest<{ has_conflicts: boolean; conflicts: typeof conflicts }>(
                `/events/check-conflicts?club_id=${encodeURIComponent(clubId)}&venue=${encodeURIComponent(venue.trim() || 'TBD')}&start_at=${encodeURIComponent(start.toISOString())}&end_at=${encodeURIComponent(end.toISOString())}`,
                { token: accessToken }
              );
              setConflicts(res.conflicts || []);
              setFeedback(res.has_conflicts ? `Warning: ${res.conflicts.length} overlapping event(s) found — you may still proceed.` : 'No venue or schedule conflicts detected.');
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

      <DestPanel theme="events">
        <Text style={[styles.title, { color: t.accent }]}>College Events ({events.length})</Text>
        {events.map((ev) => (
          <View key={ev.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
            <View style={styles.rowBetween}>
              <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>{ev.title}</Text>
              {ev.is_cancelled ? <DestBadge theme="events" label="Cancelled" tone="danger" /> : null}
            </View>
            <Text style={{ color: t.accent, fontSize: 12.5, fontWeight: '700' }}>
              {formatPrice(ev.price_paise, ev.currency)} · {ev.seats_taken}/{ev.capacity} taken
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12 }}>
              {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
            </Text>
            <View style={styles.rowWrap}>
              <DestButton theme="events" title="Open Sheet & Check-In" variant="secondary" onPress={() => void loadSheet(ev.id)} />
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
            </View>
          </View>
        ))}
      </DestPanel>

      {selectedEventId ? (
        <DestPanel theme="events">
          {analytics ? (
            <View style={[styles.box, { borderColor: t.accent, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.accent, fontWeight: '800', fontSize: 13.5 }}>Event Payment & Registration Analytics</Text>
              <Text style={{ color: t.text, fontSize: 12.5 }}>
                Total: {analytics.total_applications} · Confirmed: {analytics.confirmed_registrations} · Pending: {analytics.pending_applications} · Cancelled: {analytics.cancelled_registrations} · Waitlist: {analytics.waitlisted_registrations}
              </Text>
              <Text style={{ color: t.success, fontSize: 12.5, fontWeight: '700' }}>
                Paid: {analytics.successful_payments} ({formatPrice(analytics.amount_collected_paise, analytics.currency)}) · Refunds: {analytics.refunded_count} ({formatPrice(analytics.refunded_amount_paise, analytics.currency)})
              </Text>
            </View>
          ) : null}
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
                {r.status === 'confirmed' ? (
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

      <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}>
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
              <DestBanner
                theme="events"
                tone={scanResult.ok ? 'success' : 'error'}
                text={scanResult.text}
              />
            ) : (
              <Text style={{ color: '#E5E7EB', fontSize: 13 }}>Point camera at the QR pass in student Wallet.</Text>
            )}
            <DestButton theme="events" title="Done Scanning" onPress={() => setScannerOpen(false)} />
          </View>
        </View>
      </Modal>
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
});
