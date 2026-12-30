import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ApiError } from '../api/http';
import { eventsApi } from '../api/services/eventsApi';
import {
  festsSocialApi,
  TeammatePostOut,
  TeammateRequestsOut,
} from '../api/services/festsSocialApi';
import type { EventOut, TeamOut } from '../api/types';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  eventId: string | null;
  onClose: () => void;
  /** Retained for prop compatibility; Backend V1 has no other-user profile view endpoint. */
  onViewProfile?: (userId: string) => void;
}

type ModalTab = 'teams' | 'finder' | 'requests';

/**
 * P1 Event Teams & Teammate Finder (Backend V1):
 * - Event Teams: `GET/POST /api/v1/events/{id}/teams`, `POST /events/{id}/teams/join`, `DELETE /events/{id}/teams/{tid}/leave`.
 * - Teammate Finder: `GET/POST /api/v1/teammates`, `PATCH /teammates/{id}/close`,
 *   `GET /teammates/requests`, `POST /teammates/{id}/requests`, `POST /teammates/requests/{id}/decision`.
 * - Respects student-only mutation gates, `is_team_event`, `team_max_size`, and paid-registration leave guards.
 */
export const TeammatesModal: React.FC<Props> = ({ eventId, onClose }) => {
  const { theme } = useTheme();
  const { user, offlineMode } = useAuth();
  const isStudent = user?.role === 'student';
  const isFounder = user?.role === 'founder';

  const [tab, setTab] = useState<ModalTab>('teams');
  const [eventInfo, setEventInfo] = useState<EventOut | null>(null);
  const [teams, setTeams] = useState<TeamOut[]>([]);
  const [posts, setPosts] = useState<TeammatePostOut[]>([]);
  const [requests, setRequests] = useState<TeammateRequestsOut>({ incoming: [], outgoing: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // Event team create / join forms
  const [newTeamName, setNewTeamName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [teamBusy, setTeamBusy] = useState(false);

  // Teammate Finder filter + create post form
  const [scopeThisEvent, setScopeThisEvent] = useState(true);
  const [showNewPost, setShowNewPost] = useState(false);
  const [pTitle, setPTitle] = useState('');
  const [pLookingFor, setPLookingFor] = useState('');
  const [pSkills, setPSkills] = useState('');
  const [pMaxSize, setPMaxSize] = useState('');
  const [pAttachEvent, setPAttachEvent] = useState(true);
  const [postBusy, setPostBusy] = useState(false);

  // Per-post join request note
  const [requestTargetId, setRequestTargetId] = useState<string | null>(null);
  const [requestNote, setRequestNote] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!eventId || !user || isFounder) return;
    setLoading(true);
    setError(null);
    try {
      const [ev, teamList, postList, reqData] = await Promise.all([
        eventsApi.getEvent(eventId),
        eventsApi.listTeams(eventId).catch(() => [] as TeamOut[]),
        festsSocialApi.listTeammates(),
        isStudent
          ? festsSocialApi.listMyTeammateRequests().catch(() => ({ incoming: [], outgoing: [] }))
          : Promise.resolve({ incoming: [], outgoing: [] }),
      ]);
      setEventInfo(ev);
      setTeams(teamList);
      setPosts(postList);
      setRequests(reqData);
      if (!ev.is_team_event) {
        setTab((prev) => (prev === 'teams' ? 'finder' : prev));
      }
    } catch (e: any) {
      setError(
        e instanceof ApiError && e.isNetworkError
          ? 'You appear to be offline. Connect to load teams and teammate posts.'
          : e?.message || 'Could not load teams and teammate finder.'
      );
    } finally {
      setLoading(false);
    }
  }, [eventId, user, isFounder, isStudent]);

  useEffect(() => {
    if (eventId) {
      setBanner(null);
      setNewTeamName('');
      setInviteCode('');
      setShowNewPost(false);
      setRequestTargetId(null);
      setTab('teams');
      loadAll();
    }
  }, [eventId, loadAll]);

  const myTeam = useMemo(
    () => (user ? teams.find((t) => t.member_ids.includes(user.id)) || null : null),
    [teams, user]
  );

  const visiblePosts = useMemo(() => {
    if (!scopeThisEvent || !eventId) return posts;
    return posts.filter((p) => p.event_id === eventId);
  }, [posts, scopeThisEvent, eventId]);

  const outgoingByPostId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const r of requests.outgoing) map[r.post_id] = r.status;
    return map;
  }, [requests.outgoing]);

  const handleCreateTeam = async () => {
    if (!eventId) return;
    if (newTeamName.trim().length < 2) {
      setBanner({ ok: false, text: 'Team name must be at least 2 characters.' });
      return;
    }
    setTeamBusy(true);
    setBanner(null);
    try {
      const created = await eventsApi.createTeam(eventId, newTeamName.trim());
      setNewTeamName('');
      setBanner({ ok: true, text: `Team "${created.name}" created! Share invite code: ${created.invite_code}` });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not create team.' });
    } finally {
      setTeamBusy(false);
    }
  };

  const handleJoinTeam = async () => {
    if (!eventId) return;
    const code = inviteCode.trim().toUpperCase();
    if (code.length < 4) {
      setBanner({ ok: false, text: 'Enter a valid team invite code (at least 4 characters).' });
      return;
    }
    setTeamBusy(true);
    setBanner(null);
    try {
      const joined = await eventsApi.joinTeam(eventId, code);
      setInviteCode('');
      setBanner({ ok: true, text: `Joined team "${joined.name}"!` });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not join team with that invite code.' });
    } finally {
      setTeamBusy(false);
    }
  };

  const handleLeaveTeam = async (teamId: string) => {
    if (!eventId) return;
    setTeamBusy(true);
    setBanner(null);
    try {
      await eventsApi.leaveTeam(eventId, teamId);
      setBanner({ ok: true, text: 'Left the team.' });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not leave team.' });
    } finally {
      setTeamBusy(false);
    }
  };

  const handleCreatePost = async () => {
    if (pTitle.trim().length < 2 || pLookingFor.trim().length < 2) {
      setBanner({ ok: false, text: 'Enter a title and who you are looking for (min 2 chars each).' });
      return;
    }
    const maxNum = pMaxSize.trim() ? parseInt(pMaxSize, 10) : null;
    if (maxNum !== null && (isNaN(maxNum) || maxNum < 2 || maxNum > 20)) {
      setBanner({ ok: false, text: 'Max team size must be between 2 and 20.' });
      return;
    }
    setPostBusy(true);
    setBanner(null);
    try {
      const skills = pSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);
      await festsSocialApi.createTeammatePost({
        event_id: pAttachEvent ? eventId : null,
        title: pTitle.trim().slice(0, 140),
        looking_for: pLookingFor.trim().slice(0, 240),
        skills,
        max_team_size: maxNum,
      });
      setPTitle('');
      setPLookingFor('');
      setPSkills('');
      setPMaxSize('');
      setShowNewPost(false);
      setBanner({ ok: true, text: 'Teammate post published!' });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not publish teammate post.' });
    } finally {
      setPostBusy(false);
    }
  };

  const handleClosePost = async (postId: string) => {
    setActionBusyId(postId);
    setBanner(null);
    try {
      await festsSocialApi.closeTeammatePost(postId);
      setBanner({ ok: true, text: 'Teammate post closed.' });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not close post.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSendRequest = async (postId: string) => {
    setActionBusyId(postId);
    setBanner(null);
    try {
      await festsSocialApi.sendTeammateRequest(postId, requestNote.trim().slice(0, 300));
      setRequestTargetId(null);
      setRequestNote('');
      setBanner({ ok: true, text: 'Teammate request sent!' });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not send teammate request.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDecideRequest = async (reqId: string, decision: 'accepted' | 'declined') => {
    setActionBusyId(reqId);
    setBanner(null);
    try {
      await festsSocialApi.decideTeammateRequest(reqId, decision);
      setBanner({ ok: true, text: `Request ${decision}.` });
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not update request.' });
    } finally {
      setActionBusyId(null);
    }
  };

  if (!eventId) return null;

  const pendingIncomingCount = requests.incoming.filter((r) => r.status === 'pending').length;

  return (
    <Modal visible={Boolean(eventId)} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose} accessibilityLabel="Close Teams and Teammates">
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: '#7C3AED', letterSpacing: 1.2 }}>
              EVENT TEAMS &amp; TEAMMATE FINDER
            </Text>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }} numberOfLines={1}>
              {eventInfo?.title || 'Teammates'}
            </Text>
          </View>
        </View>

        {isFounder ? (
          <View style={styles.center}>
            <Ionicons name="people-outline" size={38} color={theme.textMuted} />
            <Text style={{ color: theme.text, fontWeight: '900', fontSize: 16, marginTop: 10 }}>
              College member account required
            </Text>
            <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 6 }}>
              Founder accounts cannot join college event teams or teammate listings.
            </Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={styles.body}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={loadAll} tintColor="#7C3AED" />}
          >
            {/* Tab Bar */}
            <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={styles.tabRow}>
              {[
                { key: 'teams' as const, label: `Event Teams (${teams.length})` },
                { key: 'finder' as const, label: `Finder (${visiblePosts.length})` },
                ...(isStudent
                  ? [{ key: 'requests' as const, label: `Requests${pendingIncomingCount ? ` (${pendingIncomingCount})` : ''}` }]
                  : []),
              ].map((t) => (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setTab(t.key)}
                  style={[styles.tabBtn, tab === t.key && { backgroundColor: '#7C3AED' }]}
                >
                  <Text style={{ color: tab === t.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </LiquidGlassCard>

            {offlineMode && (
              <Text style={{ color: theme.warning, fontWeight: '800', fontSize: 12 }}>
                Offline mode — team actions require an internet connection.
              </Text>
            )}

            {!isStudent && (
              <View style={[styles.infoBox, { borderColor: theme.border, backgroundColor: theme.card }]}>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                  Read-only view: only active student accounts can create/join teams or send teammate requests.
                </Text>
              </View>
            )}

            {banner && (
              <View
                style={[
                  styles.bannerBox,
                  {
                    backgroundColor: banner.ok ? 'rgba(5,150,105,0.14)' : 'rgba(220,38,38,0.14)',
                    borderColor: banner.ok ? '#059669' : '#DC2626',
                  },
                ]}
              >
                <Text style={{ color: banner.ok ? theme.success : theme.danger, fontWeight: '800', fontSize: 12.5 }}>
                  {banner.text}
                </Text>
              </View>
            )}

            {error && (
              <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={{ padding: 14, gap: 6 }}>
                <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 13 }}>{error}</Text>
                <TouchableOpacity onPress={loadAll}>
                  <Text style={{ color: theme.primary, fontWeight: '900' }}>Retry</Text>
                </TouchableOpacity>
              </LiquidGlassCard>
            )}

            {loading && !eventInfo ? (
              <ActivityIndicator size="large" color="#7C3AED" style={{ marginTop: 32 }} />
            ) : (
              <>
                {/* TAB 1: EVENT TEAMS */}
                {tab === 'teams' && (
                  <>
                    {eventInfo && !eventInfo.is_team_event ? (
                      <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 20, gap: 6 }}>
                        <Text style={{ color: theme.text, fontWeight: '900', fontSize: 15 }}>Individual Event</Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                          This event does not use teams. You can still browse the campus Teammate Finder tab.
                        </Text>
                      </LiquidGlassCard>
                    ) : (
                      <>
                        {/* Current Student Team (Pinned on Top) */}
                        {myTeam ? (
                          <LiquidGlassCard isDark={theme.isDark} radius={20} accentBorder="#7C3AED" contentStyle={{ padding: 16, gap: 10 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#7C3AED', letterSpacing: 1 }}>
                                YOUR EVENT TEAM
                              </Text>
                              <View style={[styles.badge, { backgroundColor: 'rgba(5,150,105,0.16)' }]}>
                                <Text style={{ color: '#059669', fontWeight: '900', fontSize: 11 }}>
                                  {myTeam.member_ids.length}
                                  {eventInfo?.team_max_size ? ` / ${eventInfo.team_max_size}` : ''} MEMBERS
                                </Text>
                              </View>
                            </View>
                            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>{myTeam.name}</Text>
                            <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                              Role: {myTeam.leader_user_id === user?.id ? 'Team Leader' : 'Team Member'}
                            </Text>
                            {myTeam.leader_user_id === user?.id && myTeam.invite_code !== 'HIDDEN' ? (
                              <View style={[styles.codeBox, { backgroundColor: theme.bgElevated, borderColor: '#7C3AED' }]}>
                                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                                  SHARE INVITE CODE WITH TEAMMATES
                                </Text>
                                <Text style={{ fontSize: 20, fontWeight: '900', color: '#7C3AED', letterSpacing: 2.5 }}>
                                  {myTeam.invite_code}
                                </Text>
                              </View>
                            ) : (
                              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                                Only the team leader can view and share the invite code.
                              </Text>
                            )}
                            {isStudent && (
                              <TouchableOpacity
                                disabled={teamBusy || offlineMode}
                                onPress={() => handleLeaveTeam(myTeam.id)}
                                style={[styles.outlineBtn, { borderColor: theme.danger }]}
                              >
                                {teamBusy ? (
                                  <ActivityIndicator color={theme.danger} size="small" />
                                ) : (
                                  <Text style={{ color: theme.danger, fontWeight: '900', fontSize: 12.5 }}>
                                    Leave Team
                                  </Text>
                                )}
                              </TouchableOpacity>
                            )}
                          </LiquidGlassCard>
                        ) : isStudent ? (
                          <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 16, gap: 12 }}>
                            <Text style={[styles.secHead, { color: theme.text }]}>
                              Create or Join a Team{eventInfo?.team_max_size ? ` (Max ${eventInfo.team_max_size})` : ''}
                            </Text>
                            <View style={{ gap: 8 }}>
                              <TextInput
                                value={newTeamName}
                                onChangeText={setNewTeamName}
                                placeholder="New team name (2–120 chars)"
                                maxLength={120}
                                placeholderTextColor={theme.textMuted}
                                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                              />
                              <TouchableOpacity
                                disabled={teamBusy || offlineMode}
                                onPress={handleCreateTeam}
                                style={[styles.primaryBtn, { backgroundColor: '#7C3AED', opacity: teamBusy || offlineMode ? 0.5 : 1 }]}
                              >
                                {teamBusy ? (
                                  <ActivityIndicator color="#FFF" />
                                ) : (
                                  <Text style={{ color: '#FFF', fontWeight: '900' }}>Create Team &amp; Get Invite Code</Text>
                                )}
                              </TouchableOpacity>
                            </View>

                            <View style={{ height: 1, backgroundColor: theme.border }} />

                            <View style={{ gap: 8 }}>
                              <TextInput
                                value={inviteCode}
                                onChangeText={setInviteCode}
                                placeholder="Enter team invite code (e.g. A1B2C3D4)"
                                autoCapitalize="characters"
                                maxLength={24}
                                placeholderTextColor={theme.textMuted}
                                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                              />
                              <TouchableOpacity
                                disabled={teamBusy || offlineMode}
                                onPress={handleJoinTeam}
                                style={[styles.outlineBtn, { borderColor: '#7C3AED' }]}
                              >
                                <Text style={{ color: '#7C3AED', fontWeight: '900' }}>Join Team by Code</Text>
                              </TouchableOpacity>
                            </View>
                          </LiquidGlassCard>
                        ) : null}

                        {/* All Registered Teams for this Event */}
                        <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 8 }}>
                          <Text style={[styles.secHead, { color: theme.text }]}>
                            Teams in this Event ({teams.length})
                          </Text>
                          {teams.length === 0 ? (
                            <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                              No teams created for this event yet.
                            </Text>
                          ) : (
                            teams.map((t) => (
                              <View key={t.id} style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated }]}>
                                <View style={{ flex: 1 }}>
                                  <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14 }}>{t.name}</Text>
                                  <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                                    {t.member_ids.length}
                                    {eventInfo?.team_max_size ? ` / ${eventInfo.team_max_size}` : ''} members
                                    {t.member_ids.includes(user?.id || '') ? ' · Your Team' : ''}
                                  </Text>
                                </View>
                              </View>
                            ))
                          )}
                        </LiquidGlassCard>
                      </>
                    )}
                  </>
                )}

                {/* TAB 2: TEAMMATE FINDER */}
                {tab === 'finder' && (
                  <>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {[
                          { v: true, l: 'This Event' },
                          { v: false, l: 'All Campus' },
                        ].map((opt) => (
                          <TouchableOpacity
                            key={opt.l}
                            onPress={() => setScopeThisEvent(opt.v)}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: scopeThisEvent === opt.v ? '#7C3AED' : theme.card,
                                borderColor: scopeThisEvent === opt.v ? '#7C3AED' : theme.border,
                              },
                            ]}
                          >
                            <Text style={{ color: scopeThisEvent === opt.v ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                              {opt.l}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                      {isStudent && !offlineMode && (
                        <TouchableOpacity
                          onPress={() => setShowNewPost((v) => !v)}
                          style={[styles.chip, { backgroundColor: theme.primary, borderColor: theme.primary }]}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>
                            {showNewPost ? 'Cancel' : '+ Post'}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>

                    {showNewPost && isStudent && (
                      <LiquidGlassCard isDark={theme.isDark} radius={20} accentBorder="#7C3AED" contentStyle={{ padding: 14, gap: 10 }}>
                        <Text style={[styles.secHead, { color: theme.text }]}>Create Teammate Post</Text>
                        <TextInput
                          value={pTitle}
                          onChangeText={setPTitle}
                          placeholder="Title (e.g. Need ML + UI teammate for Hackathon)"
                          maxLength={140}
                          placeholderTextColor={theme.textMuted}
                          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                        />
                        <TextInput
                          value={pLookingFor}
                          onChangeText={setPLookingFor}
                          placeholder="Who are you looking for? (2–240 chars)"
                          maxLength={240}
                          multiline
                          placeholderTextColor={theme.textMuted}
                          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated, minHeight: 56 }]}
                        />
                        <TextInput
                          value={pSkills}
                          onChangeText={setPSkills}
                          placeholder="Skills (comma-separated, e.g. React, Python, Figma)"
                          placeholderTextColor={theme.textMuted}
                          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                        />
                        <TextInput
                          value={pMaxSize}
                          onChangeText={setPMaxSize}
                          keyboardType="numeric"
                          placeholder="Target team size (optional, 2–20)"
                          placeholderTextColor={theme.textMuted}
                          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                        />
                        <View style={styles.switchRow}>
                          <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>Attach to this event</Text>
                          <Switch value={pAttachEvent} onValueChange={setPAttachEvent} />
                        </View>
                        <TouchableOpacity
                          disabled={postBusy}
                          onPress={handleCreatePost}
                          style={[styles.primaryBtn, { backgroundColor: '#7C3AED', opacity: postBusy ? 0.6 : 1 }]}
                        >
                          {postBusy ? (
                            <ActivityIndicator color="#FFF" />
                          ) : (
                            <Text style={{ color: '#FFF', fontWeight: '900' }}>Publish Listing</Text>
                          )}
                        </TouchableOpacity>
                      </LiquidGlassCard>
                    )}

                    {visiblePosts.length === 0 ? (
                      <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 24, alignItems: 'center', gap: 6 }}>
                        <Ionicons name="people-outline" size={32} color={theme.textMuted} />
                        <Text style={{ color: theme.text, fontWeight: '900' }}>No open teammate posts</Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12.5, textAlign: 'center' }}>
                          {scopeThisEvent
                            ? 'Switch to All Campus or create a listing for this event.'
                            : 'No students have posted teammate listings yet.'}
                        </Text>
                      </LiquidGlassCard>
                    ) : (
                      visiblePosts.map((p) => {
                        const isMine = p.user_id === user?.id;
                        const existingStatus = outgoingByPostId[p.id];
                        const isBusy = actionBusyId === p.id;
                        return (
                          <LiquidGlassCard key={p.id} isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 8 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 15.5, fontWeight: '900', color: theme.text }}>{p.title}</Text>
                                <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                                  By {p.author_name}
                                  {p.max_team_size ? ` · Up to ${p.max_team_size} members` : ''}
                                </Text>
                              </View>
                              {isMine && (
                                <View style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
                                  <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 10.5 }}>YOUR POST</Text>
                                </View>
                              )}
                            </View>
                            <Text style={{ color: theme.text, fontSize: 13 }}>{p.looking_for}</Text>
                            {p.skills.length > 0 && (
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {p.skills.map((s, idx) => (
                                  <View key={`${s}-${idx}`} style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
                                    <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>{s}</Text>
                                  </View>
                                ))}
                              </View>
                            )}

                            {isStudent && isMine ? (
                              <TouchableOpacity
                                disabled={isBusy || offlineMode}
                                onPress={() => handleClosePost(p.id)}
                                style={[styles.outlineBtn, { borderColor: theme.danger, alignSelf: 'flex-start', paddingHorizontal: 14 }]}
                              >
                                {isBusy ? (
                                  <ActivityIndicator color={theme.danger} size="small" />
                                ) : (
                                  <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12 }}>Close Listing</Text>
                                )}
                              </TouchableOpacity>
                            ) : isStudent && existingStatus ? (
                              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>
                                Request sent · Status: {existingStatus.toUpperCase()}
                              </Text>
                            ) : isStudent ? (
                              requestTargetId === p.id ? (
                                <View style={{ gap: 8 }}>
                                  <TextInput
                                    value={requestNote}
                                    onChangeText={setRequestNote}
                                    placeholder="Short intro note (optional, max 300 chars)"
                                    maxLength={300}
                                    placeholderTextColor={theme.textMuted}
                                    style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                                  />
                                  <View style={{ flexDirection: 'row', gap: 8 }}>
                                    <TouchableOpacity
                                      onPress={() => setRequestTargetId(null)}
                                      style={[styles.outlineBtn, { borderColor: theme.border, flex: 1 }]}
                                    >
                                      <Text style={{ color: theme.text, fontWeight: '800', fontSize: 12 }}>Cancel</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                      disabled={isBusy || offlineMode}
                                      onPress={() => handleSendRequest(p.id)}
                                      style={[styles.primaryBtn, { backgroundColor: '#7C3AED', flex: 1 }]}
                                    >
                                      {isBusy ? (
                                        <ActivityIndicator color="#FFF" size="small" />
                                      ) : (
                                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Send Request</Text>
                                      )}
                                    </TouchableOpacity>
                                  </View>
                                </View>
                              ) : (
                                <TouchableOpacity
                                  disabled={offlineMode}
                                  onPress={() => {
                                    setRequestTargetId(p.id);
                                    setRequestNote('');
                                  }}
                                  style={[styles.primaryBtn, { backgroundColor: '#7C3AED' }]}
                                >
                                  <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12.5 }}>Request to Join</Text>
                                </TouchableOpacity>
                              )
                            ) : null}
                          </LiquidGlassCard>
                        );
                      })
                    )}
                  </>
                )}

                {/* TAB 3: INCOMING & OUTGOING REQUESTS (STUDENTS) */}
                {tab === 'requests' && isStudent && (
                  <>
                    <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 10 }}>
                      <Text style={[styles.secHead, { color: theme.text }]}>
                        Incoming Requests ({requests.incoming.length})
                      </Text>
                      {requests.incoming.length === 0 ? (
                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No incoming teammate requests.</Text>
                      ) : (
                        requests.incoming.map((r) => {
                          const isBusy = actionBusyId === r.id;
                          return (
                            <View key={r.id} style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated, flexDirection: 'column', alignItems: 'stretch', gap: 6 }]}>
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                <Text style={{ fontWeight: '900', color: theme.text, fontSize: 13.5 }}>{r.requester_name}</Text>
                                <Text style={{ fontSize: 11, fontWeight: '900', color: r.status === 'accepted' ? '#059669' : r.status === 'declined' ? '#DC2626' : '#D97706' }}>
                                  {r.status.toUpperCase()}
                                </Text>
                              </View>
                              <Text style={{ fontSize: 12, color: theme.textMuted }}>Post: {r.post_title}</Text>
                              {r.note ? <Text style={{ fontSize: 12.5, color: theme.text }}>"{r.note}"</Text> : null}
                              {r.status === 'pending' && (
                                <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                                  <TouchableOpacity
                                    disabled={isBusy || offlineMode}
                                    onPress={() => handleDecideRequest(r.id, 'accepted')}
                                    style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                                  >
                                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Accept</Text>
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    disabled={isBusy || offlineMode}
                                    onPress={() => handleDecideRequest(r.id, 'declined')}
                                    style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                                  >
                                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Decline</Text>
                                  </TouchableOpacity>
                                </View>
                              )}
                            </View>
                          );
                        })
                      )}
                    </LiquidGlassCard>

                    <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 10 }}>
                      <Text style={[styles.secHead, { color: theme.text }]}>
                        Outgoing Requests ({requests.outgoing.length})
                      </Text>
                      {requests.outgoing.length === 0 ? (
                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>You have not sent any teammate requests yet.</Text>
                      ) : (
                        requests.outgoing.map((r) => (
                          <View key={r.id} style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated, flexDirection: 'column', alignItems: 'stretch', gap: 4 }]}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={{ fontWeight: '900', color: theme.text, fontSize: 13.5 }}>{r.post_title}</Text>
                              <Text style={{ fontSize: 11, fontWeight: '900', color: r.status === 'accepted' ? '#059669' : r.status === 'declined' ? '#DC2626' : '#D97706' }}>
                                {r.status.toUpperCase()}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 12, color: theme.textMuted }}>Post Owner: {r.owner_name}</Text>
                            {r.note ? <Text style={{ fontSize: 12, color: theme.text }}>Your note: "{r.note}"</Text> : null}
                          </View>
                        ))
                      )}
                    </LiquidGlassCard>
                  </>
                )}
              </>
            )}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  body: { padding: 16, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 60 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  tabRow: { flexDirection: 'row', padding: 4, gap: 6 },
  tabBtn: { flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: 'center' },
  infoBox: { padding: 12, borderRadius: 14, borderWidth: 1 },
  bannerBox: { padding: 12, borderRadius: 14, borderWidth: 1 },
  secHead: { fontSize: 15.5, fontWeight: '900' },
  chip: { paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  badge: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  codeBox: { borderWidth: 1.5, borderRadius: 14, padding: 12, alignItems: 'center', gap: 4 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  primaryBtn: { paddingVertical: 11, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  outlineBtn: { paddingVertical: 10, borderRadius: 12, borderWidth: 1.4, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, alignItems: 'center' },
  rowCard: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 12, borderWidth: 1 },
});
