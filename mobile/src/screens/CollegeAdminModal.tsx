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
import { apiRequest, formatCollegeTime, unwrapItems } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  onClose: () => void;
}

/**
 * College Administrator control drawer wired strictly to /api/v1/college-admin/*,
 * /api/v1/admin/calendar, and /api/v1/events/admin/overview.
 * Never exposes QR scanning or individual student payment amounts.
 */
export const CollegeAdminModal: React.FC<Props> = ({ visible, onClose }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [tab, setTab] = useState<'overview' | 'domains' | 'people' | 'calendar'>('overview');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const [overview, setOverview] = useState<any[]>([]);
  const [domains, setDomains] = useState<any[]>([]);
  const [newDomain, setNewDomain] = useState('');
  const [faculty, setFaculty] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [studentQuery, setStudentQuery] = useState('');
  const [calEntries, setCalEntries] = useState<any[]>([]);
  const [calTitle, setCalTitle] = useState('');
  const [calLocation, setCalLocation] = useState('');
  const [calStart, setCalStart] = useState('');
  const [calEnd, setCalEnd] = useState('');

  const loadTab = useCallback(async (target: 'overview' | 'domains' | 'people' | 'calendar') => {
    setLoading(true);
    setBanner(null);
    try {
      if (target === 'overview') {
        const res = await apiRequest<any>('/events/admin/overview');
        setOverview(unwrapItems(res));
      } else if (target === 'domains') {
        const res = await apiRequest<any[]>('/college-admin/domains');
        setDomains(Array.isArray(res) ? res : []);
      } else if (target === 'people') {
        const [f, s] = await Promise.all([
          apiRequest<any[]>('/college-admin/faculty'),
          apiRequest<any>(`/college-admin/students?q=${encodeURIComponent(studentQuery)}`),
        ]);
        setFaculty(Array.isArray(f) ? f : []);
        setStudents(unwrapItems(s));
      } else if (target === 'calendar') {
        const res = await apiRequest<any[]>('/admin/calendar');
        setCalEntries(Array.isArray(res) ? res : []);
      }
    } catch (e: any) {
      setBanner(e?.message || 'Unable to load administrator data.');
    } finally {
      setLoading(false);
    }
  }, [studentQuery]);

  useEffect(() => {
    if (visible) loadTab(tab);
  }, [visible, tab, loadTab]);

  if (!visible || user?.role !== 'college_admin') return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
              COLLEGE ADMINISTRATOR
            </Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>
              {user.college_name || 'College Workspace'}
            </Text>
          </View>
        </View>

        <View style={[styles.tabRow, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          {(['overview', 'domains', 'people', 'calendar'] as const).map((t) => (
            <TouchableOpacity
              key={t}
              onPress={() => setTab(t)}
              style={[styles.tabBtn, tab === t && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}
            >
              <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === t ? theme.primary : theme.textMuted }}>
                {t.toUpperCase()}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          {banner ? (
            <View style={{ backgroundColor: theme.primarySoft, padding: 12, borderRadius: 12 }}>
              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12.5 }}>{banner}</Text>
            </View>
          ) : null}

          {loading ? (
            <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 28 }} />
          ) : tab === 'overview' ? (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                Aggregate registration counts only. QR scanning is restricted to authorised event staff.
              </Text>
              {overview.length === 0 ? (
                <Text style={{ color: theme.textMuted }}>No events found for your college.</Text>
              ) : (
                overview.map((item: any) => (
                  <View key={item.event_id || item.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                    <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>{item.title}</Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                      {item.club_name} · Confirmed: {item.confirmed_registrations ?? 0} / {item.capacity ?? '—'}
                      {item.waitlisted_registrations ? ` · Waitlist: ${item.waitlisted_registrations}` : ''}
                    </Text>
                  </View>
                ))
              )}
            </View>
          ) : tab === 'domains' ? (
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={newDomain}
                  onChangeText={setNewDomain}
                  placeholder="Add domain (e.g. dept.university.edu.in)"
                  autoCapitalize="none"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                />
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: theme.primary, paddingHorizontal: 14 }]}
                  onPress={async () => {
                    if (!newDomain.trim()) return;
                    try {
                      await apiRequest('/college-admin/domains', {
                        method: 'POST',
                        body: { domain: newDomain.trim().toLowerCase(), allowed_role: 'both' },
                      });
                      setNewDomain('');
                      loadTab('domains');
                    } catch (e: any) {
                      setBanner(e.message);
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800' }}>Add</Text>
                </TouchableOpacity>
              </View>
              {domains.map((d: any) => (
                <View key={d.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                  <View>
                    <Text style={{ fontWeight: '900', color: theme.text }}>@{d.domain}</Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>Allowed role: {d.allowed_role || 'both'}</Text>
                  </View>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: d.is_active ? theme.success : '#64748B' }]}
                    onPress={async () => {
                      await apiRequest(`/college-admin/domains/${d.id}`, {
                        method: 'PATCH',
                        body: { is_active: !d.is_active },
                      });
                      loadTab('domains');
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>
                      {d.is_active ? 'Active' : 'Inactive'}
                    </Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          ) : tab === 'people' ? (
            <View style={{ gap: 10 }}>
              <Text style={{ fontWeight: '900', color: theme.text }}>Faculty ({faculty.length})</Text>
              {faculty.map((f: any) => (
                <View key={f.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', color: theme.text }}>{f.name}</Text>
                    <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{f.email} · {f.status}</Text>
                  </View>
                  {f.status === 'active' && f.id !== user.id && (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: theme.danger }]}
                      onPress={async () => {
                        try {
                          await apiRequest(`/college-admin/faculty/${f.id}/deactivate`, {
                            method: 'POST',
                            body: { reason: 'Deactivated by College Administrator' },
                          });
                          loadTab('people');
                        } catch (e: any) {
                          setBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Deactivate</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
              <Text style={{ fontWeight: '900', color: theme.text, marginTop: 8 }}>Students ({students.length})</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={studentQuery}
                  onChangeText={setStudentQuery}
                  placeholder="Filter students by name or email..."
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                />
                <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary, paddingHorizontal: 14 }]} onPress={() => loadTab('people')}>
                  <Text style={{ color: '#FFF', fontWeight: '800' }}>Search</Text>
                </TouchableOpacity>
              </View>
              {students.map((s: any) => (
                <View key={s.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', color: theme.text }}>{s.name}</Text>
                    <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{s.email} · {s.status}</Text>
                  </View>
                  {s.status === 'disabled' ? (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: theme.success }]}
                      onPress={async () => {
                        await apiRequest(`/college-admin/students/${s.id}/restore`, { method: 'POST' });
                        loadTab('people');
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Restore</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: theme.danger }]}
                      onPress={async () => {
                        await apiRequest(`/college-admin/students/${s.id}/suspend`, {
                          method: 'POST',
                          body: { reason: 'Suspended by College Administrator' },
                        });
                        loadTab('people');
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Suspend</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>Add Private Admin Calendar Entry</Text>
                <TextInput value={calTitle} onChangeText={setCalTitle} placeholder="Entry Title" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
                <TextInput value={calLocation} onChangeText={setCalLocation} placeholder="Location (optional)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
                <TextInput value={calStart} onChangeText={setCalStart} placeholder="Start ISO (e.g. 2026-12-30T09:00:00Z)" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
                <TextInput value={calEnd} onChangeText={setCalEnd} placeholder="End ISO (e.g. 2026-12-30T10:30:00Z)" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: theme.primary }]}
                  onPress={async () => {
                    if (!calTitle.trim() || !calStart.trim() || !calEnd.trim()) return;
                    try {
                      await apiRequest('/admin/calendar', {
                        method: 'POST',
                        body: {
                          title: calTitle.trim(),
                          description: '',
                          location: calLocation.trim() || null,
                          category: 'general',
                          start_at: calStart.trim(),
                          end_at: calEnd.trim(),
                        },
                      });
                      setCalTitle('');
                      setCalLocation('');
                      setCalStart('');
                      setCalEnd('');
                      loadTab('calendar');
                    } catch (e: any) {
                      setBanner(e.message);
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800' }}>Save Entry</Text>
                </TouchableOpacity>
              </View>
              {calEntries.map((entry: any) => (
                <View key={entry.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '900', color: theme.text }}>{entry.title}</Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      {formatCollegeTime(entry.start_at, user.college_timezone)} {entry.location ? `· ${entry.location}` : ''}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: theme.danger }]}
                    onPress={async () => {
                      await apiRequest(`/admin/calendar/${entry.id}`, { method: 'DELETE' });
                      loadTab('calendar');
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Delete</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  tabRow: { flexDirection: 'row', borderBottomWidth: 1, paddingHorizontal: 8 },
  tabBtn: { flex: 1, paddingVertical: 11, alignItems: 'center' },
  body: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 680, width: '100%', alignSelf: 'center' },
  card: { borderRadius: 16, padding: 14, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  btn: { paddingVertical: 11, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 10 },
});
