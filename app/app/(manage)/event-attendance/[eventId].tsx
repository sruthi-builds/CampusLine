import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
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
import type { EventItem } from '@/types/events';

interface EventAnalytics {
  capacity: number;
  confirmed_registrations: number;
  attended_count?: number;
}

interface SessionRow {
  id: string;
  name: string;
  is_open: boolean;
  created_at: string;
}

interface ScannerRow {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
}

export default function EventAttendanceScreen() {
  const { eventId } = useLocalSearchParams<{ eventId?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('events');
  const isCollegeAdmin = user?.role === 'college_admin';

  const [ev, setEv] = useState<EventItem | null>(null);
  const [analytics, setAnalytics] = useState<EventAnalytics | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [scanners, setScanners] = useState<ScannerRow[]>([]);
  const [scannerQuery, setScannerQuery] = useState('');
  const [candidates, setCandidates] = useState<{ id: string; name: string; email: string; role: string }[]>([]);
  const [qrInput, setQrInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<{
    ok: boolean;
    text: string;
    studentMeta?: string;
    idImageUri?: string | null;
    idImageLoading?: boolean;
  } | null>(null);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const activeSession = sessions.find((s) => s.is_open) || sessions[0] || null;

  const load = useCallback(async () => {
    const id = typeof eventId === 'string' ? eventId.trim() : '';
    if (!id || !accessToken) {
      setEv(null);
      setLoading(false);
      setError('Invalid event ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setEv(null);
    setAnalytics(null);
    setSessions([]);
    setScanners([]);
    try {
      const [item, an, sRows, scRows] = await Promise.all([
        apiRequest<EventItem>(`/events/${encodeURIComponent(id)}`, { token: accessToken }),
        apiRequest<EventAnalytics>(`/events/${encodeURIComponent(id)}/analytics`, { token: accessToken }).catch(() => null),
        apiRequest<SessionRow[]>(`/events/${encodeURIComponent(id)}/attendance/sessions`, { token: accessToken }).catch(() => []),
        apiRequest<ScannerRow[]>(`/events/${encodeURIComponent(id)}/scanners`, { token: accessToken }).catch(() => []),
      ]);
      setEv(item);
      setAnalytics(an);
      setSessions(Array.isArray(sRows) ? sRows : []);
      setScanners(Array.isArray(scRows) ? scRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load attendance.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events', 'responsibilities'], load);

  const ensureSession = async (): Promise<string | null> => {
    if (!ev || !accessToken) return null;
    if (activeSession?.is_open) return activeSession.id;
    const created = await apiRequest<SessionRow>(`/events/${ev.id}/attendance/sessions`, {
      method: 'POST',
      token: accessToken,
      body: JSON.stringify({ name: 'Main Check-In' }),
    });
    await load();
    return created.id;
  };

  const verifyPayload = async (payload: string) => {
    if (!ev || !accessToken || !payload.trim()) return;
    const sid = await ensureSession();
    if (!sid) return;
    const rec = await apiRequest<{
      user_name: string;
      user_email?: string;
      student_reg_number?: string | null;
      student_stream?: string | null;
      student_batch?: string | null;
      has_id_image?: boolean;
      id_image_path?: string | null;
    }>(`/events/${ev.id}/attendance/scan`, {
      method: 'POST',
      token: accessToken,
      body: JSON.stringify({ session_id: sid, qr_payload: payload.trim() }),
    });
    const meta = [rec.student_reg_number, rec.student_stream, rec.student_batch, rec.user_email].filter(Boolean).join(' · ');
    setScanResult({
      ok: true,
      text: `ACCEPTED — ${rec.user_name}`,
      studentMeta: meta,
      idImageLoading: Boolean(rec.has_id_image && rec.id_image_path),
    });
    if (rec.has_id_image && rec.id_image_path) {
      try {
        const uri = await fetchAuthorizedImageDataUrl(rec.id_image_path, accessToken);
        setScanResult((prev) => (prev?.ok ? { ...prev, idImageUri: uri, idImageLoading: false } : prev));
      } catch {
        setScanResult((prev) => (prev?.ok ? { ...prev, idImageLoading: false } : prev));
      }
    }
    await load();
  };

  const openScanner = async () => {
    setScanResult(null);
    if (!cameraPermission?.granted) {
      const req = await requestCameraPermission();
      if (!req.granted) {
        setError('Camera permission is required to scan QR tickets.');
        return;
      }
    }
    setScannerOpen(true);
  };

  return (
    <DestinationScreen
      theme="events"
      kicker="Event Attendance"
      title={ev ? ev.title : 'Attendance'}
      subtitle={ev ? `${ev.club_name} · ${formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}` : undefined}
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestButton
        theme="events"
        title="← Back"
        variant="secondary"
        onPress={() => (router.canGoBack() ? router.back() : router.replace(ev ? `/(manage)/event-detail/${ev.id}` as never : '/home'))}
      />
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}
      {loading ? <ActivityIndicator color={t.accent} style={{ marginVertical: 20 }} /> : null}

      {analytics ? (
        <DestPanel theme="events">
          <Text style={[styles.sectionTitle, { color: t.accent }]}>Attendance Summary</Text>
          <Text style={{ color: t.text, fontSize: 15, fontWeight: '800' }}>
            Attended: {analytics.attended_count ?? 0} / {analytics.confirmed_registrations} confirmed
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12 }}>
            Event capacity: {analytics.capacity} seats
          </Text>
        </DestPanel>
      ) : null}

      <DestPanel theme="events">
        <Text style={[styles.sectionTitle, { color: t.accent }]}>Check-In Sessions ({sessions.length})</Text>
        {sessions.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No check-in sessions created yet.</Text>
        ) : (
          sessions.map((s) => (
            <View key={s.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>{s.name}</Text>
                <DestBadge theme="events" label={s.is_open ? 'OPEN' : 'CLOSED'} tone={s.is_open ? 'success' : 'secondary'} />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {formatTimestampInCollegeTz(s.created_at, user?.college?.timezone)}
              </Text>
            </View>
          ))
        )}
      </DestPanel>

      {!isCollegeAdmin && ev ? (
        <DestPanel theme="events">
          <Text style={[styles.sectionTitle, { color: t.accent }]}>QR Check-In</Text>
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
              title={activeSession?.is_open ? 'Verify & Check In' : 'Open Check-In Session'}
              loading={busy}
              onPress={async () => {
                setBusy(true);
                setError(null);
                try {
                  if (qrInput.trim()) {
                    await verifyPayload(qrInput);
                    setQrInput('');
                  } else {
                    await ensureSession();
                    setFeedback('Check-in session opened.');
                  }
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Check-in failed.');
                } finally {
                  setBusy(false);
                }
              }}
            />
            {Platform.OS !== 'web' ? (
              <DestButton theme="events" title="Scan QR with Camera" variant="secondary" onPress={() => void openScanner()} />
            ) : null}
            {activeSession?.is_open ? (
              <DestButton
                theme="events"
                title="Close Session"
                variant="danger"
                loading={busy}
                onPress={async () => {
                  if (!accessToken) return;
                  setBusy(true);
                  try {
                    await apiRequest(`/events/${ev.id}/attendance/sessions/${activeSession.id}/close`, { method: 'PATCH', token: accessToken });
                    setFeedback('Attendance session closed.');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not close session.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
            ) : null}
          </View>
          {scanResult ? (
            <DestBanner theme="events" tone={scanResult.ok ? 'success' : 'error'} text={scanResult.text} />
          ) : null}
        </DestPanel>
      ) : null}

      <DestPanel theme="events">
        <Text style={[styles.sectionTitle, { color: t.accent }]}>Assigned Scanners ({scanners.length})</Text>
        {scanners.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No additional event scanners assigned.</Text>
        ) : (
          scanners.map((sc) => (
            <View key={sc.id} style={[styles.rowBetween, styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                {sc.user_name} ({sc.user_role}) · {sc.user_email}
              </Text>
              {!isCollegeAdmin && ev ? (
                <DestButton
                  theme="events"
                  title="Revoke"
                  variant="danger"
                  onPress={async () => {
                    if (!accessToken) return;
                    try {
                      await apiRequest(`/events/${ev.id}/scanners/${sc.id}`, { method: 'DELETE', token: accessToken });
                      setFeedback(`Revoked duty for ${sc.user_name}.`);
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not revoke scanner.');
                    }
                  }}
                />
              ) : null}
            </View>
          ))
        )}
        {!isCollegeAdmin && ev ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={scannerQuery}
                onChangeText={setScannerQuery}
                placeholder="Search member by name or email..."
                placeholderTextColor={t.textMuted}
                style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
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
                    setCandidates(rows.filter((r) => r.role !== 'college_admin'));
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Search failed.');
                  }
                }}
              />
            </View>
            {candidates.map((cand) => (
              <View key={cand.id} style={[styles.rowBetween, styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                  {cand.name} ({cand.role}) · {cand.email}
                </Text>
                <DestButton
                  theme="events"
                  title="Assign"
                  variant="secondary"
                  onPress={async () => {
                    if (!accessToken) return;
                    try {
                      await apiRequest(`/events/${ev.id}/scanners`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ user_id: cand.id }),
                      });
                      setCandidates([]);
                      setScannerQuery('');
                      setFeedback(`Assigned QR duty to ${cand.name}.`);
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not assign scanner.');
                    }
                  }}
                />
              </View>
            ))}
          </>
        ) : null}
      </DestPanel>

      {!isCollegeAdmin ? (
        <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}>
          <View style={{ flex: 1, backgroundColor: '#000' }}>
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={({ data }) => {
                if (!data || scanBusy) return;
                setScanBusy(true);
                void verifyPayload(data)
                  .catch((err) => setScanResult({ ok: false, text: `REJECTED — ${err instanceof Error ? err.message : 'Invalid QR'}` }))
                  .finally(() => setTimeout(() => setScanBusy(false), 1200));
              }}
            />
            <View style={{ padding: 20, gap: 12, backgroundColor: '#0B1220' }}>
              <Text style={{ color: '#F9FAFB', fontSize: 18, fontWeight: '800' }}>Scan Student QR Ticket</Text>
              {scanResult ? (
                <View style={{ gap: 6 }}>
                  <DestBanner theme="events" tone={scanResult.ok ? 'success' : 'error'} text={scanResult.text} />
                  {scanResult.studentMeta ? <Text style={{ color: '#E5E7EB', fontSize: 12.5 }}>{scanResult.studentMeta}</Text> : null}
                  {scanResult.idImageUri ? (
                    <Image source={{ uri: scanResult.idImageUri }} style={{ width: '100%', height: 150, borderRadius: 10 }} resizeMode="contain" />
                  ) : null}
                </View>
              ) : null}
              <DestButton theme="events" title="Done Scanning" onPress={() => setScannerOpen(false)} />
            </View>
          </View>
        </Modal>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 15.5, fontWeight: '800' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  box: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
