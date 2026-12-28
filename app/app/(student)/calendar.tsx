import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestInput,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  location?: string;
  category?: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  od_eligible: boolean;
  item_type?: 'event' | 'fest' | 'responsibility' | 'admin_entry';
  reg_close_at?: string | null;
}

type CalScope = 'entries' | 'personal' | 'bookmarked' | 'college' | 'fests' | 'responsibilities';

/** Clock Tower — lavender, soft lilac & midnight blue schedules and bells. */
export default function CalendarScreen() {
  const { user, accessToken } = useAuth();
  const isCollegeAdmin = user?.role === 'college_admin';
  const isFaculty = user?.role === 'faculty' || isCollegeAdmin;
  const t = useDestination('calendar');
  const [scope, setScope] = useState<CalScope>(
    isCollegeAdmin ? 'entries' : isFaculty ? 'college' : 'personal'
  );
  const [items, setItems] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Flexible College Admin calendar entry form (never publishes student events)
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [entryTitle, setEntryTitle] = useState('');
  const [entryDesc, setEntryDesc] = useState('');
  const [entryLoc, setEntryLoc] = useState('');
  const [entryCat, setEntryCat] = useState('general');
  const [entryDate, setEntryDate] = useState('');
  const [entryStartTime, setEntryStartTime] = useState('');
  const [entryEndTime, setEntryEndTime] = useState('');

  const resetForm = () => {
    setEditingId(null);
    setEntryTitle('');
    setEntryDesc('');
    setEntryLoc('');
    setEntryCat('general');
    setEntryDate('');
    setEntryStartTime('');
    setEntryEndTime('');
    setShowForm(false);
  };

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      if (scope === 'entries' && isCollegeAdmin) {
        setItems(await apiRequest<CalendarEvent[]>('/admin/calendar', { token: accessToken }));
      } else {
        setItems(await apiRequest<CalendarEvent[]>(`/calendar?scope=${scope}`, { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load calendar.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, isCollegeAdmin, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const toIso = (dateStr: string, timeStr: string): string | null => {
    const d = dateStr.trim();
    const tm = timeStr.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(tm)) return null;
    const dt = new Date(`${d}T${tm}:00`);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toISOString();
  };

  const saveEntry = async () => {
    if (!accessToken || saving) return;
    setError(null);
    setFeedback(null);
    if (!entryTitle.trim()) {
      setError('Enter a title for the calendar entry.');
      return;
    }
    const startIso = toIso(entryDate, entryStartTime);
    const endIso = toIso(entryDate, entryEndTime);
    if (!startIso || !endIso) {
      setError('Use YYYY-MM-DD for date and HH:MM (24-hour) for start and end times.');
      return;
    }
    if (new Date(endIso) < new Date(startIso)) {
      setError('End time must be on or after start time.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: entryTitle.trim(),
        description: entryDesc.trim(),
        location: entryLoc.trim() || null,
        category: entryCat.trim() || 'general',
        start_at: startIso,
        end_at: endIso,
      };
      if (editingId) {
        await apiRequest(`/admin/calendar/${editingId}`, {
          method: 'PATCH',
          token: accessToken,
          body: JSON.stringify(payload),
        });
        setFeedback('Calendar entry updated.');
      } else {
        await apiRequest('/admin/calendar', {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify(payload),
        });
        setFeedback('Calendar entry added (private — not published as a student event).');
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save calendar entry.');
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (ev: CalendarEvent) => {
    const start = new Date(ev.start_at);
    const end = new Date(ev.end_at);
    const pad = (n: number) => String(n).padStart(2, '0');
    setEditingId(ev.id);
    setEntryTitle(ev.title);
    setEntryDesc(ev.description || '');
    setEntryLoc(ev.location || ev.venue || '');
    setEntryCat(ev.category || 'general');
    setEntryDate(`${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`);
    setEntryStartTime(`${pad(start.getHours())}:${pad(start.getMinutes())}`);
    setEntryEndTime(`${pad(end.getHours())}:${pad(end.getMinutes())}`);
    setShowForm(true);
  };

  const deleteEntry = async (id: string) => {
    if (!accessToken) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/admin/calendar/${id}`, { method: 'DELETE', token: accessToken });
      setFeedback('Calendar entry deleted.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete calendar entry.');
    }
  };

  const grouped = items.reduce<Record<string, CalendarEvent[]>>((acc, ev) => {
    const day = ev.start_at.slice(0, 10);
    acc[day] = [...(acc[day] || []), ev];
    return acc;
  }, {});

  const scopeOptions: CalScope[] = isCollegeAdmin
    ? ['entries', 'college', 'fests', 'responsibilities']
    : isFaculty
    ? ['college', 'responsibilities', 'fests', 'bookmarked']
    : ['personal', 'bookmarked', 'college', 'fests', 'responsibilities'];

  return (
    <DestinationScreen
      theme="calendar"
      kicker="Clock Tower"
      title={isCollegeAdmin ? 'Administrator Calendar' : 'Event Calendar'}
      subtitle={
        isCollegeAdmin
          ? 'Add any personal or institutional schedule entry alongside published college events and fests.'
          : 'Personal schedule and college-wide bells at a glance.'
      }
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestPanel theme="calendar">
        <DestChipRow
          theme="calendar"
          options={scopeOptions}
          value={scope}
          onSelect={(v) => {
            setScope(v as CalScope);
            setShowForm(false);
          }}
        />
        {isCollegeAdmin && scope === 'entries' ? (
          <DestButton
            theme="calendar"
            title={showForm ? 'Close Entry Form' : '+ Add Calendar Entry'}
            variant={showForm ? 'secondary' : 'primary'}
            onPress={() => {
              if (showForm) resetForm();
              else setShowForm(true);
            }}
          />
        ) : null}
      </DestPanel>

      {error ? <DestBanner theme="calendar" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="calendar" tone="success" text={feedback} /> : null}

      {isCollegeAdmin && scope === 'entries' && showForm ? (
        <DestPanel theme="calendar">
          <Text style={[styles.eventTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            {editingId ? 'Edit Calendar Entry' : 'New General Calendar Entry'}
          </Text>
          <DestBanner
            theme="calendar"
            tone="info"
            text="Entries added here stay in your administrator calendar and are never published to students."
          />
          <DestInput theme="calendar" label="Title *" value={entryTitle} onChangeText={setEntryTitle} placeholder="Meeting, deadline, reminder, inspection..." />
          <DestInput theme="calendar" label="Description" value={entryDesc} onChangeText={setEntryDesc} multiline placeholder="Notes or agenda" />
          <DestInput theme="calendar" label="Location" value={entryLoc} onChangeText={setEntryLoc} placeholder="Room, building, or online link" />
          <DestInput theme="calendar" label="Category" value={entryCat} onChangeText={setEntryCat} autoCapitalize="none" placeholder="general, meeting, deadline, audit..." />
          <DestInput theme="calendar" label="Date (YYYY-MM-DD) *" value={entryDate} onChangeText={setEntryDate} autoCapitalize="none" placeholder="2026-12-30" />
          <DestInput theme="calendar" label="Start Time (HH:MM) *" value={entryStartTime} onChangeText={setEntryStartTime} autoCapitalize="none" placeholder="10:00" />
          <DestInput theme="calendar" label="End Time (HH:MM) *" value={entryEndTime} onChangeText={setEntryEndTime} autoCapitalize="none" placeholder="11:00" />
          <DestButton theme="calendar" title={editingId ? 'Save Changes' : 'Save Entry'} loading={saving} onPress={() => void saveEntry()} />
        </DestPanel>
      ) : null}

      {loading ? (
        <ActivityIndicator color={t.accent} style={{ marginTop: 24 }} />
      ) : Object.keys(grouped).length === 0 ? (
        <DestPanel theme="calendar">
          <Text style={{ color: t.textMuted, lineHeight: 20 }}>
            {scope === 'entries'
              ? 'No custom calendar entries yet. Tap "+ Add Calendar Entry" to schedule any meeting, reminder, or deadline.'
              : scope === 'personal'
              ? 'No registered events yet. Switch to Bookmarked, Fests, or College view.'
              : scope === 'bookmarked'
              ? 'No bookmarked events yet. Bookmark events from the Ferris Wheel.'
              : scope === 'fests'
              ? 'No college fests scheduled yet.'
              : scope === 'responsibilities'
              ? 'No events under clubs you coordinate yet.'
              : 'No upcoming college events or fests scheduled yet.'}
          </Text>
        </DestPanel>
      ) : (
        Object.entries(grouped).map(([day, events]) => (
          <View key={day} style={{ gap: 8 }}>
            <Text style={[styles.dayHeader, { color: t.accent, fontFamily: SERIF_FONT }]}>
              {day}
            </Text>
            {events.map((ev) => (
              <Pressable
                key={`${ev.item_type || 'event'}-${ev.id}`}
                onPress={() => {
                  if (ev.item_type === 'admin_entry') return;
                  if (ev.item_type === 'fest') {
                    router.push('/(student)/fests');
                  } else {
                    router.push({ pathname: '/(student)/event/[eventId]', params: { eventId: ev.id } });
                  }
                }}
              >
                <DestPanel theme="calendar" style={styles.eventCard}>
                  <View style={styles.rowBetween}>
                    <Text style={[styles.eventTitle, { color: t.text }]} numberOfLines={2}>
                      {ev.title}
                    </Text>
                    {ev.item_type === 'admin_entry' ? (
                      <DestBadge theme="calendar" label={ev.category || 'Entry'} tone="accent" />
                    ) : ev.od_eligible ? (
                      <DestBadge theme="calendar" label="OD" tone="success" />
                    ) : null}
                  </View>
                  <Text style={{ color: t.accent, fontSize: 12.5, fontWeight: '700' }}>
                    {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)} ·{' '}
                    {ev.location || ev.venue || 'No location'}
                  </Text>
                  {ev.description ? (
                    <Text style={{ color: t.text, fontSize: 12.5 }}>{ev.description}</Text>
                  ) : null}
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {ev.item_type === 'admin_entry' ? 'Private Admin Entry' : ev.club_name}
                  </Text>
                  {ev.item_type === 'admin_entry' && isCollegeAdmin ? (
                    <View style={styles.actionsRow}>
                      <DestButton theme="calendar" title="Edit" variant="secondary" onPress={() => beginEdit(ev)} />
                      <DestButton theme="calendar" title="Delete" variant="danger" onPress={() => void deleteEntry(ev.id)} />
                    </View>
                  ) : null}
                </DestPanel>
              </Pressable>
            ))}
          </View>
        ))
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  dayHeader: { fontSize: 17, fontWeight: '900', marginTop: 6 },
  eventCard: { gap: 4 },
  eventTitle: { fontSize: 15.5, fontWeight: '800', flex: 1 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  actionsRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
});
