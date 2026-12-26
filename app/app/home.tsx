import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton } from '@/components/UI';
import { CampusTownMap, type TownDestinationId } from '@/components/home/CampusTownMap';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubRole, ClubSummary, PageOut } from '@/types/clubs';

interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

interface ForumClubChoice {
  id: string;
  name: string;
  category: string;
  isMember: boolean;
}

interface SheetShortcut {
  label: string;
  sub: string;
  color: string;
  onPress: () => void;
}

export default function HomeScreen() {
  const { user, accessToken, logout } = useAuth();
  const { palette, resolved, toggle } = useTheme();
  const insets = useSafeAreaInsets();
  const isDark = resolved === 'dark';

  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showSafety, setShowSafety] = useState(false);
  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [reportTarget, setReportTarget] = useState<DirectoryUser | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Newspaper Office -> live Forums club picker modal
  const [forumsOpen, setForumsOpen] = useState(false);
  const [forumsLoading, setForumsLoading] = useState(false);
  const [forumsError, setForumsError] = useState<string | null>(null);
  const [forumChoices, setForumChoices] = useState<ForumClubChoice[]>([]);

  const isActiveCollegeMember = Boolean(
    user && user.role !== 'founder' && user.status === 'active'
  );

  const loadNotifications = useCallback(async () => {
    if (!accessToken) return;
    try {
      const [notes, uc] = await Promise.all([
        apiRequest<NotificationRow[]>('/notifications?limit=10', { token: accessToken }),
        apiRequest<{ unread_count: number }>('/notifications/unread-count', { token: accessToken }),
      ]);
      setNotifications(Array.isArray(notes) ? notes : []);
      setUnreadCount(uc.unread_count);
    } catch {
      // Keep town screen responsive even if notification sync fails briefly
    }
  }, [accessToken]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useFocusEffect(
    useCallback(() => {
      void loadNotifications();
    }, [loadNotifications])
  );

  const openForumsPicker = useCallback(async () => {
    if (!accessToken) return;
    setMenuOpen(false);
    setForumsOpen(true);
    setForumsLoading(true);
    setForumsError(null);
    try {
      const [clubsResp, memberships] = await Promise.all([
        apiRequest<PageOut<ClubSummary>>('/clubs?limit=50', { token: accessToken }),
        user?.role === 'student'
          ? apiRequest<ClubRole[]>('/clubs/my/memberships', { token: accessToken }).catch(
              () => [] as ClubRole[]
            )
          : Promise.resolve([] as ClubRole[]),
      ]);
      const joinedIds = new Set(memberships.map((m) => m.club_id));
      const list: ForumClubChoice[] = clubsResp.items
        .filter((c) => c.is_active || joinedIds.has(c.id))
        .map((c) => ({
          id: c.id,
          name: c.name,
          category: c.category,
          isMember: joinedIds.has(c.id) || (c.my_roles?.length ?? 0) > 0,
        }))
        .sort((a, b) => Number(b.isMember) - Number(a.isMember) || a.name.localeCompare(b.name));
      setForumChoices(list);
    } catch (err) {
      setForumsError(err instanceof Error ? err.message : 'Unable to load clubs for forums.');
    } finally {
      setForumsLoading(false);
    }
  }, [accessToken, user?.role]);

  const handleTownSelect = (dest: TownDestinationId) => {
    switch (dest) {
      case 'clubs':
        router.push('/(student)/clubs');
        break;
      case 'events':
        router.push('/(student)/events');
        break;
      case 'forums':
        void openForumsPicker();
        break;
      case 'messages':
        if (user?.role === 'faculty_mgmt') {
          void openForumsPicker();
        } else {
          router.push('/(student)/messages');
        }
        break;
      case 'calendar':
        router.push('/(student)/calendar');
        break;
      case 'profile':
        router.push('/(student)/profile');
        break;
      case 'teams':
        router.push('/(student)/teammates');
        break;
      case 'wallet':
        router.push('/(student)/wallet');
        break;
      case 'notices':
        router.push('/(student)/notifications');
        break;
    }
  };

  const navFromMenu = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  const searchDir = useCallback(async () => {
    if (!accessToken || !isActiveCollegeMember) return;
    setError(null);
    try {
      const rows = await apiRequest<DirectoryUser[]>(
        `/directory?q=${encodeURIComponent(query.trim())}`,
        { token: accessToken }
      );
      setDirectory(rows.filter((u) => u.id !== user?.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  }, [accessToken, isActiveCollegeMember, query, user?.id]);

  const submitReport = async () => {
    if (!reportTarget || !accessToken) return;
    setFeedback(null);
    setError(null);
    try {
      await apiRequest('/reports', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          target_user_id: reportTarget.id,
          reason: reportReason.trim() || 'Suspected non-college account',
        }),
      });
      setFeedback(`Reported ${reportTarget.name} to founders.`);
      setReportTarget(null);
      setReportReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report.');
    }
  };

  if (!user) return null;

  const firstName = user.name.trim().split(/\s+/)[0] || user.name;
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
  const hasJoinedForumClub = forumChoices.some((c) => c.isMember);

  const shortcuts: SheetShortcut[] = !isActiveCollegeMember
    ? []
    : user.role === 'faculty_mgmt'
      ? [
          { label: 'Manage Clubs', sub: 'Coordinators & roles', color: '#A855F7', onPress: () => router.push('/(manage)/manage-clubs') },
          { label: 'Manage Events & QR', sub: 'Create, scan & analytics', color: '#FBBF24', onPress: () => router.push('/(manage)/manage-events') },
          { label: 'College Fests', sub: 'Single-pass & reports', color: '#F59E0B', onPress: () => router.push('/(student)/fests') },
          { label: 'College Calendar', sub: 'Events, fests & duties', color: '#FACC15', onPress: () => router.push('/(student)/calendar') },
          {
            label: 'Faculty Common Room',
            sub: 'College faculty forum',
            color: '#60A5FA',
            onPress: () => {
              if (!accessToken) return;
              apiRequest<{ id: string; name: string }>('/forums/college-faculty', { token: accessToken })
                .then((f) => router.push({ pathname: '/(student)/chat/[forumId]', params: { forumId: f.id, title: f.name } }))
                .catch((err) => setError(err instanceof Error ? err.message : 'Could not open faculty forum.'));
            },
          },
          { label: 'College Admin', sub: 'Verification & domains', color: '#38BDF8', onPress: () => router.push('/college-admin') },
          { label: 'Faculty Forums', sub: 'Club discussions', color: '#FCD34D', onPress: () => void openForumsPicker() },
          { label: 'Notifications', sub: unreadCount > 0 ? `${unreadCount} unread` : 'Inbox & prefs', color: '#FB923C', onPress: () => router.push('/(student)/notifications') },
          { label: 'Clubs Counter', sub: 'Browse college clubs', color: '#D8B4FE', onPress: () => router.push('/(student)/clubs') },
          { label: 'Events Wheel', sub: 'View published events', color: '#FDE047', onPress: () => router.push('/(student)/events') },
          { label: 'Profile', sub: 'Faculty dossier', color: '#C084FC', onPress: () => router.push('/(student)/profile') },
        ]
      : [
          { label: 'College Fests', sub: 'Sub-events & pass', color: '#F59E0B', onPress: () => router.push('/(student)/fests') },
          { label: 'My Memberships', sub: 'Official club roles', color: '#A855F7', onPress: () => router.push('/(student)/my-memberships') },
          { label: 'My Applications', sub: 'Pending & past', color: '#EC4899', onPress: () => router.push('/(student)/my-applications') },
          { label: 'Notifications', sub: unreadCount > 0 ? `${unreadCount} unread` : 'Inbox & prefs', color: '#FB923C', onPress: () => router.push('/(student)/notifications') },
          { label: 'Calendar', sub: 'Personal & college', color: '#FACC15', onPress: () => router.push('/(student)/calendar') },
          { label: 'Ticket Wallet', sub: 'Offline QR passes', color: '#38BDF8', onPress: () => router.push('/(student)/wallet') },
          { label: 'Student Profile', sub: 'Library dossier', color: '#C084FC', onPress: () => router.push('/(student)/profile') },
          { label: 'Direct Messages', sub: 'Post Office chats', color: '#60A5FA', onPress: () => router.push('/(student)/messages') },
          { label: 'Teammates', sub: 'Campus Garden calls', color: '#4ADE80', onPress: () => router.push('/(student)/teammates') },
          { label: 'Clubs Counter', sub: 'Railway Station', color: '#D8B4FE', onPress: () => router.push('/(student)/clubs') },
          { label: 'Events Wheel', sub: 'London Eye', color: '#FBBF24', onPress: () => router.push('/(student)/events') },
          { label: 'Forums', sub: 'Newspaper Office', color: '#FCD34D', onPress: () => void openForumsPicker() },
        ];

  return (
    <View style={styles.root}>
      {/* Full-Screen Edge-to-Edge Campus World Map */}
      <CampusTownMap
        fullScreen
        unreadNotices={unreadCount}
        isDark={isDark}
        showHotspots={isActiveCollegeMember}
        onSelect={handleTownSelect}
      />

      {/* Lightweight Floating Top Identity & Shortcut Bar */}
      <View
        pointerEvents="box-none"
        style={[styles.floatingTop, { top: Math.max(insets.top, 10) + 4 }]}
      >
        <View style={styles.greetingPill}>
          <View style={styles.brandRow}>
            <Text style={styles.brandMark}>CAMPUSLINE</Text>
            <Text style={styles.collegeTiny} numberOfLines={1}>
              {user.college ? user.college.name : 'Founder'}
            </Text>
          </View>
          <Text style={styles.greetingText} numberOfLines={1}>
            Hello, {firstName}
          </Text>
        </View>

        <View style={styles.topRightActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            onPress={toggle}
            style={({ pressed }) => [styles.floatCircle, pressed && styles.pressed]}
          >
            <Text style={styles.floatCircleText}>{isDark ? 'Day' : 'Night'}</Text>
          </Pressable>

          {isActiveCollegeMember ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open your profile"
              onPress={() => router.push('/(student)/profile')}
              style={({ pressed }) => [styles.avatarCircle, pressed && styles.pressed]}
            >
              <Text style={styles.avatarText}>{initials || 'CL'}</Text>
              {unreadCount > 0 ? <View style={styles.unreadDot} /> : null}
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Dedicated Floating Workspace Card for Founders (no college campus scope) */}
      {user.role === 'founder' ? (
        <View style={styles.founderFloat}>
          <Card>
            <Text style={{ color: palette.text, fontSize: 17, fontWeight: '900' }}>
              Founder Command Desk
            </Text>
            <Text style={{ color: palette.textMuted, fontSize: 13 }}>
              Platform scope · {user.email}
            </Text>
            <PrimaryButton title="Open Founder Dashboard" onPress={() => router.push('/founder')} />
          </Card>
        </View>
      ) : null}

      {/* Floating Feedback Banner if active */}
      {feedback || error ? (
        <View
          pointerEvents="box-none"
          style={[styles.toastWrap, { bottom: Math.max(insets.bottom, 14) + 74 }]}
        >
          {feedback ? <Banner text={feedback} tone="success" /> : null}
          {error ? <Banner text={error} tone="error" /> : null}
        </View>
      ) : null}

      {/* ONE Elegant Floating Menu Button (Bottom-Right Corner) */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open CampusLine shortcuts and account menu"
        onPress={() => setMenuOpen(true)}
        style={({ pressed }) => [
          styles.fab,
          { bottom: Math.max(insets.bottom, 14) + 10 },
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.fabGlyph}>☰</Text>
        <Text style={styles.fabLabel}>Menu</Text>
        {unreadCount > 0 ? <View style={styles.fabDot} /> : null}
      </Pressable>

      {/* Dismissible Bottom Sheet: Secondary Destinations, Role Tools, Alerts & Safety Directory */}
      <Modal
        visible={menuOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setMenuOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} />
          <View
            style={[
              styles.sheetCard,
              {
                backgroundColor: isDark ? '#0D1128' : '#FBF9FF',
                borderColor: isDark ? 'rgba(196,181,253,0.34)' : palette.border,
                paddingBottom: Math.max(insets.bottom, 14) + 8,
              },
            ]}
          >
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.sheetTitle, { color: palette.text }]}>Explore CampusLine</Text>
                <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                  {user.email} · {user.role}
                </Text>
              </View>
              <Pressable onPress={() => setMenuOpen(false)} hitSlop={10}>
                <Text style={{ color: palette.textMuted, fontSize: 18, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.sheetScroll}
            >
              {/* Faculty / Founder Role Desk */}
              {user.role === 'faculty_mgmt' ? (
                <View style={styles.roleRow}>
                  <Pressable
                    onPress={() => navFromMenu(() => router.push('/(manage)/manage-clubs'))}
                    style={[styles.roleBtn, { backgroundColor: '#5B21B6' }]}
                  >
                    <Text style={styles.roleBtnText}>Manage Clubs</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => navFromMenu(() => router.push('/(manage)/manage-events'))}
                    style={[styles.roleBtn, { backgroundColor: '#B45309' }]}
                  >
                    <Text style={styles.roleBtnText}>Manage Events & QR</Text>
                  </Pressable>
                </View>
              ) : user.role === 'founder' ? (
                <PrimaryButton
                  title="Open Founder Dashboard"
                  onPress={() => navFromMenu(() => router.push('/founder'))}
                />
              ) : null}

              {/* Secondary Destinations Grid */}
              {shortcuts.length > 0 ? (
                <View style={styles.grid}>
                  {shortcuts.map((item) => (
                    <Pressable
                      key={item.label}
                      onPress={() => navFromMenu(item.onPress)}
                      style={({ pressed }) => [
                        styles.gridTile,
                        {
                          backgroundColor: palette.surface,
                          borderColor: palette.border,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <View style={[styles.tileDot, { backgroundColor: item.color }]} />
                      <Text style={[styles.tileLabel, { color: palette.text }]} numberOfLines={1}>
                        {item.label}
                      </Text>
                      <Text style={{ color: palette.textMuted, fontSize: 11 }} numberOfLines={1}>
                        {item.sub}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {/* Recent Announcements Preview (real GET /notifications) */}
              <View style={[styles.sectionBox, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                <View style={styles.sheetHeader}>
                  <Text style={[styles.sectionTitle, { color: palette.text }]}>
                    Announcements{unreadCount > 0 ? ` (${unreadCount} unread)` : ''}
                  </Text>
                  {isActiveCollegeMember ? (
                    <Pressable onPress={() => navFromMenu(() => router.push('/(student)/notifications'))}>
                      <Text style={{ color: palette.primary, fontSize: 12, fontWeight: '700' }}>
                        Inbox →
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
                {notifications.length === 0 ? (
                  <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                    No recent announcements or alerts.
                  </Text>
                ) : (
                  notifications.slice(0, 3).map((n) => (
                    <View key={n.id} style={[styles.noteRow, { borderColor: palette.border }]}>
                      <Text style={{ color: palette.text, fontWeight: n.read_at ? '600' : '800', fontSize: 12.5 }}>
                        {!n.read_at ? '● ' : ''}{n.title}
                      </Text>
                      <Text style={{ color: palette.textMuted, fontSize: 12 }} numberOfLines={2}>
                        {n.body}
                      </Text>
                    </View>
                  ))
                )}
              </View>

              {/* Preserved Inline Account & Safety Directory (/directory & /reports backend endpoints) */}
              <View style={[styles.sectionBox, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                <Pressable onPress={() => setShowSafety((v) => !v)} style={styles.sheetHeader}>
                  <Text style={[styles.sectionTitle, { color: palette.text }]}>
                    {isActiveCollegeMember ? 'Account & Safety Directory' : 'Account Summary'}
                  </Text>
                  <Text style={{ color: palette.primary, fontSize: 12, fontWeight: '700' }}>
                    {showSafety ? 'Hide' : 'Expand'}
                  </Text>
                </Pressable>
                {showSafety ? (
                  <View style={{ gap: 8 }}>
                    <Text style={{ color: palette.textMuted, fontSize: 12.5, lineHeight: 19 }}>
                      Status: {user.status}
                      {user.college ? ` · ${user.college.name} (${user.college.timezone})` : ''}
                    </Text>
                    {isActiveCollegeMember ? (
                      <>
                        <Field
                          label="Search college users (safety reporting)"
                          value={query}
                          onChangeText={setQuery}
                          placeholder="Name or college email"
                        />
                        <PrimaryButton title="Search Directory" variant="secondary" onPress={searchDir} />
                        {directory.map((d) => (
                          <View key={d.id} style={[styles.dirRow, { borderColor: palette.border }]}>
                            <View style={{ flex: 1 }}>
                              <Text style={{ color: palette.text, fontWeight: '600', fontSize: 13 }}>{d.name}</Text>
                              <Text style={{ color: palette.textMuted, fontSize: 11.5 }}>{d.email}</Text>
                            </View>
                            <PrimaryButton title="Report" variant="danger" onPress={() => setReportTarget(d)} />
                          </View>
                        ))}
                        {reportTarget ? (
                          <View style={{ gap: 8 }}>
                            <Field
                              label={`Reason for reporting ${reportTarget.name}`}
                              value={reportReason}
                              onChangeText={setReportReason}
                              placeholder="Suspected not belonging to college"
                            />
                            <PrimaryButton title="Submit Report" variant="danger" onPress={submitReport} />
                          </View>
                        ) : null}
                      </>
                    ) : null}
                  </View>
                ) : null}
              </View>

              <PrimaryButton
                title="Log Out"
                variant="secondary"
                onPress={async () => {
                  setMenuOpen(false);
                  await logout();
                  router.replace('/');
                }}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Newspaper Office — Live Club Forums Picker Modal */}
      <Modal
        visible={forumsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setForumsOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: palette.text }]}>
                Newspaper Office · Forums
              </Text>
              <Pressable onPress={() => setForumsOpen(false)} hitSlop={8}>
                <Text style={{ color: palette.textMuted, fontSize: 16, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </View>
            <Text style={{ color: palette.textMuted, fontSize: 12.5, lineHeight: 18 }}>
              Choose a club to enter its forums. Clubs you belong to appear first.
            </Text>

            {forumsError ? <Banner tone="error" text={forumsError} /> : null}

            {forumsLoading ? (
              <View style={styles.modalCenter}>
                <ActivityIndicator color={palette.primary} />
              </View>
            ) : forumChoices.length === 0 ? (
              <View style={{ gap: 10 }}>
                <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                  No active clubs available yet. Visit the Railway Station to discover clubs.
                </Text>
                <PrimaryButton
                  title="Go to Railway Station (Clubs)"
                  onPress={() => {
                    setForumsOpen(false);
                    router.push('/(student)/clubs');
                  }}
                />
              </View>
            ) : (
              <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 8 }}>
                {!hasJoinedForumClub && user.role === 'student' ? (
                  <Banner
                    tone="info"
                    text="You have not joined a club yet — browse public forums below or join a club at the Railway Station."
                  />
                ) : null}
                {forumChoices.map((c) => (
                  <Pressable
                    key={c.id}
                    onPress={() => {
                      setForumsOpen(false);
                      router.push({
                        pathname: '/(student)/forums/[clubId]',
                        params: { clubId: c.id },
                      });
                    }}
                    style={[
                      styles.forumChoice,
                      {
                        backgroundColor: palette.surfaceAlt,
                        borderColor: c.isMember ? '#7C3AED' : palette.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: palette.text, fontWeight: '800', fontSize: 14 }} numberOfLines={1}>
                        {c.name}
                      </Text>
                      <Text style={{ color: palette.textMuted, fontSize: 11.5 }}>{c.category}</Text>
                    </View>
                    {c.isMember ? (
                      <View style={styles.memberBadge}>
                        <Text style={styles.memberBadgeText}>MEMBER</Text>
                      </View>
                    ) : (
                      <Text style={{ color: palette.primary, fontSize: 12, fontWeight: '700' }}>Open →</Text>
                    )}
                  </Pressable>
                ))}
              </ScrollView>
            )}

            <PrimaryButton
              title="Browse All Clubs"
              variant="secondary"
              onPress={() => {
                setForumsOpen(false);
                router.push('/(student)/clubs');
              }}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0F26', position: 'relative' },
  floatingTop: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    zIndex: 20,
  },
  greetingPill: {
    flexShrink: 1,
    backgroundColor: 'rgba(11, 14, 36, 0.72)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.42)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 1,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  brandMark: { color: '#FDE047', fontSize: 9, fontWeight: '900', letterSpacing: 1.1 },
  collegeTiny: { color: '#CBD5E1', fontSize: 10, fontWeight: '600', flexShrink: 1 },
  greetingText: { color: '#FFFFFF', fontSize: 15.5, fontWeight: '900' },
  topRightActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  floatCircle: {
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(11, 14, 36, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatCircleText: { color: '#F8FAFC', fontSize: 11.5, fontWeight: '800' },
  avatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#5B21B6',
    borderWidth: 1.6,
    borderColor: '#FDE047',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  avatarText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '900' },
  unreadDot: {
    position: 'absolute',
    top: -1,
    right: -1,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#EF4444',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  founderFloat: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: '38%',
    maxWidth: 460,
    alignSelf: 'center',
    zIndex: 18,
  },
  toastWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    gap: 6,
    zIndex: 25,
  },
  fab: {
    position: 'absolute',
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 18, 44, 0.88)',
    borderWidth: 1.5,
    borderColor: '#FBBF24',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 11,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 12,
    elevation: 12,
    zIndex: 30,
  },
  fabGlyph: { color: '#FDE047', fontSize: 16, fontWeight: '900' },
  fabLabel: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '900', letterSpacing: 0.3 },
  fabDot: {
    position: 'absolute',
    top: -2,
    right: -2,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: '#EF4444',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  pressed: { opacity: 0.84, transform: [{ scale: 0.96 }] },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 22, 0.62)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    maxHeight: '82%',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: 1.2,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 10,
  },
  sheetHandle: {
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(148,163,184,0.55)',
    alignSelf: 'center',
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  sheetTitle: { fontSize: 17, fontWeight: '900' },
  sheetScroll: { gap: 12, paddingBottom: 14 },
  roleRow: { flexDirection: 'row', gap: 8 },
  roleBtn: { flex: 1, borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  roleBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  gridTile: { width: '48.5%', borderRadius: 14, borderWidth: 1, padding: 11, gap: 3 },
  tileDot: { width: 8, height: 8, borderRadius: 4, marginBottom: 2 },
  tileLabel: { fontSize: 13.5, fontWeight: '800' },
  sectionBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: '800' },
  noteRow: { borderTopWidth: 1, paddingTop: 7, gap: 2 },
  dirRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8, borderTopWidth: 1 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 9, 24, 0.72)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 12,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalCenter: { paddingVertical: 24, alignItems: 'center' },
  forumChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.2,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  memberBadge: {
    backgroundColor: '#5B21B6',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  memberBadgeText: { color: '#FFFFFF', fontSize: 9.5, fontWeight: '800' },
});
