import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, ChipRow, Screen } from '@/components/UI';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface CalendarEvent {
  id: string;
  title: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  od_eligible: boolean;
}

export default function CalendarScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();
  const [scope, setScope] = useState<'personal' | 'college'>('personal');
  const [items, setItems] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      setItems(await apiRequest<CalendarEvent[]>(`/calendar?scope=${scope}`, { token: accessToken }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load calendar.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = items.reduce<Record<string, CalendarEvent[]>>((acc, ev) => {
    const day = ev.start_at.slice(0, 10);
    acc[day] = [...(acc[day] || []), ev];
    return acc;
  }, {});

  return (
    <Screen>
      <Text style={[styles.heading, { color: palette.text }]}>Event Calendar</Text>
      <ChipRow
        options={['personal', 'college']}
        value={scope}
        onSelect={(v) => setScope(v as 'personal' | 'college')}
      />
      {error ? <Banner tone="error" text={error} /> : null}
      {loading ? (
        <ActivityIndicator color={palette.primary} style={{ marginTop: 24 }} />
      ) : Object.keys(grouped).length === 0 ? (
        <Card>
          <Text style={{ color: palette.textMuted }}>
            {scope === 'personal'
              ? 'No registered events yet. Switch to College view or explore the Events Ferris Wheel.'
              : 'No upcoming college events scheduled yet.'}
          </Text>
        </Card>
      ) : (
        Object.entries(grouped).map(([day, events]) => (
          <View key={day} style={{ gap: 8 }}>
            <Text style={[styles.dayHeader, { color: palette.primary }]}>{day}</Text>
            {events.map((ev) => (
              <Pressable
                key={ev.id}
                onPress={() => router.push({ pathname: '/(student)/event/[eventId]', params: { eventId: ev.id } })}
                style={[styles.eventCard, { backgroundColor: palette.surface, borderColor: palette.border }]}
              >
                <View style={[styles.accentBar, { backgroundColor: ev.od_eligible ? palette.success : palette.primary }]} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: palette.text, fontWeight: '800', fontSize: 15 }}>{ev.title}</Text>
                  <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                    {ev.club_name} · {ev.venue}
                  </Text>
                  <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                    {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
                    {ev.od_eligible ? ' · OD Eligible' : ''}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 22, fontWeight: '900' },
  dayHeader: { fontSize: 13, fontWeight: '900', letterSpacing: 0.8, marginTop: 6 },
  eventCard: { flexDirection: 'row', borderRadius: 14, borderWidth: 1, padding: 12, gap: 10 },
  accentBar: { width: 5, borderRadius: 4 },
});
