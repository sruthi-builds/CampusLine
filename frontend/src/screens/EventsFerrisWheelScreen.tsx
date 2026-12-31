import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Modal,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, formatRupees, getUserTimezone } from '../api/http';
import { eventsApi } from '../api/services/eventsApi';
import type { EventOut, EventTimeFilter } from '../api/types';
import { SpatialAudio } from '../audio/spatialAudio';
import { LiquidGlassCard, LiquidGlassPill } from '../components/LiquidGlass';
import { LondonEye3DView } from '../components/art/LondonEye3DView';
import type { LondonEyeSharedState } from '../graphics3d/scenes/LondonEyeScene';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  clubFilter: { id: string; name: string } | null;
  onClearClubFilter: () => void;
  onOpenEvent: (eventId: string) => void;
  onOpenFests: () => void;
  onOpenNotifications: () => void;
  onOpenCreateEvent?: () => void;
  onOpenScannerDuty?: () => void;
  unreadCount?: number;
  paused?: boolean;
  podOpen?: boolean;
  refreshTick: number;
}

const CATEGORIES = ['All', 'General', 'Tech', 'Cultural', 'Games', 'Sports', 'Workshop', 'Others'];

const BADGE_COLORS: Record<string, string> = {
  Registered: '#10B981',
  'Filling fast': '#F97316',
  Waitlisted: '#8B5CF6',
  'Offer Ready': '#10B981',
  Bookmarked: '#F59E0B',
  'Sold out': '#D97706',
  'Payment pending': '#7C3AED',
  Waitlist: '#8B5CF6',
};

const TIME_ARC_PRESETS = [
  { label: '08:30', hour: 8.5, icon: 'partly-sunny-outline' as const, name: 'Morning' },
  { label: '14:30', hour: 14.5, icon: 'sunny-outline' as const, name: 'Afternoon' },
  { label: '18:45', hour: 18.75, icon: 'cloudy-night-outline' as const, name: 'Dusk' },
  { label: '22:00', hour: 22.0, icon: 'moon-outline' as const, name: 'Night' },
];

function derivePodBadge(ev: EventOut): string | null {
  if (ev.my_registration_status === 'confirmed') return 'Registered';
  if (ev.my_registration_status === 'pending_payment') return 'Payment pending';
  if (ev.my_registration_status === 'waitlist_offered') return 'Offer Ready';
  if (ev.my_registration_status === 'waitlisted') return 'Waitlisted';
  if (ev.seats_remaining <= 0) {
    return ev.waitlist_enabled ? 'Waitlist' : 'Sold out';
  }
  if (ev.capacity > 0 && ev.seats_remaining / ev.capacity <= 0.2) {
    return 'Filling fast';
  }
  if (ev.is_bookmarked) return 'Bookmarked';
  return null;
}

/**
 * Full 3D London Eye Edge-On Interactive Capsule Discovery World — Backend V1 Native.
 * Preserves 100% of the real-time Silver Morning / Champagne-Gold Night 3D London Eye,
 * Sun Arc, GPU Drone Show, Pod Dive zoom, and Liquid Glass HUD.
 */
export const EventsFerrisWheelScreen: React.FC<Props> = ({
  clubFilter,
  onClearClubFilter,
  onOpenEvent,
  onOpenFests,
  onOpenNotifications,
  onOpenCreateEvent,
  onOpenScannerDuty,
  unreadCount = 0,
  paused = false,
  podOpen = false,
  refreshTick,
}) => {
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();
  const { responsibilities, domainTicks } = useSync();
  const tz = getUserTimezone(user);

  const [rawEvents, setRawEvents] = useState<EventOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [listMode, setListMode] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [showTimeArc, setShowTimeArc] = useState(false);
  const [timeHour, setTimeHour] = useState<number | null>(null);

  // Filters (Backend V1 server params + secondary client filters)
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const [timeFilter, setTimeFilter] = useState<EventTimeFilter>('all');
  const [category, setCategory] = useState<string>('All');
  const [partType, setPartType] = useState<'individual' | 'team' | null>(null);
  const [priceFilter, setPriceFilter] = useState<'free' | 'paid' | null>(null);
  const [availFilter, setAvailFilter] = useState<'open' | 'filling_fast' | 'waitlist' | null>(null);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);

  const [activeIdx, setActiveIdx] = useState(0);
  const animVal = useRef(new Animated.Value(0)).current;
  const zoomScale = useRef(new Animated.Value(1)).current;
  const chromeOpacity = useRef(new Animated.Value(1)).current;
  const lastSnappedRef = useRef(0);
  const searchCtrl = useLatestAsyncController();

  const sceneStateRef = useRef<LondonEyeSharedState>({
    wheelPos: 0,
    eventCount: 0,
    emptyMode: false,
    zoomProgress: 0,
    activeAccentHex: '#FBBF24',
    timeOfDayHour: null,
    activeOccupancyRatio: 0,
    nextDeadlineDateIso: null,
    droneShowKey: 0,
  });

  const canCreateEvents = Boolean(
    onOpenCreateEvent &&
      (responsibilities?.can_manage_any_events || user?.role === 'college_admin')
  );
  const canScanQr = Boolean(
    onOpenScannerDuty &&
      user?.role !== 'college_admin' &&
      responsibilities?.can_scan_any_events
  );

  const setSpinningChrome = useCallback(
    (spinning: boolean) => {
      Animated.timing(chromeOpacity, {
        toValue: spinning ? 0.32 : 1.0,
        duration: spinning ? 140 : 220,
        useNativeDriver: true,
      }).start();
    },
    [chromeOpacity]
  );

  // Secondary client filters layered cleanly on Backend V1 results
  const events = useMemo(() => {
    return rawEvents.filter((ev) => {
      if (partType === 'team' && !ev.is_team_event) return false;
      if (partType === 'individual' && ev.is_team_event) return false;
      if (priceFilter === 'free' && ev.price_paise > 0) return false;
      if (priceFilter === 'paid' && ev.price_paise <= 0) return false;
      if (availFilter === 'open' && ev.seats_remaining <= 0) return false;
      if (availFilter === 'filling_fast') {
        if (ev.seats_remaining <= 0 || ev.capacity <= 0 || ev.seats_remaining / ev.capacity > 0.25) {
          return false;
        }
      }
      if (availFilter === 'waitlist' && !(ev.seats_remaining <= 0 && ev.waitlist_enabled)) return false;
      return true;
    });
  }, [rawEvents, partType, priceFilter, availFilter]);

  useEffect(() => {
    const sub = animVal.addListener(({ value }) => {
      sceneStateRef.current.wheelPos = value;
      const nearest = Math.max(
        0,
        Math.min(Math.max(sceneStateRef.current.eventCount - 1, 0), Math.round(value))
      );
      if (nearest !== lastSnappedRef.current) {
        lastSnappedRef.current = nearest;
        setActiveIdx(nearest);
        SpatialAudio.playCapsuleSnap();
        if (Platform.OS !== 'web') {
          Haptics.selectionAsync().catch(() => {});
        }
      }
    });
    return () => animVal.removeListener(sub);
  }, [animVal]);

  const spinToIndex = useCallback(
    (targetIdx: number, brisk = false) => {
      if (events.length === 0) return;
      const clamped = Math.max(0, Math.min(events.length - 1, targetIdx));
      if (brisk) {
        Animated.sequence([
          Animated.timing(animVal, { toValue: clamped + 1.6, duration: 240, useNativeDriver: false }),
          Animated.spring(animVal, { toValue: clamped, friction: 8, tension: 62, useNativeDriver: false }),
        ]).start();
      } else {
        Animated.spring(animVal, { toValue: clamped, friction: 8.2, tension: 68, useNativeDriver: false }).start();
      }
    },
    [animVal, events.length]
  );

  const fetchEvents = useCallback(
    async (withBriskSpin = false) => {
      const { signal, isLatest } = searchCtrl.next();
      setLoading(true);
      setFetchError(null);
      try {
        const rows = await eventsApi.listEvents(
          {
            q: debouncedSearch,
            club_id: clubFilter?.id || null,
            category: category !== 'All' ? category : null,
            time_filter: timeFilter,
            bookmarked_only: bookmarkedOnly,
          },
          signal
        );
        if (!isLatest()) return;
        setRawEvents(rows);
        const nextDead = rows.find((r) => r.reg_close_at || r.start_at);
        sceneStateRef.current.nextDeadlineDateIso = nextDead?.reg_close_at || nextDead?.start_at || null;
        if (rows.length > 0) {
          animVal.setValue(0);
          sceneStateRef.current.wheelPos = 0;
          lastSnappedRef.current = 0;
          setActiveIdx(0);
          if (withBriskSpin) {
            Animated.sequence([
              Animated.timing(animVal, { toValue: Math.min(rows.length - 1, 1.8), duration: 220, useNativeDriver: false }),
              Animated.spring(animVal, { toValue: 0, friction: 8, tension: 64, useNativeDriver: false }),
            ]).start();
          }
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || !isLatest()) return;
        setRawEvents([]);
        setFetchError(err?.message || 'Unable to load campus events right now.');
      } finally {
        if (isLatest()) setLoading(false);
      }
    },
    [debouncedSearch, category, clubFilter?.id, timeFilter, bookmarkedOnly, animVal]
  );

  useEffect(() => {
    void fetchEvents(false);
  }, [fetchEvents, refreshTick, domainTicks.events]);

  // Keep activeIdx clamped when secondary client filters narrow the event list
  useEffect(() => {
    if (activeIdx >= events.length && events.length > 0) {
      setActiveIdx(0);
      animVal.setValue(0);
      sceneStateRef.current.wheelPos = 0;
      lastSnappedRef.current = 0;
    }
  }, [events.length, activeIdx, animVal]);

  const currentEvent = events[activeIdx] || null;
  const resolvedBadge = useMemo(() => (currentEvent ? derivePodBadge(currentEvent) : null), [currentEvent]);

  useEffect(() => {
    sceneStateRef.current.eventCount = events.length;
    sceneStateRef.current.emptyMode = !loading && events.length === 0;
    const badgeHex = resolvedBadge ? BADGE_COLORS[resolvedBadge] : null;
    sceneStateRef.current.activeAccentHex =
      badgeHex || currentEvent?.accent_color || (theme.isDark ? '#FBBF24' : '#0EA5E9');
    const cap = Math.max(currentEvent?.capacity || 0, 1);
    const taken = Math.max(0, currentEvent?.seats_taken ?? 0);
    sceneStateRef.current.activeOccupancyRatio = Math.min(1, taken / cap);
  }, [events.length, loading, currentEvent, resolvedBadge, theme.isDark]);

  useEffect(() => {
    sceneStateRef.current.timeOfDayHour = timeHour;
  }, [timeHour]);

  // §11 Open Pod Glass Vantage: keep 3D camera gliding smoothly into the focal pod skyline vantage while open!
  useEffect(() => {
    sceneStateRef.current.zoomProgress = podOpen ? 1 : 0;
  }, [podOpen]);

  const dragStartPos = useRef(0);
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderGrant: () => {
          setSpinningChrome(true);
          animVal.stopAnimation((val) => {
            dragStartPos.current = val;
          });
        },
        onPanResponderMove: (_, g) => {
          if (events.length <= 1) return;
          const raw = dragStartPos.current - g.dy / 140;
          const maxIdx = events.length - 1;
          let next = raw;
          if (raw < 0) next = raw * 0.28;
          else if (raw > maxIdx) next = maxIdx + (raw - maxIdx) * 0.28;
          animVal.setValue(Math.max(-0.42, Math.min(maxIdx + 0.42, next)));
        },
        onPanResponderRelease: (_, g) => {
          setSpinningChrome(false);
          if (events.length === 0) return;
          const projected = sceneStateRef.current.wheelPos - g.vy * 0.46;
          const snapIdx = Math.max(0, Math.min(events.length - 1, Math.round(projected)));
          Animated.spring(animVal, {
            toValue: snapIdx,
            velocity: -g.vy * 1.35,
            friction: 8.2,
            tension: 66,
            useNativeDriver: false,
          }).start();
        },
        onPanResponderTerminate: () => setSpinningChrome(false),
      }),
    [animVal, events.length, setSpinningChrome]
  );

  const toggleBookmark = async (ev: EventOut) => {
    try {
      if (ev.is_bookmarked) {
        await eventsApi.unbookmarkEvent(ev.id);
      } else {
        await eventsApi.bookmarkEvent(ev.id);
      }
      setRawEvents((prev) =>
        prev.map((item) => (item.id === ev.id ? { ...item, is_bookmarked: !item.is_bookmarked } : item))
      );
    } catch {}
  };

  const handlePodZoomOpen = (eventId: string) => {
    sceneStateRef.current.zoomProgress = 1;
    Animated.sequence([
      Animated.timing(zoomScale, { toValue: 1.07, duration: 210, useNativeDriver: true }),
      Animated.timing(zoomScale, { toValue: 1, duration: 110, useNativeDriver: true }),
    ]).start(() => {
      onOpenEvent(eventId);
    });
  };

  const triggerDroneShow = () => {
    sceneStateRef.current.droneShowKey = (sceneStateRef.current.droneShowKey || 0) + 1;
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  };

  const hasActiveFilters = Boolean(
    search.trim() ||
      category !== 'All' ||
      clubFilter ||
      partType ||
      priceFilter ||
      timeFilter !== 'all' ||
      availFilter ||
      bookmarkedOnly
  );

  const clearAllFilters = () => {
    setSearch('');
    setCategory('All');
    setPartType(null);
    setPriceFilter(null);
    setTimeFilter('all');
    setAvailFilter(null);
    setBookmarkedOnly(false);
    onClearClubFilter();
  };

  const badgeColor = resolvedBadge ? BADGE_COLORS[resolvedBadge] || theme.primary : null;

  const occupancyDots = useMemo(() => {
    if (!currentEvent) return { filled: 0, total: 6 };
    const total = 6;
    const cap = Math.max(currentEvent.capacity || 1, 1);
    const taken = Math.max(0, currentEvent.seats_taken ?? 0);
    return { filled: Math.min(total, Math.round((taken / cap) * total)), total };
  }, [currentEvent]);

  // I1-D2: Pause 3D London Eye whenever covered by list mode, filters, or any parent modal
  const is3DPaused = paused || listMode || showFilters;

  return (
    <View style={styles.root}>
      {/* FULL 3D LONDON EYE, LIVING LONDON WORLD & EDGE-ON CAPSULE VIEWPORT */}
      <LondonEye3DView isDark={theme.isDark} paused={is3DPaused} sharedRef={sceneStateRef} />

      {/* Compact Liquid Glass Top Bar */}
      <Animated.View style={[styles.topBar, { opacity: chromeOpacity }]} pointerEvents="box-none">
        <View style={styles.topTitleRow}>
          <LiquidGlassPill isDark={theme.isDark} style={styles.titleGlassPill}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                style={[styles.kicker, { color: theme.isDark ? '#FDE68A' : '#0369A1' }]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {user?.college?.name?.split(' ').slice(0, 2).join(' ') || 'CAMPUSLINE'} ·{' '}
                {timeHour !== null
                  ? `${String(Math.floor(timeHour)).padStart(2, '0')}:${timeHour % 1 >= 0.5 ? '30' : '00'}`
                  : theme.isDark
                    ? 'GOLD NIGHT'
                    : 'SILVER DAY'}
              </Text>
              <Text style={[styles.screenTitle, { color: theme.text }]} numberOfLines={1} ellipsizeMode="tail">
                {clubFilter ? clubFilter.name : 'Events Wheel'}
              </Text>
            </View>
          </LiquidGlassPill>

          <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center', flexShrink: 0 }}>
            <LiquidGlassPill
              isDark={theme.isDark}
              active
              activeColor="rgba(124, 58, 237, 0.88)"
              onPress={onOpenFests}
              style={{ paddingHorizontal: 8, paddingVertical: 5 }}
              accessibilityLabel="Browse college fests and passes"
            >
              <Ionicons name="sparkles" size={12} color="#FFF" />
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Fests</Text>
            </LiquidGlassPill>

            {canScanQr && (
              <LiquidGlassPill
                isDark={theme.isDark}
                active
                activeColor="#0284C7"
                onPress={onOpenScannerDuty}
                style={styles.iconPill}
                accessibilityLabel="Open QR attendance scanner"
              >
                <Ionicons name="qr-code" size={15} color="#FFF" />
              </LiquidGlassPill>
            )}

            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={() => setSearchExpanded((v) => !v)}
              active={searchExpanded || search.length > 0}
              style={styles.iconPill}
              accessibilityLabel="Expand search bar"
            >
              <Ionicons name="search" size={15} color={searchExpanded || search.length > 0 ? '#FFF' : theme.text} />
            </LiquidGlassPill>

            {canCreateEvents && (
              <LiquidGlassPill
                isDark={theme.isDark}
                active
                activeColor="#059669"
                onPress={onOpenCreateEvent}
                style={styles.iconPill}
                accessibilityLabel="Create new event"
              >
                <Ionicons name="add" size={17} color="#FFF" />
              </LiquidGlassPill>
            )}

            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={onOpenNotifications}
              style={styles.iconPill}
              accessibilityLabel="Notifications inbox"
            >
              <View>
                <Ionicons name="notifications-outline" size={15} color={theme.text} />
                {unreadCount > 0 && (
                  <View style={styles.unreadDot}>
                    <Text style={{ color: '#FFF', fontSize: 8, fontWeight: '900' }}>
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </Text>
                  </View>
                )}
              </View>
            </LiquidGlassPill>

            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={() => {
                setTimeHour(null);
                toggleTheme();
              }}
              style={styles.iconPill}
              accessibilityLabel="Toggle day silver or night gold mode"
            >
              <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={15} color={theme.accent} />
            </LiquidGlassPill>
          </View>
        </View>

        {/* Expandable Liquid Glass Search Bar (zero typing lag — debounced API call) */}
        {(searchExpanded || search.length > 0) && (
          <LiquidGlassCard isDark={theme.isDark} radius={16} style={{ marginBottom: 8 }} contentStyle={styles.searchInner}>
            <Ionicons name="search" size={16} color={theme.textMuted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search events, venues, clubs..."
              placeholderTextColor={theme.textMuted}
              style={{ flex: 1, color: theme.text, fontSize: 13.5, paddingVertical: 8 }}
              accessibilityLabel="Search campus events"
              autoFocus={searchExpanded && search.length === 0}
            />
            {search.length > 0 && (
              <TouchableOpacity onPress={() => setSearch('')}>
                <Ionicons name="close-circle" size={17} color={theme.textMuted} />
              </TouchableOpacity>
            )}
          </LiquidGlassCard>
        )}

        {/* Time Filter + List + Filter + Sun Arc + Drone Show */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripRow}>
          {(
            [
              { key: 'all', label: 'All Pods' },
              { key: 'today', label: 'Today' },
              { key: 'this_week', label: 'This week' },
              { key: 'later', label: 'Later' },
            ] as const
          ).map((b) => (
            <LiquidGlassPill
              key={b.key}
              isDark={theme.isDark}
              active={timeFilter === b.key}
              activeColor={theme.primary}
              onPress={() => setTimeFilter(b.key)}
              style={{ paddingHorizontal: 12, paddingVertical: 6 }}
            >
              <Text style={{ color: timeFilter === b.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11.5 }}>
                {b.label}
              </Text>
            </LiquidGlassPill>
          ))}

          <LiquidGlassPill
            isDark={theme.isDark}
            active={listMode}
            activeColor={theme.primary}
            onPress={() => setListMode((v) => !v)}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}
            accessibilityLabel={listMode ? 'Switch to 3D Ferris wheel view' : 'Switch to accessible list view'}
          >
            <Ionicons name={listMode ? 'aperture-outline' : 'list'} size={15} color={listMode ? '#FFF' : theme.text} />
            <Text style={{ color: listMode ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11.5 }}>
              {listMode ? '3D' : 'List'}
            </Text>
          </LiquidGlassPill>

          <LiquidGlassPill
            isDark={theme.isDark}
            active={hasActiveFilters}
            activeColor={theme.accent}
            onPress={() => setShowFilters(true)}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}
            accessibilityLabel="Open event filters"
          >
            <Ionicons name="options" size={15} color={hasActiveFilters ? '#FFF' : theme.text} />
          </LiquidGlassPill>

          <LiquidGlassPill
            isDark={theme.isDark}
            active={showTimeArc || timeHour !== null}
            activeColor="#D97706"
            onPress={() => setShowTimeArc((v) => !v)}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}
            accessibilityLabel="Time-travel sun arc lighting control"
          >
            <Ionicons name="sunny-outline" size={15} color={showTimeArc || timeHour !== null ? '#FFF' : theme.accent} />
            <Text style={{ color: showTimeArc || timeHour !== null ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11 }}>
              Sun Arc
            </Text>
          </LiquidGlassPill>

          <LiquidGlassPill
            isDark={theme.isDark}
            onPress={triggerDroneShow}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}
            accessibilityLabel="Launch optional 3D drone light show over Thames"
          >
            <Ionicons name="planet-outline" size={14} color="#FBBF24" />
          </LiquidGlassPill>

          {clubFilter && (
            <LiquidGlassPill
              isDark={theme.isDark}
              active
              activeColor="#F59E0B"
              onPress={onClearClubFilter}
              style={{ paddingHorizontal: 11, paddingVertical: 6 }}
            >
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Club: {clubFilter.name}</Text>
              <Ionicons name="close" size={13} color="#FFF" />
            </LiquidGlassPill>
          )}
        </ScrollView>

        {showTimeArc && (
          <LiquidGlassCard isDark={theme.isDark} radius={18} style={{ marginTop: 2 }} contentStyle={styles.sunArcRow}>
            {TIME_ARC_PRESETS.map((p) => {
              const selected = timeHour !== null && Math.abs(timeHour - p.hour) < 1.2;
              return (
                <TouchableOpacity
                  key={p.name}
                  onPress={() => setTimeHour(p.hour)}
                  style={[
                    styles.sunArcBtn,
                    { backgroundColor: selected ? '#F59E0B' : 'rgba(148,163,184,0.16)' },
                  ]}
                >
                  <Ionicons name={p.icon} size={13} color={selected ? '#0F172A' : theme.accent} />
                  <Text style={{ color: selected ? '#0F172A' : theme.text, fontWeight: '800', fontSize: 10.5 }}>
                    {p.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity
              onPress={() => {
                setTimeHour(null);
                setShowTimeArc(false);
              }}
              style={[styles.sunArcBtn, { backgroundColor: theme.primarySoft }]}
            >
              <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 10.5 }}>Reset</Text>
            </TouchableOpacity>
          </LiquidGlassCard>
        )}
      </Animated.View>

      {/* Main Stage */}
      {loading ? (
        <View style={styles.centerBox}>
          <LiquidGlassPill isDark={theme.isDark} style={{ paddingHorizontal: 18, paddingVertical: 11 }}>
            <ActivityIndicator size="small" color="#FBBF24" />
            <Text style={{ color: theme.text, fontWeight: '800', marginLeft: 8, fontSize: 12.5 }}>
              Aligning 3D observation capsules...
            </Text>
          </LiquidGlassPill>
        </View>
      ) : fetchError ? (
        <View style={styles.emptyStage} pointerEvents="box-none">
          <LiquidGlassCard isDark={theme.isDark} radius={26} style={{ width: '100%', maxWidth: 380 }} contentStyle={{ padding: 20, alignItems: 'center' }}>
            <Ionicons name="cloud-offline-outline" size={28} color={theme.danger} />
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text, marginTop: 6 }}>Could not reach campus server</Text>
            <Text style={{ fontSize: 12.5, color: theme.textMuted, textAlign: 'center', marginTop: 4 }}>{fetchError}</Text>
            <TouchableOpacity onPress={() => void fetchEvents(false)} style={[styles.clearBtn, { backgroundColor: theme.primary }]}>
              <Ionicons name="refresh" size={15} color="#FFF" />
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 13 }}>Retry</Text>
            </TouchableOpacity>
          </LiquidGlassCard>
        </View>
      ) : events.length === 0 ? (
        <View style={styles.emptyStage} pointerEvents="box-none">
          <LiquidGlassCard
            isDark={theme.isDark}
            radius={26}
            accentBorder={theme.isDark ? 'rgba(251,191,36,0.45)' : 'rgba(2,132,199,0.40)'}
            style={{ width: '100%', maxWidth: 380 }}
            contentStyle={{ padding: 20, alignItems: 'center' }}
          >
            <Ionicons name="aperture-outline" size={28} color={theme.accent} />
            <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text, marginTop: 6 }}>No event found</Text>
            <Text style={{ fontSize: 13, color: theme.textMuted, textAlign: 'center', marginTop: 4, lineHeight: 19 }}>
              {hasActiveFilters
                ? 'No Ferris wheel capsules match your active search or filters.'
                : 'No upcoming campus events are scheduled on the wheel yet.'}
            </Text>
            {hasActiveFilters && (
              <TouchableOpacity onPress={clearAllFilters} style={[styles.clearBtn, { backgroundColor: theme.primary }]}>
                <Ionicons name="refresh" size={16} color="#FFF" />
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 13 }}>Clear All Filters</Text>
              </TouchableOpacity>
            )}
          </LiquidGlassCard>
        </View>
      ) : listMode ? (
        <FlatList
          data={events}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 110, gap: 12, maxWidth: 740, width: '100%', alignSelf: 'center' }}
          renderItem={({ item }) => {
            const b = derivePodBadge(item);
            return (
              <TouchableOpacity
                onPress={() => onOpenEvent(item.id)}
                activeOpacity={0.9}
                accessibilityRole="button"
                accessibilityLabel={`${item.title} by ${item.club_name || 'Club'}, ${formatCollegeTime(item.start_at, tz)}, ${formatRupees(item.price_paise, item.currency)}, ${item.seats_remaining} seats left`}
              >
                <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 15 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 11, fontWeight: '900', color: item.accent_color || theme.primary }}>
                      {(item.club_name || 'CAMPUS CLUB').toUpperCase()}
                    </Text>
                    {b && (
                      <View style={[styles.badge, { backgroundColor: BADGE_COLORS[b] || theme.primary }]}>
                        <Text style={styles.badgeText}>{b}</Text>
                      </View>
                    )}
                  </View>
                  <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text, marginTop: 4 }} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
                    {formatCollegeTime(item.start_at, tz)} · {item.venue}
                  </Text>
                  <View style={styles.listFooter}>
                    <Text style={{ fontWeight: '800', color: theme.text }}>
                      {formatRupees(item.price_paise, item.currency)}
                    </Text>
                    <Text style={{ fontWeight: '700', color: item.seats_remaining > 0 ? theme.success : theme.danger }}>
                      {item.seats_remaining > 0
                        ? `${item.seats_remaining}/${item.capacity} seats left`
                        : item.waitlist_enabled
                          ? `Waitlist (${item.waitlist_count})`
                          : 'Sold out'}
                    </Text>
                  </View>
                </LiquidGlassCard>
              </TouchableOpacity>
            );
          }}
        />
      ) : (
        <View
          style={styles.wheelStage}
          {...panResponder.panHandlers}
          {...(Platform.OS === 'web'
            ? {
                onWheel: (e: any) => {
                  const dir = e.nativeEvent?.deltaY > 0 ? 1 : -1;
                  spinToIndex(activeIdx + dir);
                },
              }
            : {})}
        >
          {currentEvent && (
            <Animated.View style={[styles.capsuleHudContainer, { transform: [{ scale: zoomScale }] }]}>
              <TouchableOpacity
                activeOpacity={0.94}
                onPress={() => handlePodZoomOpen(currentEvent.id)}
                accessibilityRole="button"
                accessibilityLabel={`Capsule ${activeIdx + 1} of ${events.length}: ${currentEvent.title} by ${currentEvent.club_name || 'Club'}. Tap to open.`}
              >
                <LiquidGlassCard
                  isDark={theme.isDark}
                  radius={26}
                  intensity={48}
                  accentBorder={badgeColor || (theme.isDark ? 'rgba(251, 191, 36, 0.62)' : 'rgba(2, 132, 199, 0.50)')}
                  contentStyle={{ padding: 15 }}
                >
                  <View style={styles.podHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                      <View style={[styles.clubDot, { backgroundColor: currentEvent.accent_color || theme.primary }]} />
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontWeight: '900',
                          letterSpacing: 0.7,
                          color: currentEvent.accent_color || theme.primary,
                        }}
                        numberOfLines={1}
                      >
                        POD {String(activeIdx + 1).padStart(2, '0')} · {(currentEvent.club_name || 'CLUB').toUpperCase()}
                      </Text>
                    </View>
                    {resolvedBadge && (
                      <View style={[styles.badge, { backgroundColor: badgeColor || theme.primary }]}>
                        <Text style={styles.badgeText}>{resolvedBadge}</Text>
                      </View>
                    )}
                    <TouchableOpacity
                      onPress={() => void toggleBookmark(currentEvent)}
                      style={{ paddingLeft: 6, minWidth: 28, minHeight: 28, alignItems: 'center', justifyContent: 'center' }}
                      accessibilityLabel={currentEvent.is_bookmarked ? 'Remove bookmark' : 'Bookmark event'}
                    >
                      <Ionicons
                        name={currentEvent.is_bookmarked ? 'bookmark' : 'bookmark-outline'}
                        size={18}
                        color={currentEvent.is_bookmarked ? '#F59E0B' : theme.textMuted}
                      />
                    </TouchableOpacity>
                  </View>

                  <Text style={[styles.podTitle, { color: theme.text }]} numberOfLines={2}>
                    {currentEvent.title}
                  </Text>

                  <View style={styles.podMetaRow}>
                    <Ionicons name="calendar-outline" size={13.5} color={theme.accent} />
                    <Text style={{ fontSize: 12, fontWeight: '700', color: theme.textMuted }}>
                      {formatCollegeTime(currentEvent.start_at, tz)}
                    </Text>
                  </View>
                  <View style={styles.podMetaRow}>
                    <Ionicons name="location-outline" size={13.5} color={theme.primary} />
                    <Text style={{ fontSize: 11.5, color: theme.textMuted }} numberOfLines={1}>
                      {currentEvent.venue} ·{' '}
                      {currentEvent.is_team_event
                        ? `Team (${currentEvent.team_min_size}-${currentEvent.team_max_size})`
                        : 'Individual'}
                      {currentEvent.od_eligible ? ' · OD ✓' : ''}
                    </Text>
                  </View>

                  <View style={styles.occupancyRow}>
                    <View style={{ flexDirection: 'row', gap: 3, alignItems: 'center' }}>
                      {Array.from({ length: occupancyDots.total }).map((_, idx) => (
                        <Ionicons
                          key={idx}
                          name="person"
                          size={11}
                          color={idx < occupancyDots.filled ? theme.accent : 'rgba(148,163,184,0.35)'}
                        />
                      ))}
                      <Text style={{ fontSize: 10, fontWeight: '700', color: theme.textMuted, marginLeft: 4 }}>
                        {currentEvent.seats_remaining > 0
                          ? `${currentEvent.seats_remaining}/${currentEvent.capacity} open`
                          : currentEvent.waitlist_enabled
                            ? `Waitlist (${currentEvent.waitlist_count})`
                            : 'Sold Out'}
                      </Text>
                    </View>
                  </View>

                  <View style={[styles.podFooter, { borderTopColor: theme.border }]}>
                    <View style={styles.pricePill}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: theme.text }}>
                        {formatRupees(currentEvent.price_paise, currentEvent.currency)}
                      </Text>
                    </View>
                    <View style={[styles.boardPodCta, { backgroundColor: theme.primary }]}>
                      <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 11.5 }}>Open Pod</Text>
                      <Ionicons name="arrow-forward" size={14} color="#FFF" />
                    </View>
                  </View>
                </LiquidGlassCard>
              </TouchableOpacity>
            </Animated.View>
          )}

          <Animated.View style={[styles.wheelNavControls, { opacity: chromeOpacity }]}>
            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={() => spinToIndex(activeIdx - 1)}
              style={[styles.wheelStepBtn, { opacity: activeIdx <= 0 ? 0.35 : 1 }]}
              accessibilityLabel="Previous event pod"
            >
              <Ionicons name="chevron-up" size={18} color={theme.text} />
            </LiquidGlassPill>
            <LiquidGlassPill isDark={theme.isDark} style={styles.podCounterPill}>
              <Text style={{ color: theme.text, fontWeight: '900', fontSize: 10.5 }}>
                {activeIdx + 1}/{events.length}
              </Text>
            </LiquidGlassPill>
            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={() => spinToIndex(activeIdx + 1)}
              style={[styles.wheelStepBtn, { opacity: activeIdx >= events.length - 1 ? 0.35 : 1 }]}
              accessibilityLabel="Next event pod"
            >
              <Ionicons name="chevron-down" size={18} color={theme.text} />
            </LiquidGlassPill>
          </Animated.View>

          <Animated.View style={[styles.swipeHint, { opacity: chromeOpacity }]} pointerEvents="none">
            <Ionicons name="swap-vertical" size={12.5} color="#FDE68A" />
            <Text style={styles.swipeHintText} numberOfLines={1}>
              Swipe vertically to spin · Tap pod to board
            </Text>
          </Animated.View>
        </View>
      )}

      {/* Liquid Glass Filter Bottom Sheet Modal */}
      <Modal visible={showFilters} transparent animationType="slide" onRequestClose={() => setShowFilters(false)}>
        <View style={styles.modalBackdrop}>
          <LiquidGlassCard isDark={theme.isDark} radius={28} style={styles.filterSheetWrap} contentStyle={{ padding: 22 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text }}>Filter Ferris Wheel Pods</Text>
              <TouchableOpacity onPress={() => setShowFilters(false)} style={{ padding: 6 }}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </TouchableOpacity>
            </View>

            <Text style={[styles.filterHeading, { color: theme.textMuted }]}>CATEGORY</Text>
            <View style={styles.chipWrap}>
              {CATEGORIES.map((c) => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setCategory(c)}
                  style={[styles.filterChip, { backgroundColor: category === c ? theme.primary : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: category === c ? '#FFF' : theme.text, fontWeight: '700', fontSize: 13 }}>{c}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.filterHeading, { color: theme.textMuted }]}>PARTICIPATION</Text>
            <View style={styles.chipWrap}>
              {(
                [
                  { k: null, l: 'Any' },
                  { k: 'individual', l: 'Individual' },
                  { k: 'team', l: 'Team' },
                ] as const
              ).map((o) => (
                <TouchableOpacity
                  key={String(o.k)}
                  onPress={() => setPartType(o.k)}
                  style={[styles.filterChip, { backgroundColor: partType === o.k ? theme.primary : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: partType === o.k ? '#FFF' : theme.text, fontWeight: '700', fontSize: 13 }}>{o.l}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.filterHeading, { color: theme.textMuted }]}>PRICE & AVAILABILITY</Text>
            <View style={styles.chipWrap}>
              {(
                [
                  { k: null, l: 'All Prices' },
                  { k: 'free', l: 'Free' },
                  { k: 'paid', l: 'Paid' },
                ] as const
              ).map((o) => (
                <TouchableOpacity
                  key={String(o.k)}
                  onPress={() => setPriceFilter(o.k)}
                  style={[styles.filterChip, { backgroundColor: priceFilter === o.k ? theme.primary : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: priceFilter === o.k ? '#FFF' : theme.text, fontWeight: '700', fontSize: 13 }}>{o.l}</Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                onPress={() => setBookmarkedOnly((v) => !v)}
                style={[styles.filterChip, { backgroundColor: bookmarkedOnly ? '#F59E0B' : theme.card, borderColor: theme.border }]}
              >
                <Text style={{ color: bookmarkedOnly ? '#FFF' : theme.text, fontWeight: '700', fontSize: 13 }}>Bookmarked Only</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.chipWrap}>
              {(
                [
                  { k: null, l: 'Any Availability' },
                  { k: 'open', l: 'Seats Open' },
                  { k: 'filling_fast', l: 'Filling Fast' },
                  { k: 'waitlist', l: 'Waitlist' },
                ] as const
              ).map((o) => (
                <TouchableOpacity
                  key={String(o.k)}
                  onPress={() => setAvailFilter(o.k)}
                  style={[styles.filterChip, { backgroundColor: availFilter === o.k ? theme.accent : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: availFilter === o.k ? '#FFF' : theme.text, fontWeight: '700', fontSize: 13 }}>{o.l}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <TouchableOpacity
                style={[styles.modalBtn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]}
                onPress={() => {
                  clearAllFilters();
                  setShowFilters(false);
                }}
              >
                <Text style={{ color: theme.text, fontWeight: '700' }}>Clear</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { flex: 2, backgroundColor: theme.primary }]}
                onPress={() => {
                  setShowFilters(false);
                  void fetchEvents(true);
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800' }}>Apply & Spin Wheel</Text>
              </TouchableOpacity>
            </View>
          </LiquidGlassCard>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    paddingTop: Platform.OS === 'ios' ? 54 : 36,
    paddingHorizontal: 12,
    zIndex: 30,
    maxWidth: 780,
    width: '100%',
    alignSelf: 'center',
  },
  topTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 6 },
  titleGlassPill: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'flex-start',
    overflow: 'hidden',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
  },
  kicker: { fontSize: 8.5, fontWeight: '900', letterSpacing: 0.8 },
  screenTitle: { fontSize: 15.5, fontWeight: '900', marginTop: 1 },
  iconPill: { width: 34, height: 34, paddingHorizontal: 0, paddingVertical: 0, borderRadius: 17 },
  unreadDot: {
    position: 'absolute',
    top: -6,
    right: -8,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  searchInner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  stripRow: { gap: 7, paddingVertical: 4 },
  sunArcRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 8, gap: 6 },
  sunArcBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 7,
    borderRadius: 12,
  },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyStage: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 108,
  },
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
    marginTop: 14,
  },
  wheelStage: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    position: 'relative',
    paddingLeft: 14,
    paddingRight: 52,
    paddingBottom: Platform.OS === 'ios' ? 124 : 114,
    maxWidth: 780,
    width: '100%',
    alignSelf: 'center',
  },
  capsuleHudContainer: { width: '100%', maxWidth: 332, alignSelf: 'center' },
  podHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 },
  clubDot: { width: 8, height: 8, borderRadius: 4 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { color: '#FFF', fontSize: 10, fontWeight: '900' },
  podTitle: { fontSize: 16.5, fontWeight: '900', marginBottom: 5, lineHeight: 21 },
  podMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
  occupancyRow: { marginTop: 4, flexDirection: 'row', alignItems: 'center' },
  podFooter: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pricePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, backgroundColor: 'rgba(148,163,184,0.18)' },
  boardPodCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  wheelNavControls: { position: 'absolute', right: 8, bottom: Platform.OS === 'ios' ? 156 : 146, gap: 7, alignItems: 'center', zIndex: 30 },
  wheelStepBtn: { width: 36, height: 36, paddingHorizontal: 0, paddingVertical: 0, borderRadius: 18 },
  podCounterPill: { paddingHorizontal: 8, paddingVertical: 4, minHeight: 26 },
  swipeHint: {
    position: 'absolute',
    bottom: Platform.OS === 'ios' ? 92 : 84,
    maxWidth: '92%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(11, 19, 43, 0.78)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    zIndex: 35,
  },
  swipeHintText: { color: '#FEF3C7', fontSize: 10.5, fontWeight: '700' },
  listFooter: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'flex-end' },
  filterSheetWrap: { width: '100%', maxWidth: 540, alignSelf: 'center', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  filterHeading: { fontSize: 11, fontWeight: '900', letterSpacing: 1, marginTop: 10, marginBottom: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  filterChip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  modalBtn: { paddingVertical: 13, borderRadius: 14, alignItems: 'center' },
});
