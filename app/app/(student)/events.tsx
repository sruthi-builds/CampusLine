import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ImageBackground,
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

const LONDON_BG = require('../../assets/events/london_eye_bg.jpg');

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

  const resetFilters = () => {
    setQuery('');
    setTimeFilter('all');
    setBookmarkedOnly(false);
  };

  const isWheel = viewMode === 'wheel';

  const controls = (
    <View style={styles.controls}>
      <View style={styles.rowBetween}>
        <Text style={[styles.heading, { color: isWheel ? '#FFFFFF' : palette.text }]}>
          {clubId ? 'Club Events' : 'Events Wheel'}
        </Text>
        <View style={styles.topActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh events"
            onPress={() => {
              setRefreshing(true);
              void load({ silent: true });
            }}
            style={[
              styles.pill,
              isWheel ? styles.glassPill : { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <Text style={{ color: isWheel ? '#F3E8FF' : palette.text, fontWeight: '800', fontSize: 12 }}>
              ↻
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open Ticket Wallet"
            onPress={() => router.push('/(student)/wallet')}
            style={[
              styles.pill,
              isWheel
                ? { backgroundColor: 'rgba(245,158,11,0.22)', borderColor: '#FBBF24' }
                : { backgroundColor: palette.surface, borderColor: palette.primary },
            ]}
          >
            <Text style={{ color: isWheel ? '#FDE68A' : palette.primary, fontWeight: '800', fontSize: 12 }}>
              Wallet
            </Text>
          </Pressable>
        </View>
      </View>

      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search events, venues, clubs…"
        placeholderTextColor={isWheel ? 'rgba(226,232,240,0.72)' : palette.textMuted}
        style={[
          styles.input,
          isWheel
            ? { backgroundColor: 'rgba(10, 14, 34, 0.56)', borderColor: 'rgba(216,180,254,0.34)', color: '#FFFFFF' }
            : { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text },
        ]}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterStrip}>
        {(['all', 'today', 'this_week', 'later'] as const).map((t) => {
          const active = timeFilter === t;
          return (
            <Pressable
              key={t}
              onPress={() => setTimeFilter(t)}
              style={[
                styles.pill,
                active
                  ? { backgroundColor: isWheel ? '#F59E0B' : palette.primary, borderColor: isWheel ? '#F59E0B' : palette.primary }
                  : isWheel
                  ? styles.glassPill
                  : { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
            >
              <Text
                style={{
                  color: active ? (isWheel ? '#0F172A' : palette.primaryText) : isWheel ? '#F1F5F9' : palette.text,
                  fontSize: 11.5,
                  fontWeight: '800',
                }}
              >
                {t === 'all' ? 'All' : t === 'today' ? 'Today' : t === 'this_week' ? 'This Week' : 'Later'}
              </Text>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => setBookmarkedOnly((v) => !v)}
          style={[
            styles.pill,
            bookmarkedOnly
              ? { backgroundColor: '#9333EA', borderColor: '#C084FC' }
              : isWheel
              ? styles.glassPill
              : { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <Text style={{ color: bookmarkedOnly || isWheel ? '#FFFFFF' : palette.text, fontSize: 11.5, fontWeight: '800' }}>
            ★ Saved
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setViewMode((v) => (v === 'wheel' ? 'list' : 'wheel'))}
          style={[
            styles.pill,
            isWheel ? styles.glassPill : { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <Text style={{ color: isWheel ? '#FDE68A' : palette.text, fontSize: 11.5, fontWeight: '800' }}>
            {isWheel ? 'List View' : 'Wheel View'}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );

  // Full-bleed photorealistic London riverside twilight scene in Wheel View.
  if (isWheel) {
    return (
      <ImageBackground source={LONDON_BG} style={styles.bgFull} resizeMode="cover">
        {/* Soft cinematic vignette scrim improving control & wheel legibility without flattening the sky */}
        <View style={styles.scrim}>
          <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safe}>
            <View style={styles.wheelPage}>
              {controls}
              {error ? <Banner tone="error" text={error} /> : null}
              {loading ? (
                <View style={styles.centerWheel}>
                  <ActivityIndicator size="large" color="#FBBF24" />
                  <Text style={styles.loadingText}>Loading riverside events…</Text>
                </View>
              ) : events.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyTitle}>No events on the wheel</Text>
                  <Text style={styles.emptyDesc}>
                    Try clearing your filters or check back once clubs publish upcoming events.
                  </Text>
                  <PrimaryButton title="Reset Filters" variant="secondary" onPress={resetFilters} />
                </View>
              ) : (
                <FerrisWheel
                  events={events}
                  timezone={user?.college?.timezone}
                  onSelectEvent={openEvent}
                />
              )}
            </View>
          </SafeAreaView>
        </View>
      </ImageBackground>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={styles.listContent}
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
          {controls}
          {error ? <Banner tone="error" text={error} /> : null}
          {loading ? (
            <View style={styles.centerList}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : events.length === 0 ? (
            <Card>
              <Text style={{ color: palette.text, fontWeight: '700' }}>No matching events</Text>
              <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                Try clearing your filters or check back once clubs publish upcoming events.
              </Text>
              <PrimaryButton title="Reset Filters" variant="secondary" onPress={resetFilters} />
            </Card>
          ) : (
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
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  bgFull: { flex: 1, width: '100%', height: '100%', backgroundColor: '#070B1E' },
  scrim: { flex: 1, backgroundColor: 'rgba(7, 11, 30, 0.22)' },
  safe: { flex: 1 },
  wheelPage: {
    flex: 1,
    width: '100%',
    maxWidth: 740,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 8,
  },
  listContent: { padding: 14, paddingBottom: 38 },
  inner: { width: '100%', maxWidth: 740, alignSelf: 'center', gap: 12 },
  controls: { gap: 7 },
  heading: {
    fontSize: 19,
    fontWeight: '900',
    letterSpacing: 0.2,
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterStrip: { gap: 6, paddingVertical: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13.5 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5.5 },
  glassPill: { backgroundColor: 'rgba(10, 14, 34, 0.58)', borderColor: 'rgba(216, 180, 254, 0.36)' },
  centerWheel: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10 },
  loadingText: { color: '#F3E8FF', fontSize: 13, fontWeight: '700' },
  centerList: { paddingVertical: 30, alignItems: 'center' },
  emptyCard: {
    backgroundColor: 'rgba(10, 14, 34, 0.84)',
    borderColor: 'rgba(216,180,254,0.4)',
    borderWidth: 1,
    borderRadius: 18,
    padding: 18,
    gap: 10,
    marginTop: 24,
  },
  emptyTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
  emptyDesc: { color: '#CBD5E1', fontSize: 13, lineHeight: 19 },
});
