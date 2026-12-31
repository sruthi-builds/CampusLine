import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { ApiError, formatCollegeTime, getUserTimezone } from '../api/http';
import { attendanceApi, prevalidateCampusLineQr } from '../api/services/attendanceApi';
import { eventsApi } from '../api/services/eventsApi';
import type {
  AttendanceRecordOut,
  AttendanceSessionOut,
  RegistrationOut,
} from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';
import { AuthImage } from './AuthImage';

interface Props {
  visible: boolean;
  eventId: string | null;
  eventTitle?: string;
  onClose: () => void;
  onAttendanceRecorded?: () => void;
}

/**
 * Dedicated 2D Liquid Glass Live-Camera QR Attendance Scanner Modal (I1-C1).
 *
 * - Manages Backend V1 Attendance Sessions (list, create, close).
 * - Scans real QR barcodes via `expo-camera` `<CameraView barcodeScannerSettings={{ barcodeTypes: ['qr'] }} />`.
 * - Enforces BL-01 safeguard via `prevalidateCampusLineQr` so non-CampusLine / wrong-event
 *   QR codes never trigger Backend V1's broken `attendance_rejections` PG RLS 500.
 * - Displays student details + encrypted College ID card via `<AuthImage>` on valid check-in.
 * - Includes Dead-Phone Manual Check-In tab with zero-lag 250ms debounced search.
 */
export const QrCameraScannerModal: React.FC<Props> = ({
  visible,
  eventId,
  eventTitle,
  onClose,
  onAttendanceRecorded,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = getUserTimezone(user);
  const [permission, requestPermission] = useCameraPermissions();

  const [mode, setMode] = useState<'camera' | 'manual'>('camera');
  const [sessions, setSessions] = useState<AttendanceSessionOut[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [newSessionName, setNewSessionName] = useState('');
  const [creatingSession, setCreatingSession] = useState(false);

  const [torch, setTorch] = useState(false);
  const [manualQrPaste, setManualQrPaste] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [lastResult, setLastResult] = useState<{
    kind: 'ok' | 'duplicate' | 'error';
    message: string;
    record?: AttendanceRecordOut;
  } | null>(null);

  // Dead-phone manual check-in search
  const [regSearch, setRegSearch] = useState('');
  const debouncedRegSearch = useDebouncedValue(regSearch, 250);
  const [registrations, setRegistrations] = useState<RegistrationOut[]>([]);
  const [regLoading, setRegLoading] = useState(false);
  const searchCtrl = useLatestAsyncController();

  const lastScannedRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const loadSessions = useCallback(async () => {
    if (!eventId) return;
    try {
      const list = await attendanceApi.listSessions(eventId);
      setSessions(list);
      const openSess = list.find((s) => s.is_open);
      setActiveSessionId((prev) =>
        prev && list.some((s) => s.id === prev && s.is_open) ? prev : openSess?.id || list[0]?.id || null
      );
    } catch (e: any) {
      setLastResult({ kind: 'error', message: e.message || 'Could not load attendance sessions.' });
    }
  }, [eventId]);

  useEffect(() => {
    if (visible && eventId) {
      setLastResult(null);
      setMode('camera');
      void loadSessions();
    }
  }, [visible, eventId, loadSessions]);

  useEffect(() => {
    if (!visible || !eventId || mode !== 'manual') return;
    const { signal, isLatest } = searchCtrl.next();
    setRegLoading(true);
    eventsApi
      .listRegistrations(eventId, debouncedRegSearch, signal)
      .then((rows) => {
        if (isLatest()) setRegistrations(rows);
      })
      .catch((err: any) => {
        if (err?.name !== 'AbortError' && isLatest()) {
          setLastResult({ kind: 'error', message: err.message || 'Could not search registrations.' });
        }
      })
      .finally(() => {
        if (isLatest()) setRegLoading(false);
      });
  }, [visible, eventId, mode, debouncedRegSearch]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

  const handleCreateSession = async () => {
    if (!eventId || !newSessionName.trim()) return;
    setCreatingSession(true);
    try {
      const created = await attendanceApi.createSession(eventId, newSessionName.trim());
      setNewSessionName('');
      await loadSessions();
      setActiveSessionId(created.id);
    } catch (e: any) {
      setLastResult({ kind: 'error', message: e.message || 'Could not create session.' });
    } finally {
      setCreatingSession(false);
    }
  };

  const handleCloseSession = async (sessionId: string) => {
    if (!eventId) return;
    try {
      await attendanceApi.closeSession(eventId, sessionId);
      await loadSessions();
    } catch (e: any) {
      setLastResult({ kind: 'error', message: e.message || 'Could not close session.' });
    }
  };

  const processQrPayload = async (rawPayload: string) => {
    if (!eventId || scanBusy) return;
    if (!activeSession || !activeSession.is_open) {
      setLastResult({
        kind: 'error',
        message: 'Create or select an OPEN attendance session before scanning tickets.',
      });
      return;
    }

    // BL-01 client pre-validation before hitting Backend V1 /attendance/scan
    const check = prevalidateCampusLineQr(rawPayload, eventId);
    if (!check.valid) {
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
      setLastResult({ kind: 'error', message: check.reason || 'Invalid QR ticket format.' });
      return;
    }

    setScanBusy(true);
    try {
      const rec = await attendanceApi.scanQr(eventId, activeSession.id, check.normalized);
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setLastResult({
        kind: 'ok',
        message: 'Attendance confirmed & OD recorded.',
        record: rec,
      });
      setManualQrPaste('');
      onAttendanceRecorded?.();
    } catch (e: any) {
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      }
      if (e instanceof ApiError && e.status === 409) {
        setLastResult({
          kind: 'duplicate',
          message: e.message || 'Student is already checked in for this session.',
        });
      } else if (e instanceof ApiError && e.status >= 500) {
        setLastResult({
          kind: 'error',
          message: 'Ticket rejected by server (invalid/cancelled ticket or Backend V1 rejection log limit).',
        });
      } else {
        setLastResult({ kind: 'error', message: e.message || 'QR scan failed.' });
      }
    } finally {
      setScanBusy(false);
    }
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    const now = Date.now();
    if (scanBusy) return;
    if (data === lastScannedRef.current.code && now - lastScannedRef.current.at < 2200) {
      return;
    }
    lastScannedRef.current = { code: data, at: now };
    void processQrPayload(data);
  };

  const handleManualCheckIn = async (reg: RegistrationOut) => {
    if (!eventId || !activeSession || !activeSession.is_open) {
      setLastResult({ kind: 'error', message: 'Select an OPEN attendance session first.' });
      return;
    }
    setScanBusy(true);
    try {
      const rec = await attendanceApi.manualCheckIn(eventId, activeSession.id, reg.id);
      setLastResult({
        kind: 'ok',
        message: `Manually checked in ${rec.user_name || reg.user_name || 'student'}.`,
        record: rec,
      });
      onAttendanceRecorded?.();
    } catch (e: any) {
      setLastResult({
        kind: e instanceof ApiError && e.status === 409 ? 'duplicate' : 'error',
        message: e.message || 'Manual check-in failed.',
      });
    } finally {
      setScanBusy(false);
    }
  };

  if (!visible || !eventId) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10.5, fontWeight: '900', color: theme.accent, letterSpacing: 1 }}>
              QR ATTENDANCE & ID CHECK
            </Text>
            <Text style={{ fontSize: 16.5, fontWeight: '900', color: theme.text }} numberOfLines={1}>
              {eventTitle || 'Event Scanner'}
            </Text>
          </View>
          {Platform.OS !== 'web' && mode === 'camera' && (
            <TouchableOpacity
              onPress={() => setTorch((v) => !v)}
              style={[styles.iconChip, { borderColor: theme.border, backgroundColor: torch ? '#F59E0B' : theme.card }]}
            >
              <Ionicons name={torch ? 'flashlight' : 'flashlight-outline'} size={18} color={torch ? '#0F172A' : theme.text} />
            </TouchableOpacity>
          )}
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* Session Manager */}
          <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>ATTENDANCE SESSION</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {sessions.map((s) => {
                const selected = s.id === activeSessionId;
                return (
                  <TouchableOpacity
                    key={s.id}
                    onPress={() => setActiveSessionId(s.id)}
                    style={[
                      styles.sessionPill,
                      {
                        borderColor: selected ? theme.primary : theme.border,
                        backgroundColor: selected ? theme.primarySoft : theme.bgElevated,
                      },
                    ]}
                  >
                    <View
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: s.is_open ? '#10B981' : '#64748B',
                      }}
                    />
                    <Text style={{ color: theme.text, fontWeight: '800', fontSize: 12 }}>
                      {s.name} ({s.is_open ? 'Open' : 'Closed'})
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <TextInput
                value={newSessionName}
                onChangeText={setNewSessionName}
                placeholder="New session (e.g. Gate A Morning)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
              />
              <TouchableOpacity
                onPress={handleCreateSession}
                disabled={creatingSession || !newSessionName.trim()}
                style={[styles.miniBtn, { backgroundColor: theme.primary }]}
              >
                {creatingSession ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>+ Open</Text>
                )}
              </TouchableOpacity>
            </View>

            {activeSession?.is_open && (
              <TouchableOpacity
                onPress={() => handleCloseSession(activeSession.id)}
                style={{ alignSelf: 'flex-end', marginTop: 4 }}
              >
                <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 11.5 }}>
                  Close "{activeSession.name}" Session
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Mode Toggle: Live Camera vs Dead-Phone Manual */}
          <View style={styles.modeRow}>
            {(
              [
                { k: 'camera', l: 'Live QR Camera', icon: 'qr-code-outline' },
                { k: 'manual', l: 'Manual (Dead Phone)', icon: 'search-outline' },
              ] as const
            ).map((t) => (
              <TouchableOpacity
                key={t.k}
                onPress={() => setMode(t.k)}
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor: mode === t.k ? theme.primary : theme.card,
                    borderColor: mode === t.k ? theme.primary : theme.border,
                  },
                ]}
              >
                <Ionicons name={t.icon} size={16} color={mode === t.k ? '#FFF' : theme.text} />
                <Text style={{ color: mode === t.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
                  {t.l}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Live Camera Viewfinder */}
          {mode === 'camera' && (
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
              {Platform.OS !== 'web' ? (
                permission?.granted ? (
                  <View style={styles.cameraWrap}>
                    <CameraView
                      style={StyleSheet.absoluteFill}
                      facing="back"
                      enableTorch={torch}
                      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                      onBarcodeScanned={handleBarcodeScanned}
                    />
                    <View style={styles.aimFrame} pointerEvents="none" />
                    {scanBusy && (
                      <View style={styles.busyOverlay}>
                        <ActivityIndicator size="large" color="#FBBF24" />
                      </View>
                    )}
                  </View>
                ) : (
                  <View style={styles.permBox}>
                    <Ionicons name="camera-outline" size={40} color={theme.primary} />
                    <Text style={{ color: theme.text, fontWeight: '800', marginTop: 8 }}>
                      Camera Permission Needed
                    </Text>
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: theme.primary, marginTop: 12, paddingHorizontal: 18 }]}
                      onPress={() => void requestPermission()}
                    >
                      <Text style={styles.primaryBtnText}>Enable QR Camera</Text>
                    </TouchableOpacity>
                  </View>
                )
              ) : (
                <Text style={{ color: theme.textMuted, fontSize: 12.5, marginBottom: 6 }}>
                  Web scanner fallback: paste a student’s `cl1.&lt;reg&gt;.&lt;event&gt;` ticket payload below (native iOS/Android uses live `CameraView`).
                </Text>
              )}

              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                <TextInput
                  value={manualQrPaste}
                  onChangeText={setManualQrPaste}
                  placeholder="Or paste cl1.<reg>.<event> QR payload..."
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="none"
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                />
                <TouchableOpacity
                  onPress={() => void processQrPayload(manualQrPaste)}
                  disabled={scanBusy || !manualQrPaste.trim()}
                  style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Scan</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Dead-Phone Manual Check-In */}
          {mode === 'manual' && (
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <TextInput
                value={regSearch}
                onChangeText={setRegSearch}
                placeholder="Search student name or email..."
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
              />
              {regLoading ? (
                <ActivityIndicator color={theme.primary} style={{ marginVertical: 14 }} />
              ) : registrations.length === 0 ? (
                <Text style={{ color: theme.textMuted, textAlign: 'center', paddingVertical: 14 }}>
                  No matching registrations.
                </Text>
              ) : (
                registrations
                  .filter((r) => r.status === 'confirmed')
                  .map((r) => (
                    <View key={r.id} style={[styles.regRow, { borderColor: theme.border }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13.5 }}>
                          {r.user_name || 'Student'}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                          {r.user_email} {r.od_marked ? '· OD ✓' : ''}
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => void handleManualCheckIn(r)}
                        disabled={scanBusy}
                        style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Check In</Text>
                      </TouchableOpacity>
                    </View>
                  ))
              )}
            </View>
          )}

          {/* Instant Scan Result Sheet + Encrypted College ID Photo Verification */}
          {lastResult && (
            <View
              style={[
                styles.resultCard,
                {
                  backgroundColor: theme.card,
                  borderColor:
                    lastResult.kind === 'ok'
                      ? '#10B981'
                      : lastResult.kind === 'duplicate'
                        ? '#F59E0B'
                        : '#EF4444',
                },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons
                  name={
                    lastResult.kind === 'ok'
                      ? 'checkmark-circle'
                      : lastResult.kind === 'duplicate'
                        ? 'alert-circle'
                        : 'close-circle'
                  }
                  size={24}
                  color={
                    lastResult.kind === 'ok'
                      ? '#10B981'
                      : lastResult.kind === 'duplicate'
                        ? '#F59E0B'
                        : '#EF4444'
                  }
                />
                <Text
                  style={{
                    flex: 1,
                    fontWeight: '900',
                    fontSize: 14.5,
                    color:
                      lastResult.kind === 'ok'
                        ? '#10B981'
                        : lastResult.kind === 'duplicate'
                          ? '#D97706'
                          : '#EF4444',
                  }}
                >
                  {lastResult.message}
                </Text>
              </View>

              {lastResult.record && (
                <View style={{ marginTop: 10, gap: 6 }}>
                  <Text style={{ color: theme.text, fontWeight: '900', fontSize: 16 }}>
                    {lastResult.record.user_name || 'Verified Attendee'}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                    {lastResult.record.student_reg_number || '—'} · {lastResult.record.student_stream || '—'} · Batch{' '}
                    {lastResult.record.student_batch || '—'}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                    Method: {lastResult.record.method} · Scanned {formatCollegeTime(lastResult.record.scanned_at, tz)}
                  </Text>
                  {lastResult.record.has_id_image && (
                    <View style={{ marginTop: 6 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: theme.accent, marginBottom: 6 }}>
                        ENCRYPTED COLLEGE ID CARD (VISUAL FACE MATCH)
                      </Text>
                      <AuthImage
                        path={attendanceApi.getStudentIdImagePath(eventId, lastResult.record.registration_id)}
                        style={{ width: '100%', height: 190, borderRadius: 14 }}
                        resizeMode="contain"
                      />
                    </View>
                  )}
                </View>
              )}
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  iconChip: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 48 },
  card: { borderRadius: 20, padding: 14, borderWidth: 1.2, gap: 8 },
  sectionLabel: { fontSize: 10.5, fontWeight: '900', letterSpacing: 1 },
  sessionPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1.2 },
  input: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5 },
  miniBtn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 11, justifyContent: 'center', alignItems: 'center' },
  modeRow: { flexDirection: 'row', gap: 8 },
  modeBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 11, borderRadius: 14, borderWidth: 1.2 },
  cameraWrap: { height: 280, borderRadius: 18, overflow: 'hidden', position: 'relative', justifyContent: 'center', alignItems: 'center', backgroundColor: '#020617' },
  aimFrame: { width: 190, height: 190, borderWidth: 2.5, borderColor: '#FBBF24', borderRadius: 20 },
  busyOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(2,6,23,0.45)', alignItems: 'center', justifyContent: 'center' },
  permBox: { padding: 24, alignItems: 'center' },
  primaryBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 13.5 },
  regRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 10, marginTop: 6, borderTopWidth: 1 },
  resultCard: { borderRadius: 20, padding: 16, borderWidth: 2 },
});
