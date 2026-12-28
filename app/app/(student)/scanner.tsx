import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useLocalSearchParams } from 'expo-router';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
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
import type { EventItem } from '@/types/events';

interface AttendanceSessionRow {
  id: string;
  name: string;
  is_open: boolean;
}

interface ScanResp {
  id: string;
  user_name: string;
  user_email: string;
  student_reg_number?: string | null;
  student_stream?: string | null;
  student_batch?: string | null;
  has_id_image?: boolean;
  id_image_path?: string | null;
}

/**
 * Event QR Check-In Scanner — accessible to students and faculty ONLY for events
 * where they hold an active explicit QR scanning duty (or explicit delegated `scan_qr`).
 * All authorisation, duplicate prevention, and OD application are enforced server-side.
 */
export default function AssignedQrScannerScreen() {
  const { user, accessToken } = useAuth();
  const params = useLocalSearchParams<{ eventId?: string }>();
  const t = useDestination('events');

  const [events, setEvents] = useState<EventItem[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [sessionId, setSessionId] = useState('');
  const [sessionOpen, setSessionOpen] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<{
    ok: boolean;
    text: string;
    studentMeta?: string;
    idImageUri?: string | null;
    idImageLoading?: boolean;
    idImageFailed?: boolean;
  } | null>(null);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAssigned = useCallback(async () => {
    if (!accessToken || user?.role === 'college_admin') {
      setEvents([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const rows = await apiRequest<EventItem[]>('/events/my-scannable', { token: accessToken });
      const list = Array.isArray(rows) ? rows : [];
      setEvents(list);
      const preferred =
        params.eventId && list.some((e) => e.id === params.eventId)
          ? params.eventId
          : list.some((e) => e.id === selectedEventId)
          ? selectedEventId
          : list[0]?.id || '';
      setSelectedEventId(preferred);
      if (!preferred) {
        setSessionId('');
        setSessionOpen(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load assigned events.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, params.eventId, selectedEventId, user?.role]);

  const loadSessions = useCallback(
    async (evId: string) => {
      if (!accessToken || !evId) return;
      try {
        const sRows = await apiRequest<AttendanceSessionRow[]>(
          `/events/${evId}/attendance/sessions`,
          { token: accessToken }
        );
        const open = sRows.find((s) => s.is_open) || sRows[0];
        setSessionId(open?.id || '');
        setSessionOpen(Boolean(open?.is_open));
      } catch (err) {
        setSessionId('');
        setSessionOpen(false);
        setError(err instanceof Error ? err.message : 'Scanner duty may have been revoked.');
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void loadAssigned();
  }, [loadAssigned]);

  useEffect(() => {
    if (selectedEventId) void loadSessions(selectedEventId);
  }, [selectedEventId, loadSessions]);

  useSyncRefetch(['events', 'responsibilities'], () => {
    void loadAssigned();
    if (selectedEventId) void loadSessions(selectedEventId);
  });

  const ensureSessionAndOpenCamera = async (evId: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    setScanResult(null);
    try {
      let sid = sessionId;
      let isOpen = sessionOpen;
      if (selectedEventId !== evId || !sid || !isOpen) {
        const existing = await apiRequest<AttendanceSessionRow[]>(
          `/events/${evId}/attendance/sessions`,
          { token: accessToken }
        );
        const open = existing.find((s) => s.is_open);
        if (open) {
          sid = open.id;
          isOpen = true;
        } else {
          const created = await apiRequest<AttendanceSessionRow>(
            `/events/${evId}/attendance/sessions`,
            {
              method: 'POST',
              token: accessToken,
              body: JSON.stringify({ name: `Check-in ${new Date().toLocaleTimeString()}` }),
            }
          );
          sid = created.id;
          isOpen = true;
        }
        setSelectedEventId(evId);
        setSessionId(sid);
        setSessionOpen(isOpen);
      }

      if (Platform.OS === 'web') {
        setFeedback('Session open. Paste or enter the signed QR ticket payload below to check in.');
        return;
      }
      const perm = cameraPermission?.granted ? cameraPermission : await requestCameraPermission();
      if (!perm?.granted) {
        setError('Camera permission is required to scan QR tickets. You can still paste the ticket payload manually.');
        return;
      }
      setScannerOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start attendance session.');
    } finally {
      setBusy(false);
    }
  };

  const closeActiveSession = async () => {
    if (!accessToken || !selectedEventId || !sessionId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${selectedEventId}/attendance/sessions/${sessionId}/close`, {
        method: 'PATCH',
        token: accessToken,
      });
      setSessionOpen(false);
      setScannerOpen(false);
      setFeedback('Attendance session closed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not close session.');
    } finally {
      setBusy(false);
    }
  };

  const submitScan = async (payloadRaw: string) => {
    const trimmed = payloadRaw.trim();
    if (!accessToken || !selectedEventId || !sessionId || !trimmed || scanBusy) return;
    setScanBusy(true);
    setError(null);
    setScanResult(null);
    try {
      const rec = await apiRequest<ScanResp>(`/events/${selectedEventId}/attendance/scan`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ session_id: sessionId, qr_payload: trimmed }),
      });
      const metaParts = [rec.student_reg_number, rec.student_stream, rec.student_batch].filter(Boolean);
      setScanResult({
        ok: true,
        text: `Checked in: ${rec.user_name} (${rec.user_email})`,
        studentMeta: metaParts.join(' · ') || undefined,
        idImageLoading: Boolean(rec.has_id_image && rec.id_image_path),
      });
      setQrInput('');
      if (rec.has_id_image && rec.id_image_path) {
        const uri = await fetchAuthorizedImageDataUrl(rec.id_image_path, accessToken).catch(() => null);
        setScanResult((prev) =>
          prev
            ? {
                ...prev,
                idImageUri: uri,
                idImageLoading: false,
                idImageFailed: !uri,
              }
            : prev
        );
      }
    } catch (err) {
      setScanResult({
        ok: false,
        text: err instanceof Error ? err.message : 'QR ticket rejected.',
      });
    } finally {
      setScanBusy(false);
    }
  };

  if (user?.role === 'college_admin') {
    return (
      <DestinationScreen theme="events" kicker="Restricted" title="Event Check-In (QR)">
        <DestPanel theme="events">
          <DestBanner
            theme="events"
            tone="warning"
            text="College Administrators cannot scan QR tickets or perform event check-in. Assign an eligible Vertical Member from the event detail page."
          />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="events"
      kicker="Assigned Check-In Duty"
      title="Event Check-In (QR)"
      subtitle="Only events where you hold an active QR scanning assignment appear here."
      refreshing={loading}
      onRefresh={() => void loadAssigned()}
    >
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      ) : events.length === 0 ? (
        <DestPanel theme="events">
          <Text style={[styles.emptyTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            No active QR scanner assignments
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            You can scan tickets only for events explicitly assigned to you by a Faculty Coordinator or Club Head. Revoked assignments disappear immediately.
          </Text>
        </DestPanel>
      ) : (
        events.map((ev) => {
          const isSelected = ev.id === selectedEventId;
          return (
            <DestPanel key={ev.id} theme="events">
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.eventTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
                    {ev.title}
                  </Text>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {ev.club_name || 'Club Event'} · {ev.venue}
                  </Text>
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                    {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
                  </Text>
                </View>
                <DestBadge
                  theme="events"
                  label={isSelected && sessionOpen ? 'Session Open' : 'Assigned'}
                  tone={isSelected && sessionOpen ? 'success' : 'accent'}
                />
              </View>

              <DestButton
                theme="events"
                title={isSelected && sessionOpen ? 'Scan QR Ticket' : 'Open Session & Scan QR'}
                loading={busy && isSelected}
                onPress={() => void ensureSessionAndOpenCamera(ev.id)}
              />

              {isSelected && sessionOpen ? (
                <View style={{ gap: 8, marginTop: 6 }}>
                  <TextInput
                    value={qrInput}
                    onChangeText={setQrInput}
                    placeholder="Or paste signed QR ticket payload"
                    placeholderTextColor={t.textMuted}
                    autoCapitalize="none"
                    style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surfaceAlt }]}
                  />
                  <View style={styles.btnRow}>
                    <DestButton
                      theme="events"
                      title="Verify Ticket"
                      variant="secondary"
                      loading={scanBusy}
                      onPress={() => void submitScan(qrInput)}
                    />
                    <DestButton
                      theme="events"
                      title="Close Session"
                      variant="danger"
                      loading={busy}
                      onPress={() => void closeActiveSession()}
                    />
                  </View>
                </View>
              ) : null}

              {isSelected && scanResult ? (
                <View style={{ gap: 6, marginTop: 6 }}>
                  <DestBanner
                    theme="events"
                    tone={scanResult.ok ? 'success' : 'error'}
                    text={scanResult.text}
                  />
                  {scanResult.studentMeta ? (
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>{scanResult.studentMeta}</Text>
                  ) : null}
                  {scanResult.idImageLoading ? (
                    <ActivityIndicator size="small" color={t.accent} />
                  ) : scanResult.idImageUri ? (
                    <Image
                      source={{ uri: scanResult.idImageUri }}
                      style={[styles.idPreview, { borderColor: t.border }]}
                      resizeMode="contain"
                    />
                  ) : scanResult.idImageFailed ? (
                    <DestBanner
                      theme="events"
                      tone="warning"
                      text="Checked in, but the student's encrypted ID card image could not be loaded. Verify the physical college ID card."
                    />
                  ) : null}
                </View>
              ) : null}
            </DestPanel>
          );
        })
      )}

      <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}>
        <View style={styles.camRoot}>
          <CameraView
            style={StyleSheet.absoluteFill}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              if (!scanBusy && data) {
                setScannerOpen(false);
                void submitScan(data);
              }
            }}
          />
          <View style={styles.camFooter}>
            <Text style={styles.camHint}>Point camera at the student's signed CampusLine QR ticket</Text>
            <DestButton theme="events" title="Cancel" variant="secondary" onPress={() => setScannerOpen(false)} />
          </View>
        </View>
      </Modal>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  eventTitle: { fontSize: 17, fontWeight: '900' },
  rowBetween: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  idPreview: { width: '100%', height: 180, borderRadius: 12, borderWidth: 1 },
  camRoot: { flex: 1, backgroundColor: '#000' },
  camFooter: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 28,
    gap: 10,
    padding: 14,
    borderRadius: 16,
    backgroundColor: 'rgba(12, 15, 38, 0.85)',
  },
  camHint: { color: '#FFFFFF', textAlign: 'center', fontSize: 13.5, fontWeight: '700' },
});
