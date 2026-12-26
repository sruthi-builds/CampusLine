import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton } from '@/components/UI';
import { FerrisWheel } from '@/components/events/FerrisWheel';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice, type EventItem } from '@/types/events';

type TimeFilter = 'all' | 'today' | 'this_week' | 'later';

export default function EventsScreen() {
  const { clubId } = useLocalSearchParams<{ clubId?: string }>();
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [events, setEvents] = useState<EventItem[]>([]);
  const [query, setQuery] = useState('');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [viewMode, setViewMode] = useState<'wheel' | 'list'>('wheel');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!accessToken) return;
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams({ time_filter: timeFilter });
      if (query.trim()) p.set('q', query.trim());
      if (clubId) p.set('club_id', clubId);
      if (bookmarkedOnly) p.set('bookmarked_only', 'true');
      const rows = await apiRequest<EventItem[]>(`/events?${p.toString()}`, { token: accessToken });
      setEvents(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load events.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken, bookmarkedOnly, clubId, query, timeFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEvent = (ev: EventItem) => {
    router.push({ pathname: '/(student)/event/[eventId]', params: { eventId: ev.id } });
  };

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load({ silent: true });
            }}
            tintColor={palette.primary}
          />
        }
      >
        <View style={styles.inner}>
          <View style={styles.rowBetween}>
            <Text style={[styles.heading, { color: palette.text }]}>
              {clubId ? 'Club Events' : 'Campus Events Wheel'}
            </Text>
            <Pressable
              onPress={() => router.push('/(student)/wallet')}
              style={[styles.pill, { backgroundColor: palette.surface, borderColor: palette.primary }]}
            >
              <Text style={{ color: palette.primary, fontWeight: '800', fontSize: 12 }}>Wallet</Text>
            </Pressable>
          </View>

          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search events, venues, clubs…"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text }]}
          />

          <View style={styles.rowWrap}>
            {(['all', 'today', 'this_week', 'later'] as const).map((t) => (
              <Pressable
                key={t}
                onPress={() => setTimeFilter(t)}
                style={[styles.pill, { backgroundColor: timeFilter === t ? palette.primary : palette.surface, borderColor: timeFilter === t ? palette.primary : palette.border }]}
              >
                <Text style={{ color: timeFilter === t ? palette.primaryText : palette.text, fontSize: 12, fontWeight: '700' }}>
                  {t === 'all' ? 'All' : t === 'today' ? 'Today' : t === 'this_week' ? 'This Week' : 'Later'}
                </Text>
              </Pressable>
            ))}
            <Pressable
              onPress={() => setBookmarkedOnly((v) => !v)}
              style={[styles.pill, { backgroundColor: bookmarkedOnly ? palette.accent : palette.surface, borderColor: bookmarkedOnly ? palette.accent : palette.border }]}
            >
              <Text style={{ color: bookmarkedOnly ? '#FFFFFF' : palette.text, fontSize: 12, fontWeight: '700' }}>
                ★ Saved
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setViewMode((v) => (v === 'wheel' ? 'list' : 'wheel'))}
              style={[styles.pill, { backgroundColor: palette.surface, borderColor: palette.border }]}
            >
              <Text style={{ color: palette.text, fontSize: 12, fontWeight: '700' }}>
                {viewMode === 'wheel' ? 'List View' : 'Wheel View'}
              </Text>
            </Pressable>
          </View>

          {error ? <Banner tone="error" text={error} /> : null}

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : events.length === 0 ? (
            <Card>
              <Text style={{ color: palette.text, fontWeight: '700' }}>No events on the wheel</Text>
              <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                Try clearing your filters or check back once clubs publish upcoming events.
              </Text>
              <PrimaryButton title="Reset Filters" variant="secondary" onPress={() => { setQuery(''); setTimeFilter('all'); setBookmarkedOnly(false); }} />
            </Card>
          ) : viewMode === 'wheel' ? (
            <FerrisWheel events={events} onSelectEvent={openEvent} />
          ) : null}

          {events.length > 0 ? (
            events.map((ev) => (
              <Pressable key={ev.id} onPress={() => openEvent(ev)}>
                <Card>
                  <View style={styles.rowBetween}>
                    <Text style={{ color: palette.text, fontWeight: '800', fontSize: 15.5, flex: 1 }}>{ev.title}</Text>
                    <Text style={{ color: ev.price_paise === 0 ? palette.success : palette.primary, fontWeight: '800', fontSize: 12.5 }}>
                      {formatPrice(ev.price_paise, ev.currency)}
                    </Text>
                  </View>
                  <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                    {ev.club_name || 'Club'} · {ev.venue} · {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
                  </Text>
                  <Text style={{ color: ev.my_registration_status === 'confirmed' ? palette.success : palette.textMuted, fontSize: 12, fontWeight: '700' }}>
                    {ev.my_registration_status ? `Status: ${ev.my_registration_status}` : `${ev.seats_remaining}/${ev.capacity} seats left`}
                    {ev.od_eligible ? ' · OD Eligible' : ''}
                    {ev.is_bookmarked ? ' · ★ Saved' : ''}
                  </Text>
                </Card>
              </Pressable>
            ))
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 14, paddingBottom: 38 },
  inner: { width: '100%', maxWidth: 740, alignSelf: 'center', gap: 12 },
  heading: { fontSize: 20, fontWeight: '800' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  center: { paddingVertical: 30, alignItems: 'center' },
});
