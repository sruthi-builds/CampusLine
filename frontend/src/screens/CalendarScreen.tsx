import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ApiError, formatCollegeTime, getCollegeDayKey, getUserTimezone } from '../api/http';
import {
  CalendarItemOut,
  CalendarScope,
  festsSocialApi,
} from '../api/services/festsSocialApi';
import { DateTimeField } from '../components/DateTimeField';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../theme/ThemeContext';

type TabKey = CalendarScope | 'my_entries';

interface TabDef {
  key: TabKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const TAB_LABELS: Record<TabKey, TabDef> = {
  college: { key: 'college', label: 'College', icon: 'school-outline' },
  personal: { key: 'personal', label: 'Personal', icon: 'person-outline' },
  bookmarked: { key: 'bookmarked', label: 'Bookmarked', icon: 'bookmark-outline' },
  fests: { key: 'fests', label: 'Fests', icon: 'sparkles-outline' },
  responsibilities: { key: 'responsibilities', label: 'Responsibilities', icon: 'shield-checkmark-outline' },
  my_entries: { key: 'my_entries', label: 'My Entries', icon: 'create-outline' },
};

const TYPE_COLOR: Record<CalendarItemOut['item_type'], string> = {
  event: '#EF4444',
  fest: '#7C3AED',
  responsibility: '#0EA5E9',
  admin_entry: '#059669',
  personal_entry: '#10B981',
};

const TYPE_BADGE: Record<CalendarItemOut['item_type'], string> = {
  event: 'EVENT',
  fest: 'FEST',
  responsibility: 'RESPONSIBILITY',
  admin_entry: 'MY ENTRY',
  personal_entry: 'PERSONAL',
};

interface Props {
  onOpenEvent: (eventId: string) => void;
  onOpenFests?: () => void;
  refreshTick: number;
}

/**
 * P1 Calendar (Backend V1 `GET /api/v1/calendar?scope=` — personal | bookmarked | college | fests | responsibilities).
 * - All day bucketing / formatting uses `user.college.timezone` (fallback `Asia/Kolkata`), never device-UTC.
 * - Role aware: `personal` is the student's confirmed/pending registrations (faculty: managed-club events);
 *   `My Entries` = College Admin-only private entries (`/admin/calendar`, never publishes a student event).
 * - Founders have no college, so Backend V1 returns 403 → honest guard message.
 */
export const CalendarScreen: React.FC<Props> = ({ onOpenEvent, onOpenFests, refreshTick }) => {
  const { theme } = useTheme();
  const { user, offlineMode } = useAuth();
  const { domainTicks } = useSync();
  const tz = getUserTimezone(user);
  const role = user?.role;

  const tabs: TabDef[] = useMemo(() => {
    return [
      TAB_LABELS.college,
      TAB_LABELS.personal,
      TAB_LABELS.bookmarked,
      TAB_LABELS.fests,
      TAB_LABELS.responsibilities,
      TAB_LABELS.my_entries,
    ];
  }, []);

  const [tab, setTab] = useState<TabKey>('college');
  const [items, setItems] = useState<CalendarItemOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const cacheRef = useRef<Record<string, CalendarItemOut[]>>({});
  const seqRef = useRef(0);

  // Admin entry editor
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [eTitle, setETitle] = useState('');
  const [eDesc, setEDesc] = useState('');
  const [eLoc, setELoc] = useState('');
  const [eCat, setECat] = useState('general');
  const [eStart, setEStart] = useState<string | null>(null);
  const [eEnd, setEEnd] = useState<string | null>(null);
  const [eBusy, setEBusy] = useState(false);
  const [eErr, setEErr] = useState<string | null>(null);

  const isFounder = role === 'founder';

  const load = useCallback(async () => {
    if (!user || isFounder) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data =
        tab === 'my_entries'
          ? role === 'college_admin'
            ? await festsSocialApi.listAdminCalendar()
            : await festsSocialApi.listPersonalCalendar()
          : await festsSocialApi.getCalendar(tab);
      if (seq !== seqRef.current) return;
      cacheRef.current[tab] = data;
      setItems(data);
      setStale(false);
    } catch (e: any) {
      if (seq !== seqRef.current) return;
      const cached = cacheRef.current[tab];
      const net = e instanceof ApiError ? e.isNetworkError : false;
      if (cached) {
        setItems(cached);
        setStale(true);
      } else {
        setItems([]);
      }
      setError(
        net
          ? 'You appear to be offline. Showing the last loaded data if available.'
          : e?.message || 'Could not load the calendar.'
      );
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [tab, user, isFounder]);

  useEffect(() => {
    setItems(cacheRef.current[tab] || []);
    setSelectedDayKey(null);
    load();
  }, [load, refreshTick, domainTicks.events, domainTicks.fests, domainTicks.responsibilities]);

  // 16-day ribbon in the COLLEGE timezone
  const days = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const it of items) {
      const k = getCollegeDayKey(it.start_at, tz);
      counts[k] = (counts[k] || 0) + 1;
    }
    const out: { key: string; weekday: string; dayNum: string; count: number }[] = [];
    const seen = new Set<string>();
    const base = Date.now();
    for (let i = 0; i < 40 && out.length < 16; i++) {
      const d = new Date(base + i * 86400000);
      const key = getCollegeDayKey(d, tz);
      if (seen.has(key)) continue;
      seen.add(key);
      let weekday = '';
      let dayNum = '';
      try {
        weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(d);
        dayNum = new Intl.DateTimeFormat('en-US', { timeZone: tz, day: 'numeric' }).format(d);
      } catch {
        weekday = d.toLocaleDateString('en-US', { weekday: 'short' });
        dayNum = String(d.getDate());
      }
      out.push({ key, weekday, dayNum, count: counts[key] || 0 });
    }
    return out;
  }, [items, tz]);

  const filtered = useMemo(() => {
    const base = selectedDayKey ? items.filter((i) => getCollegeDayKey(i.start_at, tz) === selectedDayKey) : items;
    return [...base].sort((a, b) => a.start_at.localeCompare(b.start_at));
  }, [items, selectedDayKey, tz]);

  const openEditor = (item?: CalendarItemOut) => {
    setEErr(null);
    if (item) {
      setEditingId(item.id);
      setETitle(item.title);
      setEDesc(item.description || '');
      setELoc(item.location || item.venue || '');
      setECat(item.category || 'general');
      setEStart(item.start_at);
      setEEnd(item.end_at);
    } else {
      setEditingId(null);
      setETitle('');
      setEDesc('');
      setELoc('');
      setECat('general');
      const s = new Date(Date.now() + 3600000);
      s.setMinutes(0, 0, 0);
      setEStart(s.toISOString());
      setEEnd(new Date(s.getTime() + 3600000).toISOString());
    }
    setEditorOpen(true);
  };

  const saveEntry = async () => {
    if (!eTitle.trim()) return setEErr('Title is required.');
    if (!eStart || !eEnd) return setEErr('Start and end time are required.');
    if (new Date(eEnd).getTime() < new Date(eStart).getTime()) return setEErr('End time must be on or after start time.');
    setEBusy(true);
    setEErr(null);
    try {
      const payload = {
        title: eTitle.trim(),
        description: eDesc.trim(),
        location: eLoc.trim() || null,
        category: eCat.trim() || 'general',
        start_at: eStart,
        end_at: eEnd,
      };
      if (editingId) {
        if (role === 'college_admin') await festsSocialApi.updateAdminCalendarEntry(editingId, payload);
        else await festsSocialApi.updatePersonalCalendarEntry(editingId, payload);
      } else {
        if (role === 'college_admin') await festsSocialApi.createAdminCalendarEntry(payload);
        else await festsSocialApi.createPersonalCalendarEntry(payload);
      }
      setEditorOpen(false);
      await load();
    } catch (e: any) {
      setEErr(e?.message || 'Could not save the entry.');
    } finally {
      setEBusy(false);
    }
  };

  const deleteEntry = async () => {
    if (!editingId) return;
    setEBusy(true);
    try {
      if (role === 'college_admin') await festsSocialApi.deleteAdminCalendarEntry(editingId);
      else await festsSocialApi.deletePersonalCalendarEntry(editingId);
      setEditorOpen(false);
      await load();
    } catch (e: any) {
      setEErr(e?.message || 'Could not delete the entry.');
    } finally {
      setEBusy(false);
    }
  };

  const onItemPress = (item: CalendarItemOut) => {
    if (item.item_type === 'admin_entry' || item.item_type === 'personal_entry') return openEditor(item);
    if (item.item_type === 'fest') return onOpenFests?.();
    onOpenEvent(item.id);
  };

  if (isFounder) {
    return (
      <View style={[styles.center, { backgroundColor: theme.bg }]}>
        <Ionicons name="calendar-outline" size={40} color={theme.textMuted} />
        <Text style={{ color: theme.text, fontWeight: '900', fontSize: 16, marginTop: 10 }}>No college calendar</Text>
        <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 6 }}>
          Founder accounts are not attached to a college, so Backend V1 has no calendar to show.
        </Text>
      </View>
    );
  }

  const emptyText =
    tab === 'personal' && role === 'faculty'
      ? 'No events in clubs you coordinate or advise.'
      : tab === 'personal'
        ? 'You have no confirmed or pending registrations yet.'
        : tab === 'bookmarked'
          ? 'Bookmark events from the Events wheel to see them here.'
          : tab === 'responsibilities'
            ? 'You do not hold a club responsibility with scheduled events.'
            : tab === 'my_entries'
              ? 'No private entries yet. Tap + to add one.'
              : 'Nothing scheduled for this filter.';

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.primary} />}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <View>
            <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
              TIMETABLE · {tz}
            </Text>
            <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text, marginBottom: 14 }}>Calendar</Text>
          </View>
          {tab === 'my_entries' && (
            <TouchableOpacity onPress={() => openEditor()} style={[styles.addBtn, { backgroundColor: theme.primary }]}>
              <Ionicons name="add" size={20} color="#FFF" />
            </TouchableOpacity>
          )}
        </View>

        {offlineMode && (
          <Text style={{ color: theme.warning, fontWeight: '800', fontSize: 12, marginBottom: 8 }}>
            Offline mode — calendar data may be out of date.
          </Text>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 12 }}>
          {tabs.map((t) => {
            const active = tab === t.key;
            return (
              <TouchableOpacity
                key={t.key}
                onPress={() => setTab(t.key)}
                style={[
                  styles.tabChip,
                  { backgroundColor: active ? '#EF4444' : theme.card, borderColor: active ? '#EF4444' : theme.border },
                ]}
              >
                <Ionicons name={t.icon} size={14} color={active ? '#FFF' : theme.textMuted} />
                <Text style={{ color: active ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>{t.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {error && (
          <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={{ padding: 12, gap: 6 }} style={{ marginBottom: 10 }}>
            <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>{error}</Text>
            {stale && <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>Showing previously loaded results.</Text>}
            <TouchableOpacity onPress={load}>
              <Text style={{ color: theme.primary, fontWeight: '900' }}>Retry</Text>
            </TouchableOpacity>
          </LiquidGlassCard>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 18 }}>
          <TouchableOpacity
            onPress={() => setSelectedDayKey(null)}
            style={[styles.dayCell, { backgroundColor: selectedDayKey === null ? '#EF4444' : theme.card, borderColor: theme.border }]}
          >
            <Text style={{ fontSize: 10, fontWeight: '800', color: selectedDayKey === null ? '#FEE2E2' : theme.textMuted }}>ALL</Text>
            <Text style={{ fontSize: 16, fontWeight: '900', color: selectedDayKey === null ? '#FFF' : theme.text }}>
              {items.length}
            </Text>
          </TouchableOpacity>
          {days.map((d) => {
            const active = selectedDayKey === d.key;
            return (
              <TouchableOpacity
                key={d.key}
                onPress={() => setSelectedDayKey(active ? null : d.key)}
                style={[styles.dayCell, { backgroundColor: active ? '#EF4444' : theme.card, borderColor: theme.border }]}
              >
                <Text style={{ fontSize: 10, fontWeight: '800', color: active ? '#FEE2E2' : theme.textMuted }}>{d.weekday}</Text>
                <Text style={{ fontSize: 17, fontWeight: '900', color: active ? '#FFF' : theme.text }}>{d.dayNum}</Text>
                <View style={{ flexDirection: 'row', gap: 3, marginTop: 3 }}>
                  {Array.from({ length: Math.min(3, d.count) }).map((_, idx) => (
                    <View key={idx} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: active ? '#FFF' : '#EF4444' }} />
                  ))}
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {loading && items.length === 0 ? (
          <ActivityIndicator color={theme.primary} style={{ marginTop: 30 }} />
        ) : filtered.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={{ color: theme.textMuted, fontWeight: '700', textAlign: 'center' }}>{emptyText}</Text>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {filtered.map((item) => {
              const color = TYPE_COLOR[item.item_type] || '#EF4444';
              return (
                <TouchableOpacity
                  key={`${item.item_type}-${item.id}`}
                  onPress={() => onItemPress(item)}
                  style={[styles.agendaRow, { backgroundColor: theme.card, borderColor: theme.border }]}
                >
                  <View style={[styles.colorBar, { backgroundColor: color }]} />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 10.5, fontWeight: '900', color, flexShrink: 1 }} numberOfLines={1}>
                        {TYPE_BADGE[item.item_type]} · {item.club_name}
                      </Text>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>
                        {formatCollegeTime(item.start_at, tz)}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 15, fontWeight: '900', color: theme.text, marginTop: 3 }}>{item.title}</Text>
                    {item.venue ? <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>{item.venue}</Text> : null}
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      {item.od_eligible && <Text style={{ fontSize: 10.5, fontWeight: '900', color: theme.success }}>OD ELIGIBLE</Text>}
                      {item.reg_close_at && (
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: theme.warning }}>
                          Reg closes {formatCollegeTime(item.reg_close_at, tz)}
                        </Text>
                      )}
                    </View>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Modal visible={editorOpen} animationType="slide" transparent onRequestClose={() => setEditorOpen(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <ScrollView contentContainerStyle={{ gap: 10 }}>
              <Text style={{ color: theme.text, fontWeight: '900', fontSize: 17 }}>
                {editingId ? 'Edit private entry' : 'New private entry'}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                Private to you. This never publishes an event to students.
              </Text>
              <TextInput value={eTitle} onChangeText={setETitle} placeholder="Title" maxLength={200} placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={eDesc} onChangeText={setEDesc} placeholder="Description" maxLength={2000} multiline placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, minHeight: 60 }]} />
              <TextInput value={eLoc} onChangeText={setELoc} placeholder="Location (optional)" maxLength={200} placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={eCat} onChangeText={setECat} placeholder="Category (e.g. meeting)" maxLength={48} autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <DateTimeField label="Starts" valueIso={eStart} onChangeIso={setEStart} timeZone={tz} />
              <DateTimeField label="Ends" valueIso={eEnd} onChangeIso={setEEnd} timeZone={tz} />
              {eErr && <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>{eErr}</Text>}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity disabled={eBusy} onPress={() => setEditorOpen(false)} style={[styles.btn, { borderColor: theme.border, borderWidth: 1 }]}>
                  <Text style={{ color: theme.text, fontWeight: '800' }}>Cancel</Text>
                </TouchableOpacity>
                {editingId && (
                  <TouchableOpacity disabled={eBusy} onPress={deleteEntry} style={[styles.btn, { borderColor: theme.danger, borderWidth: 1 }]}>
                    <Text style={{ color: theme.danger, fontWeight: '800' }}>Delete</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity disabled={eBusy} onPress={saveEntry} style={[styles.btn, { backgroundColor: theme.primary, flex: 1.3 }]}>
                  {eBusy ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '900' }}>Save</Text>}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 50, paddingBottom: 110, maxWidth: 640, width: '100%', alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  tabChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  addBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  dayCell: { width: 56, height: 70, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center', shadowColor: '#020617', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.10, shadowRadius: 8, elevation: 3 },
  agendaRow: {
    flexDirection: 'row',
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
    padding: 13,
    gap: 12,
    alignItems: 'center',
    ...(Platform.OS === 'web'
      ? { shadowColor: '#020617', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.12, shadowRadius: 14 }
      : { elevation: 5 }),
  },
  colorBar: { width: 5, height: '100%', minHeight: 48, borderRadius: 4 },
  emptyCard: { borderRadius: 20, padding: 26, borderWidth: 1, alignItems: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.55)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', borderTopLeftRadius: 26, borderTopRightRadius: 26, borderWidth: 1, padding: 18 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  btn: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
