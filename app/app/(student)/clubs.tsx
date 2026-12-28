import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, PrimaryButton } from '@/components/UI';
import { BlankCreateClubTicket, TicketBunch } from '@/components/clubs/TicketBunch';
import { TicketCounterLady } from '@/components/clubs/TicketCounterLady';
import { TicketHandoverOverlay } from '@/components/clubs/TicketHandoverOverlay';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubSummary, PageOut } from '@/types/clubs';

export default function ClubsTicketCounterScreen() {
  const { user, accessToken } = useAuth();
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';
  const { width } = useWindowDimensions();
  const isWide = width >= 760;

  const [clubs, setClubs] = useState<ClubSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [followingOnly, setFollowingOnly] = useState(false);
  const [memberOnly, setMemberOnly] = useState(false);
  const [knownCategories, setKnownCategories] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [followBusyId, setFollowBusyId] = useState<string | null>(null);
  const [handoverClub, setHandoverClub] = useState<ClubSummary | null>(null);
  const hasLoadedOnce = useRef(false);

  // Debounce search input so typing feels smooth without flooding the API.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const fetchClubs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!accessToken) return;
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (debouncedQuery) params.set('q', debouncedQuery);
        if (category !== 'All') params.set('category', category);
        if (followingOnly) params.set('following_only', 'true');
        if (memberOnly) params.set('member_only', 'true');
        params.set('limit', '100');
        params.set('offset', '0');

        const data = await apiRequest<PageOut<ClubSummary>>(`/clubs?${params.toString()}`, {
          token: accessToken,
        });
        setClubs(data.items);
        setTotal(data.total);
        hasLoadedOnce.current = true;

        setKnownCategories((prev) => {
          const merged = new Set(prev);
          for (const c of data.items) merged.add(c.category);
          return Array.from(merged).sort((a, b) => a.localeCompare(b));
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load clubs right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [accessToken, category, debouncedQuery, followingOnly, memberOnly]
  );

  useEffect(() => {
    void fetchClubs();
  }, [fetchClubs]);

  useFocusEffect(
    useCallback(() => {
      if (hasLoadedOnce.current) {
        void fetchClubs({ silent: true });
      }
    }, [fetchClubs])
  );

  const categoryOptions = useMemo(() => ['All', ...knownCategories], [knownCategories]);

  const handleSelectClub = (club: ClubSummary) => {
    if (handoverClub) return;
    if (accessToken) {
      // Fire visit upsert immediately so recent ordering stays current.
      apiRequest(`/clubs/${club.id}/visit`, {
        method: 'POST',
        token: accessToken,
      }).catch(() => {});
    }
    setHandoverClub(club);
  };

  const handleHandoverComplete = (club: ClubSummary) => {
    setHandoverClub(null);
    router.push({
      pathname: '/(student)/club/[clubId]',
      params: { clubId: club.id, visitRecorded: '1' },
    });
  };

  const handleToggleFollow = async (club: ClubSummary) => {
    if (!accessToken) return;
    setFollowBusyId(club.id);
    setError(null);
    try {
      const method = club.is_following ? 'DELETE' : 'POST';
      const resp = await apiRequest<{ club_id: string; is_following: boolean }>(
        `/clubs/${club.id}/follow`,
        { method, token: accessToken }
      );
      setClubs((prev) =>
        prev.map((item) => {
          if (item.id !== club.id) return item;
          const delta =
            resp.is_following === item.is_following ? 0 : resp.is_following ? 1 : -1;
          return {
            ...item,
            is_following: resp.is_following,
            follower_count: Math.max(0, item.follower_count + delta),
          };
        })
      );
      if (followingOnly && !resp.is_following) {
        void fetchClubs({ silent: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update follow status.');
    } finally {
      setFollowBusyId(null);
    }
  };

  const isFaculty = user?.role === 'faculty' || user?.role === 'college_admin';
  const hasActiveFilters = Boolean(
    debouncedQuery || category !== 'All' || followingOnly || memberOnly
  );

  // Cohesive travel-station palette for Day & Night themes.
  const boothWall = isDark ? '#0E1F30' : '#DCE9F0';
  const archFrame = isDark ? '#1A344D' : '#164A5E';
  const brass = isDark ? '#F0B65A' : '#C88B28';
  const glassPane = isDark ? '#112A40' : '#EAF4F8';
  const lanternGlow = isDark ? 'rgba(245, 176, 65, 0.28)' : 'rgba(245, 184, 72, 0.34)';
  const woodEdge = isDark ? '#694022' : '#9B663C';
  const woodTop = isDark ? '#3E2716' : '#80512D';
  const woodGrain = isDark ? 'rgba(255,214,170,0.06)' : 'rgba(255,236,208,0.16)';
  const apronWood = isDark ? '#2B1B10' : '#653E22';

  return (
    <SafeAreaView
      edges={['left', 'right', 'bottom']}
      style={[styles.safe, { backgroundColor: isDark ? '#091522' : '#EAE4D7' }]}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void fetchClubs({ silent: true });
            }}
            tintColor={palette.primary}
          />
        }
      >
        <View style={[styles.pageWrap, isWide && styles.pageWrapWide]}>
          {/* === ILLUSTRATED STATION TICKET COUNTER === */}
          <View style={[styles.boothContainer, { backgroundColor: boothWall, borderColor: archFrame }]}>
            {/* Vintage Overhead Signboard */}
            <View style={[styles.signboardWrap, { backgroundColor: archFrame, borderColor: brass }]}>
              <Text style={[styles.signEyebrow, { color: brass }]}>
                {user?.college?.name?.toUpperCase() || 'CAMPUSLINE STATION'}
              </Text>
              <Text style={styles.signTitle}>CLUBS TICKET COUNTER</Text>
            </View>

            {/* Quick Navigation Strip Mounted on Upper Booth Frame */}
            <View style={styles.boothNavRow}>
              <Pressable
                onPress={() => router.push('/(student)/my-memberships')}
                style={[styles.navBadge, { backgroundColor: isDark ? 'rgba(17,34,51,0.9)' : '#FFFDF8', borderColor: brass }]}
              >
                <Text style={[styles.navBadgeText, { color: palette.text }]}>My Memberships</Text>
              </Pressable>
              {user?.role === 'student' ? (
                <Pressable
                  onPress={() => router.push('/(student)/my-applications')}
                  style={[styles.navBadge, { backgroundColor: isDark ? 'rgba(17,34,51,0.9)' : '#FFFDF8', borderColor: brass }]}
                >
                  <Text style={[styles.navBadgeText, { color: palette.text }]}>My Applications</Text>
                </Pressable>
              ) : null}
            </View>

            {/* Attendant greeting plaque positioned cleanly above the window */}
            <View
              style={[
                styles.speechPlaque,
                { backgroundColor: isDark ? '#152A3F' : '#FFFDF8', borderColor: `${brass}AA` },
              ]}
            >
              <Text style={[styles.speechText, { color: palette.text }]}>
                Pick a ticket bunch below — I’ll tear one for you!
              </Text>
            </View>

            {/* Booth Window + Warm Hanging Lantern + Ticket Counter Lady */}
            <View style={styles.windowScene}>
              {/* Arched window backdrop with subtle mullions */}
              <View style={[styles.windowGlass, { backgroundColor: glassPane, borderColor: archFrame }]}>
                <View style={[styles.mullion, { left: '26%', backgroundColor: `${archFrame}44` }]} />
                <View style={[styles.mullion, { right: '26%', backgroundColor: `${archFrame}44` }]} />
                <View style={[styles.transomBar, { backgroundColor: `${archFrame}44` }]} />

                {/* Hanging overhead station lantern */}
                <View style={styles.lanternWrap}>
                  <View style={[styles.lanternCord, { backgroundColor: brass }]} />
                  <View style={[styles.lanternHalo, { backgroundColor: lanternGlow }]} />
                  <View style={[styles.lanternShade, { backgroundColor: archFrame, borderColor: brass }]} />
                  <View style={[styles.lanternBulb, { backgroundColor: '#FFE082' }]} />
                </View>

                {/* Ticket Counter Lady behind the counter */}
                <View style={styles.attendantPosition}>
                  <TicketCounterLady pose={handoverClub ? 'reaching' : 'idle'} />
                </View>

                {/* Curved brass grille bars on sides only (never blocking attendant face) */}
                <View style={[styles.sideGrilleLeft, { borderColor: `${brass}99` }]} />
                <View style={[styles.sideGrilleRight, { borderColor: `${brass}99` }]} />
              </View>
            </View>

            {/* === CENTRAL TIMBER COUNTER TABLE === */}
            <View style={[styles.counterRim, { backgroundColor: woodEdge, borderColor: brass }]}>
              {/* Minimal vintage station props on outer corners */}
              <View style={styles.propBell}>
                <View style={[styles.bellTop, { backgroundColor: brass }]} />
                <View style={[styles.bellDome, { backgroundColor: brass }]} />
                <View style={[styles.bellBase, { backgroundColor: apronWood }]} />
              </View>
              <Text style={styles.counterLabel}>
                {total} {total === 1 ? 'BUNCH' : 'BUNCHES'} ON COUNTER · RECENT FIRST
              </Text>
              <View style={styles.propStamp}>
                <View style={[styles.stampHandle, { backgroundColor: apronWood }]} />
                <View style={[styles.stampPad, { backgroundColor: palette.accent, borderColor: brass }]} />
              </View>
            </View>

            {/* Counter Surface Holding the Physical Club Ticket Bunches */}
            <View style={[styles.counterSurface, { backgroundColor: woodTop, borderColor: apronWood }]}>
              {/* Subtle horizontal wood-grain bands */}
              <View style={[styles.grainStrip, { top: 24, backgroundColor: woodGrain }]} />
              <View style={[styles.grainStrip, { top: 88, backgroundColor: woodGrain }]} />
              <View style={[styles.grainStrip, { bottom: 48, backgroundColor: woodGrain }]} />

              {error ? (
                <View style={[styles.inlinePanel, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <Banner tone="error" text={error} />
                  <PrimaryButton title="Retry" variant="secondary" onPress={() => void fetchClubs()} />
                </View>
              ) : null}

              {isFaculty ? (
                <View style={styles.blankWrap}>
                  <BlankCreateClubTicket onPress={() => router.push('/(manage)/manage-clubs')} />
                </View>
              ) : null}

              {loading ? (
                <View style={styles.loadingOnCounter}>
                  <ActivityIndicator size="large" color={brass} />
                  <Text style={styles.loadingText}>Setting out club ticket bunches…</Text>
                </View>
              ) : clubs.length === 0 ? (
                <View style={[styles.inlinePanel, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <Text style={[styles.emptyTitle, { color: palette.text }]}>
                    No ticket bunches on this filter
                  </Text>
                  <Text style={{ color: palette.textMuted, fontSize: 13, lineHeight: 19 }}>
                    {hasActiveFilters
                      ? 'Clear your search or filter chips to put every active club back on the counter.'
                      : 'No active clubs have been published for your college yet.'}
                  </Text>
                  {hasActiveFilters ? (
                    <PrimaryButton
                      title="Show All Clubs"
                      variant="secondary"
                      onPress={() => {
                        setQuery('');
                        setDebouncedQuery('');
                        setCategory('All');
                        setFollowingOnly(false);
                        setMemberOnly(false);
                      }}
                    />
                  ) : null}
                </View>
              ) : (
                <View style={[styles.bunchGrid, isWide && styles.bunchGridWide]}>
                  {clubs.map((club, idx) => (
                    <View key={club.id} style={isWide ? styles.bunchCellWide : styles.bunchCellFull}>
                      <TicketBunch
                        club={club}
                        index={idx}
                        joiningMode={club.joining_mode}
                        onSelect={handleSelectClub}
                        onToggleFollow={handleToggleFollow}
                        followBusy={followBusyId === club.id}
                        isFaculty={isFaculty}
                      />
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* Wooden Counter Front Apron */}
            <View style={[styles.counterApron, { backgroundColor: apronWood }]}>
              <View style={[styles.apronTrim, { borderColor: `${brass}66` }]} />
              <Text style={[styles.apronText, { color: `${brass}DD` }]}>
                ADMIT ONE · OFFICIAL MEMBERSHIP REQUIRES APPROVAL
              </Text>
            </View>
          </View>

          {/* === COMPACT SEARCH & FILTER TRAY (BELOW COUNTER) === */}
          <View
            style={[
              styles.filterTray,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <View
              style={[
                styles.searchRow,
                { backgroundColor: palette.surfaceAlt, borderColor: palette.border },
              ]}
            >
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search clubs on the counter…"
                placeholderTextColor={palette.textMuted}
                autoCorrect={false}
                clearButtonMode="while-editing"
                style={[styles.searchInput, { color: palette.text }]}
              />
              {query ? (
                <Pressable onPress={() => setQuery('')} hitSlop={8}>
                  <Text style={{ color: palette.primary, fontWeight: '700', fontSize: 12 }}>Clear</Text>
                </Pressable>
              ) : null}
            </View>

            <View style={styles.filterRow}>
              <Pressable
                onPress={() => setFollowingOnly((v) => !v)}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: followingOnly ? palette.primary : palette.surfaceAlt,
                    borderColor: followingOnly ? palette.primary : palette.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: followingOnly ? palette.primaryText : palette.text,
                    fontSize: 12,
                    fontWeight: '700',
                  }}
                >
                  Following
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setMemberOnly((v) => !v)}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: memberOnly ? palette.primary : palette.surfaceAlt,
                    borderColor: memberOnly ? palette.primary : palette.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: memberOnly ? palette.primaryText : palette.text,
                    fontSize: 12,
                    fontWeight: '700',
                  }}
                >
                  My Clubs
                </Text>
              </Pressable>
              {hasActiveFilters ? (
                <Pressable
                  onPress={() => {
                    setQuery('');
                    setDebouncedQuery('');
                    setCategory('All');
                    setFollowingOnly(false);
                    setMemberOnly(false);
                  }}
                  hitSlop={6}
                >
                  <Text style={{ color: palette.accent, fontSize: 12, fontWeight: '700' }}>
                    Reset
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {categoryOptions.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.categoryScroll}
              >
                {categoryOptions.map((cat) => {
                  const active = cat === category;
                  return (
                    <Pressable
                      key={cat}
                      onPress={() => setCategory(cat)}
                      style={[
                        styles.filterChip,
                        {
                          backgroundColor: active ? palette.accent : palette.surfaceAlt,
                          borderColor: active ? palette.accent : palette.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: active ? '#FFFFFF' : palette.text,
                          fontSize: 12,
                          fontWeight: active ? '700' : '500',
                        }}
                      >
                        {cat}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        </View>
      </ScrollView>

      {/* Interactive ~1s Ticket Tearing & Handover Animation */}
      <TicketHandoverOverlay
        club={handoverClub}
        isFaculty={isFaculty}
        joiningMode={handoverClub?.joining_mode ?? 'application'}
        onComplete={handleHandoverComplete}
        onCancel={() => setHandoverClub(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scrollContent: { padding: 12, paddingBottom: 38 },
  pageWrap: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 14 },
  pageWrapWide: { maxWidth: 1020 },

  boothContainer: {
    borderRadius: 22,
    borderWidth: 2,
    overflow: 'hidden',
    elevation: 5,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  signboardWrap: {
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    borderBottomWidth: 2.5,
  },
  signEyebrow: { fontSize: 9.5, fontWeight: '800', letterSpacing: 1.5 },
  signTitle: {
    color: '#FFFDF8',
    fontSize: 19,
    fontWeight: '900',
    letterSpacing: 1.4,
    marginTop: 1,
  },
  boothNavRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    flexWrap: 'wrap',
  },
  navBadge: {
    borderWidth: 1.2,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 6,
  },
  navBadgeText: { fontSize: 12, fontWeight: '800' },

  windowScene: {
    paddingHorizontal: 14,
    paddingTop: 10,
    alignItems: 'center',
  },
  windowGlass: {
    width: '100%',
    height: 208,
    borderTopLeftRadius: 90,
    borderTopRightRadius: 90,
    borderWidth: 3,
    borderBottomWidth: 0,
    overflow: 'hidden',
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  mullion: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
  },
  transomBar: {
    position: 'absolute',
    top: 46,
    left: 0,
    right: 0,
    height: 2,
  },
  lanternWrap: {
    position: 'absolute',
    top: 0,
    left: '50%',
    marginLeft: -22,
    width: 44,
    alignItems: 'center',
    zIndex: 3,
  },
  lanternCord: { width: 2, height: 14 },
  lanternHalo: {
    position: 'absolute',
    top: 4,
    width: 74,
    height: 74,
    borderRadius: 37,
  },
  lanternShade: {
    width: 28,
    height: 11,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
    borderWidth: 1.2,
  },
  lanternBulb: {
    width: 12,
    height: 9,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
    marginTop: -1,
  },
  attendantPosition: {
    zIndex: 4,
    marginBottom: -4,
  },
  sideGrilleLeft: {
    position: 'absolute',
    left: 16,
    bottom: 0,
    width: 22,
    height: 105,
    borderRightWidth: 2,
    borderTopWidth: 2,
    borderTopRightRadius: 12,
  },
  sideGrilleRight: {
    position: 'absolute',
    right: 16,
    bottom: 0,
    width: 22,
    height: 105,
    borderLeftWidth: 2,
    borderTopWidth: 2,
    borderTopLeftRadius: 12,
  },
  speechPlaque: {
    alignSelf: 'center',
    marginTop: 8,
    marginHorizontal: 14,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 4.5,
  },
  speechText: {
    fontSize: 11.5,
    fontWeight: '700',
  },

  counterRim: {
    height: 28,
    borderTopWidth: 2.5,
    borderBottomWidth: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    zIndex: 6,
  },
  counterLabel: {
    color: '#FFF6E8',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 1,
  },
  propBell: { alignItems: 'center', marginTop: -8 },
  bellTop: { width: 4, height: 3, borderRadius: 2 },
  bellDome: { width: 16, height: 8, borderTopLeftRadius: 8, borderTopRightRadius: 8 },
  bellBase: { width: 20, height: 4, borderRadius: 2 },
  propStamp: { alignItems: 'center', marginTop: -6 },
  stampHandle: { width: 6, height: 7, borderRadius: 3 },
  stampPad: { width: 20, height: 6, borderRadius: 2, borderWidth: 1 },

  counterSurface: {
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 18,
    gap: 14,
    position: 'relative',
    overflow: 'hidden',
    borderBottomWidth: 2,
  },
  grainStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 10,
    borderRadius: 5,
  },
  blankWrap: { zIndex: 3 },
  bunchGrid: { gap: 16, zIndex: 3 },
  bunchGridWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  bunchCellFull: { width: '100%' },
  bunchCellWide: { width: '48.8%' },
  loadingOnCounter: {
    paddingVertical: 30,
    alignItems: 'center',
    gap: 10,
    zIndex: 3,
  },
  loadingText: {
    color: '#FFF6E8',
    fontSize: 13,
    fontWeight: '700',
  },
  inlinePanel: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    zIndex: 3,
  },
  emptyTitle: { fontSize: 15.5, fontWeight: '800' },

  counterApron: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: 'center',
    position: 'relative',
  },
  apronTrim: {
    position: 'absolute',
    top: 4,
    left: 12,
    right: 12,
    bottom: 4,
    borderWidth: 1,
    borderRadius: 6,
  },
  apronText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 1.2,
  },

  filterTray: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14 },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  categoryScroll: { gap: 8, paddingVertical: 2 },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
});
