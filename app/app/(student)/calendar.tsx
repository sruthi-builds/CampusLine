import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestChipRow,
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
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  od_eligible: boolean;
  item_type?: 'event' | 'fest' | 'responsibility';
  reg_close_at?: string | null;
}

/** Clock Tower — lavender, soft lilac & midnight blue schedules and bells. */
export default function CalendarScreen() {
  const { user, accessToken } = useAuth();
  const isFaculty = user?.role === 'faculty_mgmt';
  const t = useDestination('calendar');
  const [scope, setScope] = useState<'personal' | 'bookmarked' | 'college' | 'fests' | 'responsibilities'>(
    isFaculty ? 'college' : 'personal'
  );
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
    <DestinationScreen
      theme="calendar"
      kicker="Clock Tower"
      title="Event Calendar"
      subtitle="Personal schedule and college-wide bells at a glance."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestPanel theme="calendar">
        <DestChipRow
          theme="calendar"
          options={
            isFaculty
              ? ['college', 'responsibilities', 'fests', 'bookmarked']
              : ['personal', 'bookmarked', 'college', 'fests', 'responsibilities']
          }
          value={scope}
          onSelect={(v) => setScope(v as typeof scope)}
        />
      </DestPanel>
      {error ? <DestBanner theme="calendar" tone="error" text={error} /> : null}
      {loading ? (
        <ActivityIndicator color={t.accent} style={{ marginTop: 24 }} />
      ) : Object.keys(grouped).length === 0 ? (
        <DestPanel theme="calendar">
          <Text style={{ color: t.textMuted, lineHeight: 20 }}>
            {scope === 'personal'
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
                  if (ev.item_type === 'fest') {
                    router.push('/(student)/fests');
                  } else {
                    router.push({ pathname: '/(student)/event/[eventId]', params: { eventId: ev.id } });
                  }
                }}
              >
                <DestPanel theme="calendar" style={styles.eventCard}>
                  <View
                    style={[
                      styles.accentBar,
                      {
                        backgroundColor:
                          ev.item_type === 'fest'
                            ? '#F59E0B'
                            : ev.item_type === 'responsibility'
                            ? t.accent
                            : ev.od_eligible
                            ? t.success
                            : t.accentSecondary,
                      },
                    ]}
                  />
                  <View style={{ flex: 1, gap: 4 }}>
                    <View style={styles.titleRow}>
                      <Text style={{ color: t.text, fontWeight: '800', fontSize: 15.5, flex: 1 }}>
                        {ev.title}
                      </Text>
                      {ev.item_type === 'fest' ? <DestBadge theme="calendar" label="Fest" tone="accent" /> : null}
                      {ev.item_type === 'responsibility' ? <DestBadge theme="calendar" label="Duty" tone="secondary" /> : null}
                      {ev.od_eligible ? <DestBadge theme="calendar" label="OD" tone="success" /> : null}
                    </View>
                    <Text style={{ color: t.accentSecondary, fontSize: 12.5, fontWeight: '600' }}>
                      {ev.club_name} · {ev.venue}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
                    </Text>
                    {ev.reg_close_at ? (
                      <Text style={{ color: t.accent, fontSize: 11.5, fontWeight: '700' }}>
                        Reg deadline: {formatTimestampInCollegeTz(ev.reg_close_at, user?.college?.timezone)}
                      </Text>
                    ) : null}
                  </View>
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
  dayHeader: {
    fontSize: 15,
    fontWeight: '900',
    letterSpacing: 0.8,
    marginTop: 6,
    textShadowColor: 'rgba(10,12,28,0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  eventCard: { flexDirection: 'row', padding: 13, gap: 11 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  accentBar: { width: 5, borderRadius: 4 },
});
