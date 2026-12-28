import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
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
import { formatPrice } from '@/types/events';

interface FestPass {
  id: string;
  name: string;
  price_paise: number;
  capacity: number;
  seats_remaining?: number;
}

interface FestItem {
  id: string;
  name: string;
  description: string;
  start_at: string;
  end_at: string;
  reg_close_at?: string | null;
  od_per_day: boolean;
  passes: FestPass[];
  sub_events: { id: string; title: string; tier: string; start_at: string; end_at: string }[];
}

function toDatePart(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toTimePart(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseLocalDT(dateStr: string, timeStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) || !/^\d{2}:\d{2}$/.test(timeStr.trim())) return null;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const [hh, mm] = timeStr.trim().split(':').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export default function FestDetailManageScreen() {
  const { festId } = useLocalSearchParams<{ festId?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('fests');
  const isCollegeAdmin = user?.role === 'college_admin';

  const [fest, setFest] = useState<FestItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [sDate, setSDate] = useState('');
  const [sTime, setSTime] = useState('');
  const [eDate, setEDate] = useState('');
  const [eTime, setETime] = useState('');
  const [rDate, setRDate] = useState('');
  const [rTime, setRTime] = useState('');
  const [conflicts, setConflicts] = useState<{ id: string; kind: string; title: string }[]>([]);

  const load = useCallback(async () => {
    const id = typeof festId === 'string' ? festId.trim() : '';
    if (!id || !accessToken) {
      setFest(null);
      setLoading(false);
      setError('Invalid fest ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setFest(null);
    try {
      const rows = await apiRequest<FestItem[]>('/fests', { token: accessToken });
      const found = rows.find((f) => f.id === id) || null;
      if (!found) {
        setError('This fest could not be found.');
      } else {
        setSDate(toDatePart(found.start_at));
        setSTime(toTimePart(found.start_at));
        setEDate(toDatePart(found.end_at));
        setETime(toTimePart(found.end_at));
        setRDate(toDatePart(found.reg_close_at));
        setRTime(toTimePart(found.reg_close_at));
      }
      setFest(found);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load fest.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, festId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events'], load);

  const validateSchedule = () => {
    const start = parseLocalDT(sDate, sTime);
    const end = parseLocalDT(eDate, eTime);
    if (!start || !end) {
      setError('Enter Start and End Date (YYYY-MM-DD) and Time (HH:MM).');
      return null;
    }
    if (end <= start) {
      setError('End date/time must be later than start date/time.');
      return null;
    }
    let regClose: Date | null = null;
    if (rDate.trim() || rTime.trim()) {
      regClose = parseLocalDT(rDate, rTime);
      if (!regClose) {
        setError('Enter both Registration Deadline Date and Time, or leave both empty.');
        return null;
      }
      if (regClose > end) {
        setError('Registration deadline cannot be after the fest ends.');
        return null;
      }
    }
    return { start, end, regClose };
  };

  return (
    <DestinationScreen
      theme="fests"
      kicker="Fest Details"
      title={fest ? fest.name : loading ? 'Loading Fest...' : 'Fest'}
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestButton
        theme="fests"
        title="← Back"
        variant="secondary"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))}
      />
      {error ? <DestBanner theme="fests" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="fests" tone="success" text={feedback} /> : null}
      {loading ? <ActivityIndicator color={t.accent} style={{ marginVertical: 20 }} /> : null}

      {fest ? (
        <>
          <DestPanel theme="fests">
            <View style={styles.rowBetween}>
              <Text style={[styles.title, { color: t.text, flex: 1 }]}>{fest.name}</Text>
              <DestBadge theme="fests" label={fest.od_per_day ? 'OD / Day' : 'OD / Event'} tone="secondary" />
            </View>
            <Text style={{ color: t.accent, fontSize: 13, fontWeight: '700' }}>
              {formatTimestampInCollegeTz(fest.start_at, user?.college?.timezone)} – {formatTimestampInCollegeTz(fest.end_at, user?.college?.timezone)}
            </Text>
            {fest.reg_close_at ? (
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                Registration closes: {formatTimestampInCollegeTz(fest.reg_close_at, user?.college?.timezone)}
              </Text>
            ) : null}
            {fest.description ? <Text style={{ color: t.textMuted, fontSize: 13.5 }}>{fest.description}</Text> : null}

            {isCollegeAdmin ? (
              <DestButton
                theme="fests"
                title={editing ? 'Close Schedule Editor' : 'Edit Schedule'}
                variant="secondary"
                onPress={() => setEditing((v) => !v)}
              />
            ) : null}

            <Text style={[styles.sectionTitle, { color: t.accent }]}>Admission Pass</Text>
            {fest.passes.map((p) => (
              <View key={p.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                <Text style={{ color: t.text, fontWeight: '800' }}>
                  {p.name} · {formatPrice(p.price_paise)}
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>
                  Maximum passes: {p.capacity}
                  {typeof p.seats_remaining === 'number' ? ` · ${p.seats_remaining} remaining` : ''}
                </Text>
              </View>
            ))}

            <Text style={[styles.sectionTitle, { color: t.accent }]}>
              Sub-Events ({fest.sub_events.length})
            </Text>
            {fest.sub_events.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No sub-events linked yet.</Text>
            ) : (
              fest.sub_events.map((se) => (
                <View key={se.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                  <Text style={{ color: t.text, fontWeight: '700' }}>{se.title}</Text>
                  <DestButton
                    theme="fests"
                    title="Open Event Details"
                    variant="secondary"
                    onPress={() => router.push(`/(manage)/event-detail/${se.id}` as never)}
                  />
                </View>
              ))
            )}
          </DestPanel>

          {editing && isCollegeAdmin ? (
            <DestPanel theme="fests">
              <Text style={[styles.sectionTitle, { color: t.accent }]}>
                Edit Fest Schedule ({user?.college?.timezone || 'Asia/Kolkata'})
              </Text>
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Start Date</Text>
                  <TextInput value={sDate} onChangeText={setSDate} placeholder="YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Start Time</Text>
                  <TextInput value={sTime} onChangeText={setSTime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
              </View>
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>End Date</Text>
                  <TextInput value={eDate} onChangeText={setEDate} placeholder="YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>End Time</Text>
                  <TextInput value={eTime} onChangeText={setETime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
              </View>
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Reg. Deadline Date (opt.)</Text>
                  <TextInput value={rDate} onChangeText={setRDate} placeholder="YYYY-MM-DD" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.label, { color: t.textMuted }]}>Deadline Time</Text>
                  <TextInput value={rTime} onChangeText={setRTime} placeholder="HH:MM" placeholderTextColor={t.textMuted} style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]} />
                </View>
              </View>
              {conflicts.length > 0 ? (
                <DestBanner
                  theme="fests"
                  tone="warning"
                  text={`Overlaps: ${conflicts.map((c) => `${c.kind === 'fest' ? 'Fest' : 'Event'}: ${c.title}`).join(' · ')}`}
                />
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <DestButton
                  theme="fests"
                  title="Check Conflicts"
                  variant="secondary"
                  onPress={async () => {
                    if (!accessToken) return;
                    const sched = validateSchedule();
                    if (!sched) return;
                    setError(null);
                    try {
                      const res = await apiRequest<{ has_conflicts: boolean; conflicts: typeof conflicts }>(
                        `/fests/check-conflicts?start_at=${encodeURIComponent(sched.start.toISOString())}&end_at=${encodeURIComponent(sched.end.toISOString())}&exclude_fest_id=${encodeURIComponent(fest.id)}`,
                        { token: accessToken }
                      );
                      setConflicts(res.conflicts || []);
                      setFeedback(res.has_conflicts ? `Found ${res.conflicts.length} overlapping item(s).` : 'No schedule conflicts detected.');
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Conflict check failed.');
                    }
                  }}
                />
                <DestButton
                  theme="fests"
                  title="Save Schedule"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    const sched = validateSchedule();
                    if (!sched) return;
                    setBusy(true);
                    setError(null);
                    try {
                      await apiRequest(`/fests/${encodeURIComponent(fest.id)}`, {
                        method: 'PATCH',
                        token: accessToken,
                        body: JSON.stringify({
                          start_at: sched.start.toISOString(),
                          end_at: sched.end.toISOString(),
                          reg_close_at: sched.regClose ? sched.regClose.toISOString() : null,
                          clear_reg_close_at: !sched.regClose,
                        }),
                      });
                      setEditing(false);
                      setConflicts([]);
                      setFeedback('Fest schedule updated.');
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not update fest schedule.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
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
  sectionTitle: { fontSize: 15, fontWeight: '800', marginTop: 6 },
  label: { fontSize: 11.5, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  box: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
