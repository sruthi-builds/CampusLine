import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubSummary, PageOut } from '@/types/clubs';
import { formatPrice, type EventItem, type EventRegistration } from '@/types/events';

export default function ManageEventsScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [clubs, setClubs] = useState<ClubSummary[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [regs, setRegs] = useState<EventRegistration[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [sheetVersions, setSheetVersions] = useState<{ id: string; version_number: number; created_at: string }[]>([]);

  // Create form
  const [clubId, setClubId] = useState('');
  const [title, setTitle] = useState('');
  const [venue, setVenue] = useState('Main Auditorium');
  const [capacity, setCapacity] = useState('50');
  const [priceRupees, setPriceRupees] = useState('0');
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
        apiRequest<EventItem[]>('/events', { token: accessToken }),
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
      const [rRows, sRows, vRows] = await Promise.all([
        apiRequest<EventRegistration[]>(`/events/${evId}/registrations`, { token: accessToken }),
        apiRequest<{ id: string; name: string; is_open: boolean }[]>(`/events/${evId}/attendance/sessions`, { token: accessToken }),
        apiRequest<{ id: string; version_number: number; created_at: string }[]>(`/events/${evId}/sheet/versions`, { token: accessToken }),
      ]);
      setRegs(rRows);
      setSessionId(sRows[0]?.id || '');
      setSheetVersions(vRows);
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
        }),
      });
      setTitle('');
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
      const csvText = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
        setFeedback(`Downloaded ${filename}.`);
      } else {
        const rowCount = Math.max(0, csvText.trim().split('\n').length - 1);
        setFeedback(`Export ready (${rowCount} rows). Open ${filename} from web browser to save file.`);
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
      <Screen scroll={false}>
        <View style={styles.center}><ActivityIndicator size="large" color={palette.primary} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      <Card>
        <Text style={[styles.title, { color: palette.text }]}>Create Event</Text>
        <Text style={{ color: palette.textMuted, fontSize: 12 }}>
          Club: {clubs.find((c) => c.id === clubId)?.name || 'Create a club first'}
        </Text>
        <TextInput value={title} onChangeText={setTitle} placeholder="Event title" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
        <TextInput value={venue} onChangeText={setVenue} placeholder="Venue" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
        <View style={styles.row}>
          <TextInput value={capacity} onChangeText={setCapacity} placeholder="Capacity" keyboardType="number-pad" placeholderTextColor={palette.textMuted} style={[styles.input, { flex: 1, backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <TextInput value={priceRupees} onChangeText={setPriceRupees} placeholder="Price (INR)" keyboardType="decimal-pad" placeholderTextColor={palette.textMuted} style={[styles.input, { flex: 1, backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
        </View>
        <PrimaryButton title={`OD Eligible: ${odEligible ? 'YES' : 'NO'}`} variant="secondary" onPress={() => setOdEligible((v) => !v)} />
        <PrimaryButton title="Publish Event" loading={busy} onPress={() => void createEvent()} />
      </Card>

      <Card>
        <Text style={[styles.title, { color: palette.text }]}>College Events ({events.length})</Text>
        {events.map((ev) => (
          <View key={ev.id} style={[styles.box, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
            <Text style={{ color: palette.text, fontWeight: '800' }}>
              {ev.title} · {formatPrice(ev.price_paise, ev.currency)}{ev.is_cancelled ? ' · CANCELLED' : ''}
            </Text>
            <Text style={{ color: palette.textMuted, fontSize: 12 }}>
              {ev.seats_taken}/{ev.capacity} taken · {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
            </Text>
            <View style={styles.row}>
              <PrimaryButton title="Open Sheet & Check-In" variant="secondary" onPress={() => void loadSheet(ev.id)} />
              <PrimaryButton
                title={ev.is_cancelled ? 'Re-open' : 'Cancel Event'}
                variant={ev.is_cancelled ? 'secondary' : 'danger'}
                loading={busy}
                onPress={() => void toggleCancelEvent(ev)}
              />
            </View>
          </View>
        ))}
      </Card>

      {selectedEventId ? (
        <Card>
          <Text style={[styles.title, { color: palette.text }]}>QR Check-In & Sheet ({regs.length})</Text>
          <TextInput value={qrInput} onChangeText={setQrInput} placeholder="Paste signed QR payload (cl1....)" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <PrimaryButton title={sessionId ? 'Verify & Check In QR' : 'Open Check-In Session'} loading={busy} onPress={() => void startSessionAndScan(selectedEventId)} />
          <PrimaryButton
            title="Save Sheet Snapshot"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken) return;
              const v = await apiRequest<{ version_number: number }>(`/events/${selectedEventId}/sheet/snapshot`, { method: 'POST', token: accessToken });
              setFeedback(`Saved sheet snapshot v${v.version_number}.`);
              await loadSheet(selectedEventId);
            }}
          />
          {sheetVersions.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ color: palette.textMuted, fontSize: 12, fontWeight: '700' }}>
                Sheet Versions (restore preserves payment status)
              </Text>
              {sheetVersions.slice(0, 5).map((v) => (
                <PrimaryButton
                  key={v.id}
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
          <View style={styles.row}>
            <PrimaryButton
              title="Download Reg CSV"
              variant="secondary"
              loading={busy}
              onPress={() => void downloadCsv(`/events/${selectedEventId}/registrations/export`, `event-${selectedEventId}-registrations.csv`)}
            />
            <PrimaryButton
              title="Download OD CSV"
              variant="secondary"
              loading={busy}
              onPress={() => void downloadCsv(`/events/${selectedEventId}/od/export`, `event-${selectedEventId}-od.csv`)}
            />
          </View>
          <TextInput
            value={attendeeSearch}
            onChangeText={setAttendeeSearch}
            placeholder="Search attendee name or email"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
          />
          {filteredRegs.map((r) => (
            <View key={r.id} style={[styles.box, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>
                {r.user_name || r.user_email} · {r.status}{r.od_marked ? ' · OD ✓' : ''}
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>{r.user_email} · {formatPrice(r.amount_paise)}</Text>
              {r.status === 'confirmed' ? (
                <PrimaryButton
                  title="Manual Check-In"
                  variant="secondary"
                  loading={busy}
                  onPress={() => void manualCheckIn(selectedEventId, r.id, r.user_name || r.user_email || 'attendee')}
                />
              ) : null}
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5 },
  row: { flexDirection: 'row', gap: 8 },
  box: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 6 },
});
