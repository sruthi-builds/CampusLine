import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { attendanceApi } from '../api/services/attendanceApi';
import { forumsDmApi } from '../api/services/forumsDmApi';
import type { DirectoryUserOut, EventScannerOut } from '../api/types';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  eventId: string | null;
  eventTitle?: string;
  canManage: boolean;
  onClose: () => void;
}

/**
 * 2D Liquid Glass EventScanner Roster Modal (I1-C1).
 * Assigns/revokes students or faculty as event-level QR scanners.
 * Hidden from `college_admin` in callers because Backend V1 enforces 403 on admin scanner assignment.
 */
export const ScannerRosterModal: React.FC<Props> = ({
  visible,
  eventId,
  eventTitle,
  canManage,
  onClose,
}) => {
  const { theme } = useTheme();
  const [scanners, setScanners] = useState<EventScannerOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const [candidates, setCandidates] = useState<DirectoryUserOut[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const searchCtrl = useLatestAsyncController();

  const loadScanners = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    try {
      const list = await attendanceApi.listScanners(eventId);
      setScanners(list);
    } catch (e: any) {
      setMsg(e.message || 'Could not load scanner roster.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    if (visible && eventId) {
      setMsg(null);
      setSearch('');
      setCandidates([]);
      void loadScanners();
    }
  }, [visible, eventId, loadScanners]);

  useEffect(() => {
    if (!visible || !canManage || debouncedSearch.trim().length < 2) {
      setCandidates([]);
      return;
    }
    const { signal, isLatest } = searchCtrl.next();
    forumsDmApi
      .searchDirectory(debouncedSearch, signal)
      .then((rows) => {
        if (isLatest()) {
          // Exclude college_admin (cannot be event scanners in V1)
          setCandidates(rows.filter((u) => u.role !== 'college_admin'));
        }
      })
      .catch(() => {});
  }, [visible, canManage, debouncedSearch]);

  const handleAssign = async (userId: string) => {
    if (!eventId) return;
    setBusyId(userId);
    setMsg(null);
    try {
      await attendanceApi.assignScanner(eventId, userId);
      setSearch('');
      setCandidates([]);
      await loadScanners();
    } catch (e: any) {
      setMsg(e.message || 'Could not assign scanner.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (scannerId: string) => {
    if (!eventId) return;
    setBusyId(scannerId);
    setMsg(null);
    try {
      await attendanceApi.revokeScanner(eventId, scannerId);
      await loadScanners();
    } catch (e: any) {
      setMsg(e.message || 'Could not revoke scanner.');
    } finally {
      setBusyId(null);
    }
  };

  if (!visible || !eventId) return null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent }}>QR SCANNER ROSTER</Text>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }} numberOfLines={1}>
                {eventTitle || 'Event Scanners'}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={{ padding: 6 }}>
              <Ionicons name="close" size={22} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          {msg ? (
            <Text style={{ color: '#EF4444', fontWeight: '700', fontSize: 12.5, marginBottom: 8 }}>{msg}</Text>
          ) : null}

          <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled">
            {canManage && (
              <View style={{ marginBottom: 14, gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                  ASSIGN STUDENT OR FACULTY SCANNER
                </Text>
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Type at least 2 characters to search campus directory..."
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                />
                {candidates.map((u) => (
                  <View key={u.id} style={[styles.row, { borderColor: theme.border }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13 }}>{u.name}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                        {u.email} · {u.role}
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => void handleAssign(u.id)}
                      disabled={busyId === u.id}
                      style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Assign</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            )}

            <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted, marginBottom: 6 }}>
              ACTIVE SCANNERS ({scanners.length})
            </Text>
            {loading ? (
              <ActivityIndicator color={theme.primary} style={{ marginVertical: 14 }} />
            ) : scanners.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 13, paddingVertical: 12 }}>
                No scanners assigned to this event yet.
              </Text>
            ) : (
              scanners.map((sc) => (
                <View key={sc.id} style={[styles.row, { borderColor: theme.border }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13.5 }}>{sc.user_name}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                      {sc.user_email} · {sc.user_role}
                    </Text>
                  </View>
                  {canManage && (
                    <TouchableOpacity
                      onPress={() => void handleRevoke(sc.id)}
                      disabled={busyId === sc.id}
                      style={[styles.miniBtn, { backgroundColor: 'rgba(239,68,68,0.16)' }]}
                    >
                      <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 12 }}>Revoke</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, borderTopWidth: 1.2, maxWidth: 540, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  input: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: 1 },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
});
