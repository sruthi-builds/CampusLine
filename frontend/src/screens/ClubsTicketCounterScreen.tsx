import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { pickLocalFile } from '../api/multipart';
import {
  buildClubApplicationAnswersPayload,
  clubsApi,
  extractClubFormOptions,
  formatClubApplicationError,
  resolveClubFormFieldKey,
} from '../api/services/clubsApi';
import { eventsApi } from '../api/services/eventsApi';
import { forumsDmApi } from '../api/services/forumsDmApi';
import type {
  AppointableClubRole,
  ClubApplicationOut,
  ClubDetailOut,
  ClubHandoverOut,
  ClubRoleInvitationOut,
  ClubRoleOut,
  ClubSummaryOut,
  ClubTeamOut,
  DirectoryUserOut,
  ForumOut,
} from '../api/types';
import { SpatialAudio } from '../audio/spatialAudio';
import { AuthImage } from '../components/AuthImage';
import { ClubHeadStudentQrScannerModal } from '../components/ClubHeadStudentQrScannerModal';
import { LiquidGlassCard, LiquidGlassPill, SplitFlapText } from '../components/LiquidGlass';
import { PlatformTrainTopView } from '../components/art/PlatformTrainTopView';
import { TicketCounterHeader } from '../components/art/TicketCounterArt';
import { TrainCarriageBackdrop } from '../components/art/TrainCarriageArt';
import { useAuth } from '../context/AuthContext';
import { useGraphicsSettings } from '../context/GraphicsSettingsContext';
import { useSync } from '../context/SyncContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';
import { TrainChatModal } from './TrainChatModal';

interface Props {
  onOpenClubEventsOnWheel: (club: { id: string; name: string }) => void;
  onOpenCreateEventForClub: (clubId: string) => void;
  paused?: boolean;
}

const FORUM_SECTIONS: Array<{
  key: string;
  label: string;
  color: string;
  match: (f: ForumOut) => boolean;
}> = [
  {
    key: 'open_club',
    label: 'OPEN CLUB FORUM (STUDENTS)',
    color: '#38BDF8',
    match: (f) => f.visibility === 'public' && f.forum_type === 'general',
  },
  {
    key: 'members',
    label: 'CLUB MEMBERS',
    color: '#10B981',
    match: (f) => f.forum_type === 'club_members',
  },
  {
    key: 'organizing',
    label: 'ORGANIZING & VERTICALS',
    color: '#FBBF24',
    match: (f) => f.forum_type === 'organizing' || f.forum_type === 'vertical',
  },
  {
    key: 'student_coord',
    label: 'STUDENT COORDINATION',
    color: '#A78BFA',
    match: (f) => f.forum_type === 'student_coordinators',
  },
  {
    key: 'faculty_coord',
    label: 'FACULTY COORDINATION',
    color: '#F472B6',
    match: (f) => f.forum_type === 'faculty_coordinators' || f.forum_type === 'college_faculty',
  },
  {
    key: 'other',
    label: 'OTHER PRIVATE FORUMS',
    color: '#94A3B8',
    match: (f) =>
      !(f.visibility === 'public' && f.forum_type === 'general') &&
      ![
        'club_members',
        'organizing',
        'vertical',
        'student_coordinators',
        'faculty_coordinators',
        'college_faculty',
      ].includes(f.forum_type),
  },
];

export const ClubsTicketCounterScreen: React.FC<Props> = ({
  onOpenClubEventsOnWheel,
  onOpenCreateEventForClub,
  paused = false,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { soundEnabled, setSoundEnabled } = useGraphicsSettings();
  const { domainTicks, refreshResponsibilities, bumpDomain } = useSync();

  const [clubs, setClubs] = useState<ClubSummaryOut[]>([]);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const [loading, setLoading] = useState(true);
  const clubSearchCtrl = useLatestAsyncController();

  // Ticket tear-off animation state
  const [tearingClub, setTearingClub] = useState<ClubSummaryOut | null>(null);
  const tearTimer = useRef<any>(null);

  useEffect(() => {
    return () => {
      if (tearTimer.current) clearTimeout(tearTimer.current);
    };
  }, []);

  // Handed ticket preview (Follow / Join / Apply / Enter Platform)
  const [ticketClub, setTicketClub] = useState<ClubDetailOut | null>(null);
  const [applyAnswers, setApplyAnswers] = useState<Record<string, any>>({});
  const [ticketBanner, setTicketBanner] = useState<{
    kind: 'ok' | 'error';
    text: string;
    suggestRefresh?: boolean;
  } | null>(null);
  const [ticketFormLoaded, setTicketFormLoaded] = useState(true);
  const [submittingApply, setSubmittingApply] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Incoming invitations & My Applications
  const [incomingHandovers, setIncomingHandovers] = useState<ClubHandoverOut[]>([]);
  const [myRoleInvites, setMyRoleInvites] = useState<ClubRoleInvitationOut[]>([]);
  const [myTeamInvites, setMyTeamInvites] = useState<any[]>([]);
  const [myApps, setMyApps] = useState<ClubApplicationOut[]>([]);
  const [showMyApps, setShowMyApps] = useState(false);

  // Selected Club -> 3D 40/60 Platform -> 3D Carriage Departure Board -> Single-backdrop TrainChatModal
  const [activeClub, setActiveClub] = useState<ClubSummaryOut | null>(null);
  const [clubDetail, setClubDetail] = useState<ClubDetailOut | null>(null);
  const [clubForums, setClubForums] = useState<ForumOut[]>([]);
  const [clubEventCount, setClubEventCount] = useState(0);
  const [insideTrainBoard, setInsideTrainBoard] = useState(false);
  const [openForum, setOpenForum] = useState<ForumOut | null>(null);
  const [sharedPlaneTick, setSharedPlaneTick] = useState(0);

  // Create Club (`college_admin` ONLY in Backend V1!)
  const [showCreateClub, setShowCreateClub] = useState(false);
  const [newClubName, setNewClubName] = useState('');
  const [newClubTagline, setNewClubTagline] = useState('');
  const [newClubDesc, setNewClubDesc] = useState('');
  const [newClubCategory, setNewClubCategory] = useState('General');
  const [newClubJoinMode, setNewClubJoinMode] = useState<'open' | 'application'>('application');
  const [newClubColor, setNewClubColor] = useState('#0EA5E9');
  const [createFacultyList, setCreateFacultyList] = useState<DirectoryUserOut[]>([]);
  const [createStudentList, setCreateStudentList] = useState<DirectoryUserOut[]>([]);
  const [newClubCoordIds, setNewClubCoordIds] = useState<string[]>([]);
  const [newClubAdvIds, setNewClubAdvIds] = useState<string[]>([]);
  const [newClubHeadIds, setNewClubHeadIds] = useState<string[]>([]);
  const [showHeadQrScanner, setShowHeadQrScanner] = useState(false);

  // Create Forum modal
  const [showCreateForum, setShowCreateForum] = useState(false);
  const [forumName, setForumName] = useState('');
  const [forumDesc, setForumDesc] = useState('');
  const [forumVis, setForumVis] = useState<'public' | 'private_visible' | 'private_hidden'>('private_visible');
  const [forumPosting, setForumPosting] = useState<'everyone' | 'admins_only'>('everyone');

  // Club Management modal
  const [showManage, setShowManage] = useState(false);
  const [members, setMembers] = useState<ClubRoleOut[]>([]);
  const [apps, setApps] = useState<ClubApplicationOut[]>([]);
  const [clubInvites, setClubInvites] = useState<ClubRoleInvitationOut[]>([]);
  const [clubHandovers, setClubHandovers] = useState<ClubHandoverOut[]>([]);
  const [clubTeams, setClubTeams] = useState<ClubTeamOut[]>([]);
  const [newVerticalName, setNewVerticalName] = useState('');
  const [newVerticalDesc, setNewVerticalDesc] = useState('');
  const [verticalInviteTeamId, setVerticalInviteTeamId] = useState('');
  const [verticalInvitePos, setVerticalInvitePos] = useState('vertical_member');
  const [logoTick, setLogoTick] = useState(0);
  const [logoUploading, setLogoUploading] = useState(false);
  const [dirSearch, setDirSearch] = useState('');
  const debouncedDirSearch = useDebouncedValue(dirSearch, 250);
  const [collegePeople, setCollegePeople] = useState<DirectoryUserOut[]>([]);
  const [roleTargetId, setRoleTargetId] = useState('');
  const [roleType, setRoleType] = useState<AppointableClubRole>('club_head');
  const [customTitle, setCustomTitle] = useState('Club Head');
  const [handoverToId, setHandoverToId] = useState('');
  const dirCtrl = useLatestAsyncController();

  const loadClubs = useCallback(async () => {
    const { signal, isLatest } = clubSearchCtrl.next();
    setLoading(true);
    try {
      const page = await clubsApi.listClubs({ q: debouncedSearch, limit: 100 }, signal);
      if (!isLatest()) return;
      setClubs(page.items || []);

      clubsApi.listMyRoleInvitations().then(setMyRoleInvites).catch(() => {});
      clubsApi.listMyTeamInvitations().then((rows) => setMyTeamInvites(Array.isArray(rows) ? rows : [])).catch(() => {});
      if (user?.role === 'faculty' || user?.role === 'college_admin') {
        clubsApi.listIncomingHandovers().then(setIncomingHandovers).catch(() => {});
      }
      if (user?.role === 'student') {
        clubsApi
          .listMyApplications()
          .then((p) => setMyApps(p.items || []))
          .catch(() => {});
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError' && isLatest()) setClubs([]);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [debouncedSearch, user?.role]);

  useEffect(() => {
    void loadClubs();
  }, [loadClubs, domainTicks.clubs]);

  useEffect(() => {
    if (!showCreateClub) return;
    forumsDmApi
      .searchDirectory('')
      .then((rows) => {
        setCreateFacultyList(rows.filter((u) => u.role === 'faculty'));
        setCreateStudentList(rows.filter((u) => u.role === 'student'));
      })
      .catch(() => {
        setCreateFacultyList([]);
        setCreateStudentList([]);
      });
  }, [showCreateClub]);

  useEffect(() => {
    if (!showManage) return;
    const { signal, isLatest } = dirCtrl.next();
    forumsDmApi
      .searchDirectory(debouncedDirSearch, signal)
      .then((rows) => {
        if (isLatest()) setCollegePeople(rows);
      })
      .catch(() => {});
  }, [showManage, debouncedDirSearch]);

  const refreshTicketClubForm = async (clubId: string, preserveAnswers = true) => {
    try {
      const detail = await clubsApi.getClub(clubId);
      setTicketClub(detail);
      setTicketFormLoaded(true);
      if (!preserveAnswers) {
        setApplyAnswers({});
      } else {
        // Keep matching answers for fields that still exist on the refreshed form
        const activeKeys = new Set(
          (detail.application_form_json || [])
            .map((q) => resolveClubFormFieldKey(q))
            .filter((k): k is string => Boolean(k))
        );
        setApplyAnswers((prev) => {
          const next: Record<string, any> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (activeKeys.has(k)) next[k] = v;
          }
          return next;
        });
      }
      setTicketBanner(null);
      return detail;
    } catch (e: unknown) {
      setTicketFormLoaded(false);
      const formatted = formatClubApplicationError(e);
      setTicketBanner({
        kind: 'error',
        text: `Could not load the latest club application form: ${formatted.message}`,
        suggestRefresh: true,
      });
      return null;
    }
  };

  const finishTearAndShowTicket = async (club: ClubSummaryOut) => {
    if (tearTimer.current) clearTimeout(tearTimer.current);
    setTearingClub(null);
    setApplyAnswers({});
    setTicketBanner(null);
    setStatusBanner(null);
    setSubmittingApply(false);
    try {
      const detail = await clubsApi.getClub(club.id);
      setTicketFormLoaded(true);
      setTicketClub(detail);
    } catch (e: unknown) {
      setTicketFormLoaded(false);
      const formatted = formatClubApplicationError(e);
      setTicketBanner({
        kind: 'error',
        text: `Could not load club form details: ${formatted.message}`,
        suggestRefresh: true,
      });
      setTicketClub({
        ...club,
        description: club.short_tagline || '',
        application_form_json: [],
        my_pending_application_id: null,
        created_by_user_id: '',
        created_at: '',
        updated_at: '',
      });
    }
  };

  const handleSelectClubBunch = (club: ClubSummaryOut) => {
    clubsApi.recordVisit(club.id).catch(() => {});
    setTearingClub(club);
    tearTimer.current = setTimeout(() => {
      void finishTearAndShowTicket(club);
    }, 1250);
  };

  const refreshForums = useCallback(async (clubId: string) => {
    try {
      const list = await forumsDmApi.listForums(clubId);
      setClubForums(list);
    } catch {
      setClubForums([]);
    }
  }, []);

  const enterClubPlatform = async (club: ClubSummaryOut) => {
    setTicketClub(null);
    setActiveClub(club);
    setInsideTrainBoard(false);
    setOpenForum(null);
    try {
      const [forumsList, evs, detail] = await Promise.all([
        forumsDmApi.listForums(club.id).catch(() => [] as ForumOut[]),
        eventsApi.listEvents({ club_id: club.id }).catch(() => []),
        clubsApi.getClub(club.id),
      ]);
      setClubForums(forumsList);
      setClubEventCount(evs.length);
      setClubDetail(detail);
    } catch {}
  };

  useEffect(() => {
    if (activeClub && domainTicks.forums > 0) {
      void refreshForums(activeClub.id);
    }
  }, [activeClub?.id, domainTicks.forums, refreshForums]);

  const openManageModal = async () => {
    if (!activeClub) return;
    setShowManage(true);
    setStatusBanner(null);
    try {
      const detail = await clubsApi.getClub(activeClub.id);
      setClubDetail(detail);
      const roles = detail.my_roles || [];
      const canSeePrivate =
        user?.role === 'college_admin' ||
        roles.some((r) =>
          ['faculty_coordinator', 'faculty_advisor', 'club_head', 'senior_core'].includes(r)
        );
      if (canSeePrivate) {
        const [memPage, appPage, invs, hovs, teamsList] = await Promise.all([
          clubsApi.listMembers(activeClub.id).catch(() => ({ items: [] as ClubRoleOut[], total: 0, limit: 100, offset: 0 })),
          clubsApi.listApplications(activeClub.id).catch(() => ({ items: [] as ClubApplicationOut[], total: 0, limit: 100, offset: 0 })),
          clubsApi.listClubInvitations(activeClub.id).catch(() => [] as ClubRoleInvitationOut[]),
          clubsApi.listClubHandovers(activeClub.id).catch(() => [] as ClubHandoverOut[]),
          clubsApi.listTeams(activeClub.id).catch(() => [] as ClubTeamOut[]),
        ]);
        setMembers(memPage.items || []);
        setApps(appPage.items || []);
        setClubInvites(invs);
        setClubHandovers(hovs);
        setClubTeams(Array.isArray(teamsList) ? teamsList : []);
      } else {
        const [myMems, teamsList] = await Promise.all([
          clubsApi.listMyMemberships().catch(() => []),
          clubsApi.listTeams(activeClub.id).catch(() => [] as ClubTeamOut[]),
        ]);
        setMembers(myMems.filter((m) => m.club_id === activeClub.id));
        setClubTeams(Array.isArray(teamsList) ? teamsList : []);
      }
    } catch (e: any) {
      setStatusBanner(e.message || 'Could not load club management details.');
    }
  };

  const activeRoles = useMemo(
    () => clubDetail?.my_roles || activeClub?.my_roles || [],
    [clubDetail?.my_roles, activeClub?.my_roles]
  );

  // ---------------- VIEW B: 3D PLATFORM & 3D CARRIAGE DEPARTURE BOARD ----------------
  if (activeClub) {
    const isFacCoord = activeRoles.includes('faculty_coordinator');
    const isClubHead = activeRoles.includes('club_head');
    const isCoord = isFacCoord || isClubHead || user?.role === 'college_admin';
    const canManageRoles = isFacCoord || user?.role === 'college_admin';
    const myMembershipRow = members.find((m) => m.user_id === user?.id && !m.removed_at);

    return (
      <View
        style={{ flex: 1, backgroundColor: theme.bg, position: 'relative', zIndex: 0, isolation: 'isolate' }}
        collapsable={false}
      >
        {!insideTrainBoard ? (
          <View style={{ flex: 1 }}>
            <PlatformTrainTopView
              isDark={theme.isDark}
              paused={paused || showManage || showCreateForum}
              clubName={activeClub.name}
              accentColor={activeClub.ticket_color || '#0EA5E9'}
              forumCount={clubForums.length}
              eventCount={clubEventCount}
              clubMetaSummary={`${activeClub.member_count} members · ${activeRoles[0]?.replace(/_/g, ' ') || 'Visitor'}${activeClub.payments_disabled ? ' · Free Events' : ''}`}
              onOpenForums={() => {
                SpatialAudio.playSplitFlapClack();
                setInsideTrainBoard(true);
              }}
              onOpenEvents={() => onOpenClubEventsOnWheel({ id: activeClub.id, name: activeClub.name })}
            />
          </View>
        ) : (
          /* SINGLE SHARED 3D TRAIN CARRIAGE BACKDROP (I1-D2 — shared by Departure Board & TrainChatModal!) */
          <View style={{ flex: 1, position: 'relative' }}>
            <TrainCarriageBackdrop
              isDark={theme.isDark}
              paused={paused || showManage || showCreateForum}
              planeLaunchKey={sharedPlaneTick}
              forumVisibility={openForum?.visibility || 'public'}
            />

            {openForum ? (
              <TrainChatModal
                forum={openForum}
                renderOwnBackdrop={false}
                onPlaneLaunch={() => setSharedPlaneTick((n) => n + 1)}
                onClose={() => {
                  setOpenForum(null);
                  void refreshForums(activeClub.id);
                }}
              />
            ) : (
              <ScrollView
                contentContainerStyle={{
                  padding: 16,
                  paddingTop: Platform.OS === 'ios' ? 116 : 94,
                  paddingBottom: 110,
                  maxWidth: 640,
                  width: '100%',
                  alignSelf: 'center',
                  gap: 14,
                }}
              >
                <LiquidGlassCard
                  isDark
                  radius={24}
                  accentBorder="rgba(245, 158, 11, 0.55)"
                  contentStyle={{ padding: 16 }}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14, gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="train" size={16} color="#FBBF24" />
                        <Text style={{ color: '#FDE68A', fontWeight: '900', letterSpacing: 1.2, fontSize: 10 }}>
                          EXPRESS DEPARTURE BOARD
                        </Text>
                      </View>
                      <SplitFlapText text={`${activeClub.name} FORUMS`} maxChars={48} size={11} />
                    </View>
                    <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                      <TouchableOpacity
                        onPress={() => setSoundEnabled(!soundEnabled)}
                        style={{
                          backgroundColor: soundEnabled ? 'rgba(251,191,36,0.24)' : 'rgba(148,163,184,0.18)',
                          paddingHorizontal: 8,
                          paddingVertical: 7,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: soundEnabled ? 'rgba(251,191,36,0.55)' : 'rgba(148,163,184,0.32)',
                        }}
                        accessibilityLabel={soundEnabled ? 'Mute spatial railway audio' : 'Enable spatial railway audio'}
                      >
                        <Ionicons
                          name={soundEnabled ? 'volume-high' : 'volume-mute-outline'}
                          size={15}
                          color={soundEnabled ? '#FDE68A' : '#CBD5E1'}
                        />
                      </TouchableOpacity>
                      {isCoord && (
                        <>
                          <TouchableOpacity
                            onPress={async () => {
                              try {
                                await forumsDmApi.provisionClubCommunityForums(activeClub.id);
                                await refreshForums(activeClub.id);
                                setStatusBanner('Provisioned club community forums.');
                              } catch (e: any) {
                                setStatusBanner(e.message);
                              }
                            }}
                            style={{ backgroundColor: 'rgba(56,189,248,0.22)', paddingHorizontal: 9, paddingVertical: 7, borderRadius: 10 }}
                          >
                            <Text style={{ color: '#7DD3FC', fontWeight: '900', fontSize: 10.5 }}>Provision</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => setShowCreateForum(true)}
                            style={{ backgroundColor: '#F59E0B', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10 }}
                          >
                            <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 11 }}>+ NEW</Text>
                          </TouchableOpacity>
                        </>
                      )}
                    </View>
                  </View>

                  {statusBanner && (
                    <Text style={{ color: '#FDE68A', fontWeight: '800', fontSize: 12, marginBottom: 10 }}>
                      {statusBanner}
                    </Text>
                  )}

                  {FORUM_SECTIONS.map((sec) => {
                    const list = clubForums.filter(sec.match);
                    if (list.length === 0) return null;
                    return (
                      <View key={sec.key} style={{ marginBottom: 12 }}>
                        <Text style={{ color: sec.color, fontSize: 10, fontWeight: '900', letterSpacing: 1.2, marginBottom: 6 }}>
                          {sec.label}
                        </Text>
                        {list.map((f) => (
                          <View key={f.id} style={styles.boardRow}>
                            <TouchableOpacity
                              style={{ flex: 1 }}
                              onPress={() => {
                                if (f.can_join_open) {
                                  setStatusBanner('Tap Join first to read and post in this Open Club Forum.');
                                  return;
                                }
                                setOpenForum(f);
                              }}
                            >
                              <Text style={{ color: '#F8FAFC', fontWeight: '800', fontSize: 14 }}>{f.name}</Text>
                              <Text style={{ color: '#94A3B8', fontSize: 11.5 }} numberOfLines={1}>
                                {f.description || (f.posting_policy === 'admins_only' ? 'Admins only' : 'Everyone can post')}
                              </Text>
                            </TouchableOpacity>

                            {f.can_join_open ? (
                              <TouchableOpacity
                                style={{ backgroundColor: '#0EA5E9', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 9 }}
                                onPress={async () => {
                                  try {
                                    await forumsDmApi.joinOpenForum(f.id);
                                    await refreshForums(activeClub.id);
                                  } catch (e: any) {
                                    setStatusBanner(e.message);
                                  }
                                }}
                              >
                                <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 11.5 }}>Join</Text>
                              </TouchableOpacity>
                            ) : (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                {f.visibility === 'public' && f.forum_type === 'general' && f.is_member && (
                                  <TouchableOpacity
                                    onPress={async () => {
                                      try {
                                        await forumsDmApi.leaveOpenForum(f.id);
                                        await refreshForums(activeClub.id);
                                      } catch (e: any) {
                                        setStatusBanner(e.message);
                                      }
                                    }}
                                    style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: 'rgba(239,68,68,0.2)' }}
                                  >
                                    <Text style={{ color: '#FCA5A5', fontWeight: '800', fontSize: 10.5 }}>Leave</Text>
                                  </TouchableOpacity>
                                )}
                                {f.unread_count > 0 && (
                                  <View style={styles.unreadPill}>
                                    <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 11 }}>{f.unread_count}</Text>
                                  </View>
                                )}
                                <TouchableOpacity onPress={() => setOpenForum(f)}>
                                  <Ionicons name="chevron-forward" size={18} color="#FBBF24" />
                                </TouchableOpacity>
                              </View>
                            )}
                          </View>
                        ))}
                      </View>
                    );
                  })}

                  {clubForums.length === 0 && (
                    <Text style={{ color: '#94A3B8', fontSize: 12.5, textAlign: 'center', paddingVertical: 14 }}>
                      No accessible forums in this club yet.
                    </Text>
                  )}
                </LiquidGlassCard>
              </ScrollView>
            )}
          </View>
        )}

        {/* Floating Top Bar (hidden when inside active TrainChatModal) */}
        {!openForum && (
          <View
            pointerEvents="box-none"
            style={{
              position: 'absolute',
              top: Platform.OS === 'ios' ? 54 : 32,
              left: 12,
              right: 12,
              zIndex: 40,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              maxWidth: 680,
              alignSelf: 'center',
            }}
          >
            <LiquidGlassPill
              isDark={theme.isDark}
              onPress={() => {
                if (insideTrainBoard) {
                  setInsideTrainBoard(false);
                } else {
                  setActiveClub(null);
                  void loadClubs();
                }
              }}
              style={{ width: 40, height: 40, paddingHorizontal: 0, borderRadius: 20 }}
            >
              <Ionicons name="arrow-back" size={20} color={theme.text} />
            </LiquidGlassPill>

            <LiquidGlassPill isDark={theme.isDark} style={{ flex: 1, justifyContent: 'flex-start', paddingHorizontal: 12, paddingVertical: 6 }}>
              <View style={{ minWidth: 0, flex: 1 }}>
                <Text style={{ fontSize: 9.5, fontWeight: '900', color: activeClub.ticket_color || '#FBBF24', letterSpacing: 1.0 }} numberOfLines={1}>
                  {insideTrainBoard ? 'LUXURY CARRIAGE · DEPARTURE BOARD' : '40/60 STATION PLATFORM · 3D'}
                </Text>
                <Text style={{ fontSize: 15.5, fontWeight: '900', color: theme.text }} numberOfLines={1}>
                  {activeClub.name}
                </Text>
              </View>
            </LiquidGlassPill>

            {isCoord && (
              <LiquidGlassPill
                isDark={theme.isDark}
                active
                activeColor="#059669"
                onPress={() => onOpenCreateEventForClub(activeClub.id)}
                style={{ paddingHorizontal: 10, paddingVertical: 7 }}
              >
                <Ionicons name="add" size={15} color="#FFF" />
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Event</Text>
              </LiquidGlassPill>
            )}
            {activeRoles.includes('club_head') && (
              <LiquidGlassPill
                isDark={theme.isDark}
                active
                activeColor="#0284C7"
                onPress={() => setShowHeadQrScanner(true)}
                style={{ paddingHorizontal: 10, paddingVertical: 7 }}
              >
                <Ionicons name="qr-code-outline" size={15} color="#FFF" />
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Scan ID QR</Text>
              </LiquidGlassPill>
            )}
            {(activeRoles.length > 0 || user?.role === 'college_admin') && (
              <LiquidGlassPill
                isDark={theme.isDark}
                onPress={() => void openManageModal()}
                style={{ paddingHorizontal: 10, paddingVertical: 7 }}
              >
                <Ionicons name="settings-outline" size={15} color={theme.primary} />
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>Club</Text>
              </LiquidGlassPill>
            )}
          </View>
        )}

        {/* Create Forum Modal (`POST /api/v1/forums`) */}
        <Modal visible={showCreateForum} transparent animationType="slide" onRequestClose={() => setShowCreateForum(false)}>
          <View style={styles.modalBackdrop}>
            <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Create Train Forum</Text>
              <TextInput
                value={forumName}
                onChangeText={setForumName}
                placeholder="Forum Name (e.g. Hospitality Crew)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={forumDesc}
                onChangeText={setForumDesc}
                placeholder="Short description (optional)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>VISIBILITY</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {(['public', 'private_visible', 'private_hidden'] as const).map((v) => (
                  <TouchableOpacity
                    key={v}
                    onPress={() => setForumVis(v)}
                    style={[styles.selChip, { flex: 1, alignItems: 'center', backgroundColor: forumVis === v ? theme.primary : theme.card, borderColor: theme.border }]}
                  >
                    <Text style={{ color: forumVis === v ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11 }}>
                      {v === 'public' ? 'Public' : v === 'private_visible' ? 'Private' : 'Hidden'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>POSTING POLICY</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['everyone', 'admins_only'] as const).map((p) => (
                  <TouchableOpacity
                    key={p}
                    onPress={() => setForumPosting(p)}
                    style={[styles.selChip, { flex: 1, alignItems: 'center', backgroundColor: forumPosting === p ? theme.accent : theme.card, borderColor: theme.border }]}
                  >
                    <Text style={{ color: forumPosting === p ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                      {p === 'everyone' ? 'Everyone' : 'Admins only'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
                <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card }]} onPress={() => setShowCreateForum(false)}>
                  <Text style={{ color: theme.text, fontWeight: '700' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]}
                  onPress={async () => {
                    if (forumName.trim().length < 2) return;
                    try {
                      await forumsDmApi.createForum({
                        club_id: activeClub.id,
                        name: forumName.trim(),
                        description: forumDesc.trim(),
                        visibility: forumVis,
                        posting_policy: forumPosting,
                      });
                      setForumName('');
                      setForumDesc('');
                      setShowCreateForum(false);
                      await refreshForums(activeClub.id);
                    } catch (e: any) {
                      setStatusBanner(e.message);
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800' }}>Create</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* Club Management Modal (Backend V1 `/api/v1/manage/clubs/*`) */}
        <Modal visible={showManage} animationType="slide" onRequestClose={() => setShowManage(false)}>
          <View style={{ flex: 1, backgroundColor: theme.bg }}>
            <View style={[styles.clubHeader, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
              <TouchableOpacity onPress={() => setShowManage(false)}>
                <Ionicons name="close" size={24} color={theme.text} />
              </TouchableOpacity>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Manage {activeClub.name}</Text>
            </View>

            <ScrollView contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
              {statusBanner && <Text style={{ color: theme.primary, fontWeight: '800' }}>{statusBanner}</Text>}

              {/* Faculty / Admin Payment Disabling */}
              {(isFacCoord || user?.role === 'college_admin') && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Club-Wide Payment Control</Text>
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: clubDetail?.payments_disabled ? '#059669' : '#D97706' }]}
                    onPress={async () => {
                      try {
                        await clubsApi.togglePayments(activeClub.id, !clubDetail?.payments_disabled);
                        await openManageModal();
                        bumpDomain('clubs');
                      } catch (e: any) {
                        setStatusBanner(e.message);
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800' }}>
                      {clubDetail?.payments_disabled ? 'Payments Disabled (Tap to Re-Enable)' : 'Disable Payments Club-Wide (All Free)'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* Membership Applications */}
              {(isCoord || activeRoles.includes('faculty_advisor')) && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Membership Applications ({apps.length})</Text>
                  {apps.length === 0 ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No applications yet.</Text>
                  ) : (
                    apps.map((a) => (
                      <View key={a.id} style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 8 }}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>
                          {a.applicant_name || 'Applicant'} — {a.status}
                        </Text>
                        <Text style={{ fontSize: 12, color: theme.textMuted }}>{JSON.stringify(a.answers_json)}</Text>
                        {a.status === 'pending' && isCoord && (
                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                            <TouchableOpacity
                              style={[styles.miniPill, { backgroundColor: '#059669' }]}
                              onPress={async () => {
                                await clubsApi.decideApplication(activeClub.id, a.id, 'approved');
                                await openManageModal();
                              }}
                            >
                              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Approve</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                              onPress={async () => {
                                await clubsApi.decideApplication(activeClub.id, a.id, 'rejected', 'Not selected this cycle');
                                await openManageModal();
                              }}
                            >
                              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Reject</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    ))
                  )}
                </View>
              )}

              {/* Consent-Based Club Role Invitations (replaces 409 POST /manage/clubs/{id}/roles!) */}
              {canManageRoles && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Invite to Club Role (Consent Required)</Text>
                  <TextInput
                    value={dirSearch}
                    onChangeText={setDirSearch}
                    placeholder="Search college directory by name or email..."
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                  />
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {collegePeople.slice(0, 15).map((p) => (
                      <TouchableOpacity
                        key={p.id}
                        onPress={() => setRoleTargetId(p.id)}
                        style={[styles.selChip, { backgroundColor: roleTargetId === p.id ? theme.primary : theme.bgElevated, borderColor: theme.border }]}
                      >
                        <Text style={{ color: roleTargetId === p.id ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '700' }}>
                          {p.name} ({p.role})
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {(
                      ['club_head', 'senior_core', 'junior_core', 'faculty_coordinator', 'faculty_advisor', 'custom'] as const
                    ).map((r) => (
                      <TouchableOpacity
                        key={r}
                        onPress={() => setRoleType(r)}
                        style={[styles.selChip, { backgroundColor: roleType === r ? theme.accent : theme.bgElevated, borderColor: theme.border }]}
                      >
                        <Text style={{ color: roleType === r ? '#FFF' : theme.text, fontSize: 11, fontWeight: '800' }}>
                          {r.replace(/_/g, ' ')}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <TextInput
                    value={customTitle}
                    onChangeText={setCustomTitle}
                    placeholder="Custom Title (e.g. Secretary, Tech Lead)"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                  />
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: theme.primary }]}
                    onPress={async () => {
                      if (!roleTargetId) return;
                      try {
                        await clubsApi.sendRoleInvitation(activeClub.id, {
                          to_user_id: roleTargetId,
                          role: roleType,
                          custom_title: customTitle.trim() || null,
                        });
                        setStatusBanner('Role invitation sent! Takes effect once the recipient accepts.');
                        await openManageModal();
                      } catch (e: any) {
                        setStatusBanner(e.message);
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800' }}>Send Role Invitation</Text>
                  </TouchableOpacity>

                  {clubInvites.filter((i) => i.status === 'pending').map((inv) => (
                    <View key={inv.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTopWidth: 1, borderColor: theme.border }}>
                      <Text style={{ color: theme.textMuted, fontSize: 12, flex: 1 }}>
                        Pending: {inv.to_user_name || (inv.to_user_id || inv.id || '').slice(0, 8)} → {inv.custom_title || inv.role}
                      </Text>
                      <TouchableOpacity
                        onPress={async () => {
                          await clubsApi.cancelRoleInvitation(activeClub.id, inv.id);
                          await openManageModal();
                        }}
                      >
                        <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 11.5 }}>Cancel</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}

              {/* Club Logo Upload (Backend V1 POST/GET /clubs/{id}/logo) */}
              {isCoord && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Club Logo</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <AuthImage
                      path={clubsApi.getLogoPath(activeClub.id)}
                      cacheKey={`club-logo-${activeClub.id}-${logoTick}`}
                      style={{ width: 52, height: 52, borderRadius: 14 }}
                    />
                    <TouchableOpacity
                      disabled={logoUploading}
                      style={[styles.btn, { flex: 1, backgroundColor: theme.primary, opacity: logoUploading ? 0.6 : 1 }]}
                      onPress={async () => {
                        setLogoUploading(true);
                        try {
                          const file = await pickLocalFile({
                            acceptWeb: 'image/jpeg,image/png,image/webp',
                            mimeTypesNative: ['image/jpeg', 'image/png', 'image/webp'],
                          });
                          if (!file) return;
                          await clubsApi.uploadLogo(activeClub.id, file);
                          setLogoTick((n) => n + 1);
                          setStatusBanner('Club logo uploaded securely!');
                          bumpDomain('clubs');
                        } catch (e: any) {
                          setStatusBanner(e?.message || 'Club logo upload failed.');
                        } finally {
                          setLogoUploading(false);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12.5 }}>
                        {logoUploading ? 'Uploading Logo…' : 'Upload / Replace Club Logo'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {/* Club Verticals & Organizing Teams (Backend V1 /clubs/{id}/teams*) */}
              <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>
                  Club Verticals &amp; Organizing Teams ({clubTeams.length})
                </Text>
                {clubTeams.length === 0 ? (
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                    No verticals or organizing teams created for this club yet.
                  </Text>
                ) : (
                  clubTeams.map((team) => (
                    <View
                      key={team.id}
                      style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 8, gap: 6 }}
                    >
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontWeight: '900', color: theme.text, fontSize: 13.5 }}>{team.name}</Text>
                        {isCoord && (
                          <TouchableOpacity
                            onPress={() =>
                              setVerticalInviteTeamId((prev) => (prev === team.id ? '' : team.id))
                            }
                          >
                            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11.5 }}>
                              {verticalInviteTeamId === team.id ? 'Close Invite' : '+ Invite Member'}
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                      {team.description ? (
                        <Text style={{ color: theme.textMuted, fontSize: 12 }}>{team.description}</Text>
                      ) : null}
                      {(team.members || []).map((tm) => (
                        <View
                          key={`${team.id}-${tm.user_id}`}
                          style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                        >
                          <Text style={{ color: theme.textMuted, fontSize: 12, flex: 1 }}>
                            • {tm.user_name || tm.user_email || tm.user_id.slice(0, 8)} — {tm.position} ({tm.status})
                          </Text>
                          {isCoord && tm.user_id !== user?.id && (
                            <TouchableOpacity
                              onPress={async () => {
                                try {
                                  await clubsApi.removeTeamMember(team.id, tm.user_id);
                                  setStatusBanner('Removed member from vertical.');
                                  await openManageModal();
                                } catch (e: any) {
                                  setStatusBanner(e.message);
                                }
                              }}
                            >
                              <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 11 }}>Remove</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      ))}
                      {isCoord && verticalInviteTeamId === team.id && (
                        <View style={{ gap: 6, marginTop: 4 }}>
                          <TextInput
                            value={verticalInvitePos}
                            onChangeText={setVerticalInvitePos}
                            placeholder="Position (e.g. vertical_head, vertical_member)"
                            placeholderTextColor={theme.textMuted}
                            style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                          />
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                            {collegePeople.slice(0, 12).map((p) => (
                              <TouchableOpacity
                                key={p.id}
                                onPress={async () => {
                                  try {
                                    await clubsApi.inviteTeamMember(team.id, {
                                      user_id: p.id,
                                      position: verticalInvitePos.trim() || 'vertical_member',
                                    });
                                    setVerticalInviteTeamId('');
                                    setStatusBanner(`Invited ${p.name} to ${team.name}!`);
                                    await openManageModal();
                                  } catch (e: any) {
                                    setStatusBanner(e.message);
                                  }
                                }}
                                style={[styles.selChip, { backgroundColor: theme.primarySoft, borderColor: theme.primary }]}
                              >
                                <Text style={{ color: theme.primary, fontSize: 11.5, fontWeight: '800' }}>
                                  + {p.name}
                                </Text>
                              </TouchableOpacity>
                            ))}
                          </ScrollView>
                        </View>
                      )}
                    </View>
                  ))
                )}

                {isCoord && (
                  <View style={{ gap: 8, borderTopWidth: 1, borderColor: theme.border, paddingTop: 10 }}>
                    <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>Create New Vertical / Team</Text>
                    <TextInput
                      value={newVerticalName}
                      onChangeText={setNewVerticalName}
                      placeholder="Vertical name (e.g. Design, Tech, Sponsorship)"
                      maxLength={100}
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                    />
                    <TextInput
                      value={newVerticalDesc}
                      onChangeText={setNewVerticalDesc}
                      placeholder="Short description (optional)"
                      maxLength={600}
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                    />
                    <TouchableOpacity
                      style={[styles.btn, { backgroundColor: '#7C3AED' }]}
                      onPress={async () => {
                        if (newVerticalName.trim().length < 2) {
                          setStatusBanner('Vertical name must be at least 2 characters.');
                          return;
                        }
                        try {
                          await clubsApi.createTeam(activeClub.id, {
                            name: newVerticalName.trim(),
                            description: newVerticalDesc.trim(),
                          });
                          setNewVerticalName('');
                          setNewVerticalDesc('');
                          setStatusBanner('Vertical created with dedicated team forum!');
                          await Promise.all([openManageModal(), refreshForums(activeClub.id)]);
                        } catch (e: any) {
                          setStatusBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800' }}>Create Vertical &amp; Auto-Forum</Text>
                    </TouchableOpacity>
                    {activeRoles.includes('club_head') && (
                      activeClub.verticals_configured ? (
                        <Text style={{ color: '#059669', fontWeight: '800', fontSize: 12 }}>
                          Vertical Setup Completed ✓
                        </Text>
                      ) : (
                        <TouchableOpacity
                          disabled={clubTeams.length === 0}
                          style={[
                            styles.btn,
                            {
                              backgroundColor: '#059669',
                              opacity: clubTeams.length === 0 ? 0.5 : 1,
                            },
                          ]}
                          onPress={async () => {
                            try {
                              const res = await clubsApi.completeVerticalSetup(activeClub.id);
                              setStatusBanner(
                                res.is_active
                                  ? 'Vertical setup completed! Your club is now live across the college.'
                                  : 'Vertical setup marked complete.'
                              );
                              await Promise.all([loadClubs(), openManageModal()]);
                            } catch (e: any) {
                              setStatusBanner(e.message || 'Could not complete vertical setup.');
                            }
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800' }}>
                            Complete Vertical Setup
                          </Text>
                        </TouchableOpacity>
                      )
                    )}
                  </View>
                )}
              </View>

              {/* Members, Handover & Leave Club */}
              <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>Members ({members.length}) & Handover</Text>
                {members.map((m) => (
                  <View key={m.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5, flex: 1 }}>
                      • {m.user_name || m.user_email || m.user_id.slice(0, 8)} — {m.custom_title || m.role.replace(/_/g, ' ')}
                    </Text>
                    {canManageRoles && m.user_id !== user?.id && (
                      <TouchableOpacity
                        onPress={async () => {
                          try {
                            await clubsApi.removeRole(activeClub.id, m.id, 'Removed by coordinator');
                            await openManageModal();
                          } catch (e: any) {
                            setStatusBanner(e.message);
                          }
                        }}
                      >
                        <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 11.5 }}>Remove</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))}

                {isFacCoord && (
                  <View style={{ gap: 6, marginTop: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: theme.text }}>Handover to Another Faculty:</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                      {collegePeople
                        .filter((p) => p.role === 'faculty' && p.id !== user?.id)
                        .map((f) => (
                          <TouchableOpacity
                            key={f.id}
                            onPress={() => setHandoverToId(f.id)}
                            style={[styles.selChip, { backgroundColor: handoverToId === f.id ? theme.primary : theme.bgElevated, borderColor: theme.border }]}
                          >
                            <Text style={{ color: handoverToId === f.id ? '#FFF' : theme.text, fontSize: 12 }}>{f.name}</Text>
                          </TouchableOpacity>
                        ))}
                    </ScrollView>
                    <TouchableOpacity
                      style={[styles.btn, { backgroundColor: theme.accent }]}
                      onPress={async () => {
                        if (!handoverToId) return;
                        try {
                          await clubsApi.createHandover(activeClub.id, handoverToId);
                          setStatusBanner('Handover sent! Once accepted, you will be released.');
                          await openManageModal();
                        } catch (e: any) {
                          setStatusBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800' }}>Send Handover Request</Text>
                    </TouchableOpacity>

                    {clubHandovers
                      .filter((h) => h.status === 'pending' && h.from_user_id === user?.id)
                      .map((h) => (
                        <View key={h.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                          <Text style={{ color: theme.textMuted, fontSize: 12 }}>Pending handover ({h.id.slice(0, 8)})</Text>
                          <TouchableOpacity
                            onPress={async () => {
                              await clubsApi.cancelHandover(activeClub.id, h.id);
                              await openManageModal();
                            }}
                          >
                            <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 12 }}>Cancel</Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                  </View>
                )}

                {myMembershipRow && (
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: 'rgba(220,38,38,0.14)', marginTop: 6 }]}
                    onPress={async () => {
                      try {
                        await clubsApi.removeRole(activeClub.id, myMembershipRow.id, 'Voluntarily left club');
                        setShowManage(false);
                        setActiveClub(null);
                        await Promise.all([loadClubs(), refreshResponsibilities()]);
                      } catch (e: any) {
                        setStatusBanner(e.message);
                      }
                    }}
                  >
                    <Text style={{ color: '#DC2626', fontWeight: '800' }}>Leave Club</Text>
                  </TouchableOpacity>
                )}
              </View>
            </ScrollView>
          </View>
        </Modal>

        <ClubHeadStudentQrScannerModal
          visible={showHeadQrScanner}
          clubId={activeClub.id}
          clubName={activeClub.name}
          onClose={() => setShowHeadQrScanner(false)}
          onAttendanceRecorded={() => bumpDomain('events', 'wallet', 'clubs')}
        />
      </View>
    );
  }

  // ---------------- VIEW A: GRAND STATION 3D TICKET COUNTER ----------------
  return (
    <View
      style={{ flex: 1, backgroundColor: theme.bg, position: 'relative', zIndex: 0, isolation: 'isolate' }}
      collapsable={false}
    >
      <View style={{ position: 'relative', zIndex: 60, elevation: 16, overflow: 'visible' }}>
        <TicketCounterHeader
          isDark={theme.isDark}
          paused={paused || Boolean(ticketClub) || showCreateClub || showMyApps}
          tearingClubName={tearingClub?.name || null}
          tearingColor={tearingClub?.ticket_color || '#0EA5E9'}
          onSkipTear={() => tearingClub && void finishTearAndShowTicket(tearingClub)}
        />
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.counterBody}
        keyboardShouldPersistTaps="handled"
      >
        {/* Incoming Vertical / Team Invitations Banner */}
        {myTeamInvites
          .filter((i) => !i.status || i.status === 'pending')
          .map((inv) => {
            const teamId = inv.team_id || inv.id;
            return (
              <View key={teamId} style={[styles.handoverCard, { backgroundColor: theme.card, borderColor: '#7C3AED' }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>
                  Club Vertical Invitation: {inv.club_name ? `${inv.club_name} · ` : ''}
                  {inv.team_name || inv.vertical_name || 'Vertical'} ({inv.position || 'member'})
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <TouchableOpacity
                    style={[styles.miniPill, { backgroundColor: '#059669' }]}
                    onPress={async () => {
                      await clubsApi.respondTeamInvitation(teamId, 'accepted');
                      await Promise.all([loadClubs(), refreshResponsibilities()]);
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                    onPress={async () => {
                      await clubsApi.respondTeamInvitation(teamId, 'declined');
                      await loadClubs();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}

        {/* Incoming Role Invitations Banner */}
        {myRoleInvites
          .filter((i) => i.status === 'pending')
          .map((inv) => (
            <View key={inv.id} style={[styles.handoverCard, { backgroundColor: theme.card, borderColor: '#38BDF8' }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>
                Club Role Invitation: {inv.club_name || 'Club'} ({inv.custom_title || inv.role.replace(/_/g, ' ')})
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                <TouchableOpacity
                  style={[styles.miniPill, { backgroundColor: '#059669' }]}
                  onPress={async () => {
                    await clubsApi.respondRoleInvitation(inv.id, 'accepted');
                    await Promise.all([loadClubs(), refreshResponsibilities()]);
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                  onPress={async () => {
                    await clubsApi.respondRoleInvitation(inv.id, 'declined');
                    await loadClubs();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}

        {/* Incoming Faculty Handover Requests Banner */}
        {incomingHandovers
          .filter((h) => h.status === 'pending')
          .map((h) => (
            <View key={h.id} style={[styles.handoverCard, { backgroundColor: theme.card, borderColor: '#F59E0B' }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>
                Incoming Coordinator Handover: {h.club_name || 'Club'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                <TouchableOpacity
                  style={[styles.miniPill, { backgroundColor: '#059669' }]}
                  onPress={async () => {
                    await clubsApi.respondHandover(h.club_id, h.id, 'accepted');
                    await Promise.all([loadClubs(), refreshResponsibilities()]);
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept Handover</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                  onPress={async () => {
                    await clubsApi.respondHandover(h.club_id, h.id, 'declined');
                    await loadClubs();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}

        {/* Search + My Applications Pill */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12, alignItems: 'center' }}>
          <View style={[styles.searchBox, { flex: 1, marginBottom: 0, backgroundColor: theme.card, borderColor: theme.border }]}>
            <Ionicons name="search" size={18} color={theme.textMuted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search club tickets..."
              placeholderTextColor={theme.textMuted}
              style={{ flex: 1, color: theme.text, fontSize: 14, paddingVertical: 10 }}
            />
          </View>
          {user?.role === 'student' && (
            <TouchableOpacity
              onPress={() => setShowMyApps(true)}
              style={[styles.miniPill, { backgroundColor: theme.primarySoft, paddingVertical: 11 }]}
            >
              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11.5 }}>
                My Apps ({myApps.length})
              </Text>
            </TouchableOpacity>
          )}
        </View>

        <Text style={{ fontSize: 11, fontWeight: '900', color: theme.textMuted, letterSpacing: 1.1, marginBottom: 10 }}>
          TAP A TICKET BUNCH ON THE COUNTER · RECENTLY VISITED ON TOP
        </Text>

        {loading ? (
          <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 28 }} />
        ) : (
          <View style={styles.ticketGrid}>
            {/* Blank "New Ticket" Stack STRICTLY for `college_admin` in Backend V1! */}
            {user?.role === 'college_admin' && (
              <TouchableOpacity
                onPress={() => setShowCreateClub(true)}
                style={[styles.newTicketCard, { borderColor: theme.accent, backgroundColor: theme.card }]}
              >
                <Ionicons name="add-circle-outline" size={32} color={theme.accent} />
                <Text style={{ fontWeight: '900', color: theme.text, marginTop: 6 }}>New Ticket</Text>
                <Text style={{ fontSize: 11, color: theme.textMuted, textAlign: 'center', marginTop: 2 }}>
                  Create a new club
                </Text>
              </TouchableOpacity>
            )}

            {clubs.map((club) => {
              const color = club.ticket_color || '#0EA5E9';
              const primaryRole = club.my_roles?.[0];
              return (
                <TouchableOpacity
                  key={club.id}
                  activeOpacity={0.86}
                  onPress={() => handleSelectClubBunch(club)}
                  style={styles.bunchWrapper}
                >
                  <View style={[styles.stackLayer2, { backgroundColor: color, opacity: 0.25 }]} />
                  <View style={[styles.stackLayer1, { backgroundColor: color, opacity: 0.45 }]} />

                  <View style={[styles.topTicket, { backgroundColor: theme.card, borderColor: color }]}>
                    <View style={[styles.ticketStripe, { backgroundColor: color }]}>
                      <Text style={{ color: '#FFF', fontSize: 9.5, fontWeight: '900', letterSpacing: 1 }}>
                        {club.category.toUpperCase()} · {club.joining_mode === 'open' ? 'OPEN' : 'APPLY'}
                      </Text>
                      {primaryRole && <Ionicons name="checkmark-circle" size={14} color="#FFF" />}
                    </View>
                    <View style={{ padding: 12 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: theme.text }} numberOfLines={2}>
                        {club.name}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 4 }} numberOfLines={2}>
                        {club.short_tagline || `${club.follower_count} followers`}
                      </Text>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 10 }}>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color, flexShrink: 0 }} numberOfLines={1}>
                          {club.member_count} {club.member_count === 1 ? 'member' : 'members'}
                        </Text>
                        <Text
                          style={{ fontSize: 10.5, fontWeight: '800', color: theme.textMuted, flexShrink: 1, textAlign: 'right' }}
                          numberOfLines={1}
                        >
                          {primaryRole ? primaryRole.replace(/_/g, ' ') : 'Ticket →'}
                        </Text>
                      </View>
                    </View>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Handed Torn Ticket Sheet (Follow / Join / Apply / Enter Platform) */}
      <Modal visible={Boolean(ticketClub)} transparent animationType="fade" onRequestClose={() => setTicketClub(null)}>
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: theme.bgElevated,
                borderColor: ticketClub?.ticket_color || theme.primary,
                borderWidth: 2,
                maxHeight: '88%',
                overflow: 'hidden',
              },
            ]}
          >
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <Text
                  style={{
                    flex: 1,
                    flexShrink: 1,
                    minWidth: 0,
                    fontSize: 10,
                    fontWeight: '900',
                    color: ticketClub?.ticket_color || theme.primary,
                    letterSpacing: 1.1,
                  }}
                >
                  TORN CLUB TICKET · ADMIT ONE
                </Text>
                {ticketClub && (
                  <TouchableOpacity
                    onPress={async () => {
                      try {
                        if (ticketClub.is_following) await clubsApi.unfollowClub(ticketClub.id);
                        else await clubsApi.followClub(ticketClub.id);
                        setTicketClub({ ...ticketClub, is_following: !ticketClub.is_following });
                        void loadClubs();
                      } catch {}
                    }}
                    style={[
                      styles.miniPill,
                      {
                        flexShrink: 0,
                        backgroundColor: ticketClub.is_following ? theme.primary : theme.primarySoft,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={{ color: ticketClub.is_following ? '#FFF' : theme.primary, fontWeight: '800', fontSize: 11 }}
                    >
                      {ticketClub.is_following ? 'Following ✓' : '+ Follow'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
              <Text style={{ fontSize: 22, fontWeight: '900', color: theme.text, marginTop: 6 }}>{ticketClub?.name}</Text>
              <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 4, lineHeight: 19 }}>
              {ticketClub?.description || ticketClub?.short_tagline}
            </Text>

            {ticketBanner && (
              <View
                style={{
                  marginTop: 10,
                  padding: 10,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: ticketBanner.kind === 'error' ? theme.danger : '#059669',
                  backgroundColor:
                    ticketBanner.kind === 'error' ? 'rgba(220,38,38,0.12)' : 'rgba(5,150,105,0.12)',
                  gap: 6,
                }}
              >
                <Text
                  style={{
                    color: ticketBanner.kind === 'error' ? theme.danger : theme.success,
                    fontWeight: '800',
                    fontSize: 12.5,
                  }}
                >
                  {ticketBanner.text}
                </Text>
                {ticketBanner.suggestRefresh && ticketClub && (
                  <TouchableOpacity
                    onPress={() => void refreshTicketClubForm(ticketClub.id, true)}
                    style={{ alignSelf: 'flex-start' }}
                  >
                    <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 12 }}>
                      Refresh Club Form
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {ticketClub &&
              ticketClub.my_roles.length === 0 &&
              ticketClub.joining_mode === 'application' &&
              !ticketClub.my_pending_application_id &&
              user?.role === 'student' && (
                <ScrollView
                  style={{ maxHeight: 280, marginTop: 12 }}
                  contentContainerStyle={{ gap: 10 }}
                  keyboardShouldPersistTaps="handled"
                >
                  {!ticketFormLoaded ? (
                    <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                      Refresh the club form above before submitting your application.
                    </Text>
                  ) : !Array.isArray(ticketClub.application_form_json) ||
                    ticketClub.application_form_json.length === 0 ? (
                    <Text style={{ fontSize: 12.5, color: theme.textMuted, lineHeight: 18 }}>
                      No additional application questions are configured for this club. Submit your
                      membership request below for coordinator review.
                    </Text>
                  ) : (
                    ticketClub.application_form_json.map((q, idx) => {
                      const key = resolveClubFormFieldKey(q);
                      if (!key) return null;
                      const label =
                        typeof q.label === 'string' && q.label.trim() ? q.label.trim() : key;
                      const fieldType = String(q.type || 'text').trim().toLowerCase();
                      const isRequired = Boolean(q.required);
                      const options = extractClubFormOptions(q);

                      return (
                        <View key={`${key}_${idx}`}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: theme.text, marginBottom: 4 }}>
                            {label}
                            {isRequired ? ' *' : ''}
                          </Text>

                          {fieldType === 'boolean' || fieldType === 'checkbox' ? (
                            <TouchableOpacity
                              onPress={() =>
                                setApplyAnswers((p) => ({ ...p, [key]: !(p[key] === true) }))
                              }
                              style={[
                                styles.selChip,
                                {
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 8,
                                  backgroundColor: applyAnswers[key] === true ? theme.primarySoft : theme.card,
                                  borderColor: applyAnswers[key] === true ? theme.primary : theme.border,
                                },
                              ]}
                            >
                              <Ionicons
                                name={applyAnswers[key] === true ? 'checkbox' : 'square-outline'}
                                size={18}
                                color={applyAnswers[key] === true ? theme.primary : theme.textMuted}
                              />
                              <Text style={{ color: theme.text, fontWeight: '700', fontSize: 12.5 }}>
                                {applyAnswers[key] === true ? 'Yes' : 'Tap to confirm'}
                              </Text>
                            </TouchableOpacity>
                          ) : (fieldType === 'select' || fieldType === 'single_select' || fieldType === 'radio') &&
                            options.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                              {options.map((opt) => {
                                const selected = applyAnswers[key] === opt.value;
                                return (
                                  <TouchableOpacity
                                    key={opt.value}
                                    onPress={() => setApplyAnswers((p) => ({ ...p, [key]: opt.value }))}
                                    style={[
                                      styles.selChip,
                                      {
                                        backgroundColor: selected ? theme.primary : theme.card,
                                        borderColor: selected ? theme.primary : theme.border,
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={{
                                        color: selected ? '#FFF' : theme.text,
                                        fontWeight: '700',
                                        fontSize: 12,
                                      }}
                                    >
                                      {opt.label}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          ) : fieldType === 'multi_select' && options.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                              {options.map((opt) => {
                                const currentArr: string[] = Array.isArray(applyAnswers[key])
                                  ? applyAnswers[key]
                                  : [];
                                const selected = currentArr.includes(opt.value);
                                return (
                                  <TouchableOpacity
                                    key={opt.value}
                                    onPress={() =>
                                      setApplyAnswers((p) => {
                                        const prevArr: string[] = Array.isArray(p[key]) ? p[key] : [];
                                        const nextArr = prevArr.includes(opt.value)
                                          ? prevArr.filter((v) => v !== opt.value)
                                          : [...prevArr, opt.value];
                                        return { ...p, [key]: nextArr };
                                      })
                                    }
                                    style={[
                                      styles.selChip,
                                      {
                                        backgroundColor: selected ? theme.primary : theme.card,
                                        borderColor: selected ? theme.primary : theme.border,
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={{
                                        color: selected ? '#FFF' : theme.text,
                                        fontWeight: '700',
                                        fontSize: 12,
                                      }}
                                    >
                                      {opt.label}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          ) : (
                            <TextInput
                              value={
                                applyAnswers[key] === undefined || applyAnswers[key] === null
                                  ? ''
                                  : String(applyAnswers[key])
                              }
                              onChangeText={(t) => setApplyAnswers((p) => ({ ...p, [key]: t }))}
                              placeholder={
                                q.placeholder ||
                                (fieldType === 'number' ? 'Enter a number...' : 'Write your response...')
                              }
                              placeholderTextColor={theme.textMuted}
                              keyboardType={fieldType === 'number' ? 'numeric' : 'default'}
                              multiline={fieldType === 'textarea' || fieldType === 'long_text'}
                              maxLength={
                                typeof q.max_length === 'number' && q.max_length > 0 ? q.max_length : undefined
                              }
                              style={[
                                styles.input,
                                (fieldType === 'textarea' || fieldType === 'long_text') && {
                                  minHeight: 72,
                                  textAlignVertical: 'top',
                                },
                                { color: theme.text, borderColor: theme.border, backgroundColor: theme.card },
                              ]}
                            />
                          )}
                        </View>
                      );
                    })
                  )}
                </ScrollView>
              )}

            <View style={{ gap: 8, marginTop: 16 }}>
              {ticketClub && ticketClub.my_roles.length === 0 && user?.role === 'student' && (
                ticketClub.my_pending_application_id ? (
                  <Text style={{ color: theme.accent, fontWeight: '800', textAlign: 'center' }}>
                    Membership application pending review
                  </Text>
                ) : (
                  <TouchableOpacity
                    disabled={
                      submittingApply ||
                      (ticketClub.joining_mode === 'application' && !ticketFormLoaded)
                    }
                    style={[
                      styles.btn,
                      {
                        backgroundColor: ticketClub.ticket_color || theme.primary,
                        opacity:
                          submittingApply ||
                          (ticketClub.joining_mode === 'application' && !ticketFormLoaded)
                            ? 0.6
                            : 1,
                      },
                    ]}
                    onPress={async () => {
                      setSubmittingApply(true);
                      setTicketBanner(null);
                      try {
                        if (ticketClub.joining_mode === 'open') {
                          await clubsApi.joinOpenClub(ticketClub.id);
                          setTicketBanner({ kind: 'ok', text: 'Welcome! You joined this club.' });
                          setTicketClub({ ...ticketClub, my_roles: ['member'] });
                          await Promise.all([loadClubs(), refreshResponsibilities()]);
                        } else {
                          const { answers_json, validationError } = buildClubApplicationAnswersPayload(
                            ticketClub.application_form_json,
                            applyAnswers
                          );
                          if (validationError) {
                            setTicketBanner({ kind: 'error', text: validationError });
                            return;
                          }
                          const app = await clubsApi.applyToClub(ticketClub.id, answers_json);
                          setApplyAnswers({});
                          setTicketBanner({
                            kind: 'ok',
                            text: 'Application submitted! Coordinators will review it soon.',
                          });
                          setTicketClub({ ...ticketClub, my_pending_application_id: app.id });
                          void loadClubs();
                        }
                      } catch (e: unknown) {
                        const formatted = formatClubApplicationError(e);
                        setTicketBanner({
                          kind: 'error',
                          text: formatted.message,
                          suggestRefresh: formatted.suggestRefresh,
                        });
                      } finally {
                        setSubmittingApply(false);
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '900' }}>
                      {submittingApply
                        ? 'Submitting...'
                        : ticketClub.joining_mode === 'open'
                        ? 'Join Club Instantly'
                        : 'Submit Membership Application'}
                    </Text>
                  </TouchableOpacity>
                )
              )}

              <TouchableOpacity
                style={[
                  styles.btn,
                  {
                    backgroundColor: theme.primary,
                    flexDirection: 'row',
                    gap: 8,
                    paddingHorizontal: 16,
                  },
                ]}
                onPress={() => ticketClub && void enterClubPlatform(ticketClub)}
              >
                <Text
                  numberOfLines={2}
                  style={{ color: '#FFF', fontWeight: '900', fontSize: 14, flexShrink: 1, textAlign: 'center' }}
                >
                  Step onto Club Platform &amp; Train
                </Text>
                <Ionicons name="arrow-forward" size={16} color="#FFF" style={{ flexShrink: 0 }} />
              </TouchableOpacity>

              <TouchableOpacity style={{ alignSelf: 'center', padding: 6 }} onPress={() => setTicketClub(null)}>
                <Text style={{ color: theme.textMuted, fontWeight: '700' }}>Back to Ticket Counter</Text>
              </TouchableOpacity>
            </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* My Applications Modal (Students) */}
      <Modal visible={showMyApps} transparent animationType="slide" onRequestClose={() => setShowMyApps(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>My Club Applications</Text>
              <TouchableOpacity onPress={() => setShowMyApps(false)}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 340 }}>
              {myApps.length === 0 ? (
                <Text style={{ color: theme.textMuted, paddingVertical: 14 }}>No club applications yet.</Text>
              ) : (
                myApps.map((a) => (
                  <View key={a.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontWeight: '800' }}>{a.club_name || 'Club'}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>Status: {a.status}</Text>
                    </View>
                    {a.status === 'pending' && (
                      <TouchableOpacity
                        style={[styles.miniPill, { backgroundColor: 'rgba(239,68,68,0.16)' }]}
                        onPress={async () => {
                          await clubsApi.withdrawApplication(a.club_id, a.id);
                          await loadClubs();
                        }}
                      >
                        <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 11.5 }}>Withdraw</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Create New Club Modal (`college_admin` ONLY, uses BL-10 open-club workaround inside clubsApi.createClub!) */}
      <Modal visible={showCreateClub} transparent animationType="slide" onRequestClose={() => setShowCreateClub(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
            <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text }}>Print New Club Ticket</Text>
            <TextInput
              value={newClubName}
              onChangeText={setNewClubName}
              placeholder="Club Name *"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <TextInput
              value={newClubTagline}
              onChangeText={setNewClubTagline}
              placeholder="Short Tagline"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <TextInput
              value={newClubCategory}
              onChangeText={setNewClubCategory}
              placeholder="Category (e.g. Tech, Cultural, Sports)"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
              <TextInput
              value={newClubDesc}
              onChangeText={setNewClubDesc}
              placeholder="Description"
              multiline
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card, minHeight: 70 }]}
            />
            {createFacultyList.length > 0 && (
              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                  FACULTY COORDINATORS * (APPROVAL REQUIRED TO ACTIVATE)
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {createFacultyList.map((f) => {
                    const picked = newClubCoordIds.includes(f.id);
                    return (
                      <TouchableOpacity
                        key={f.id}
                        onPress={() =>
                          setNewClubCoordIds((prev) =>
                            prev.includes(f.id) ? prev.filter((x) => x !== f.id) : [...prev, f.id]
                          )
                        }
                        style={[
                          styles.selChip,
                          {
                            backgroundColor: picked ? theme.primary : theme.card,
                            borderColor: picked ? theme.primary : theme.border,
                          },
                        ]}
                      >
                        <Text style={{ color: picked ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11.5 }}>
                          {f.name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                  FACULTY ADVISORS (OPTIONAL)
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {createFacultyList
                    .filter((f) => !newClubCoordIds.includes(f.id))
                    .map((f) => {
                      const picked = newClubAdvIds.includes(f.id);
                      return (
                        <TouchableOpacity
                          key={f.id}
                          onPress={() =>
                            setNewClubAdvIds((prev) =>
                              prev.includes(f.id) ? prev.filter((x) => x !== f.id) : [...prev, f.id]
                            )
                          }
                          style={[
                            styles.selChip,
                            {
                              backgroundColor: picked ? '#7C3AED' : theme.card,
                              borderColor: picked ? '#7C3AED' : theme.border,
                            },
                          ]}
                        >
                          <Text style={{ color: picked ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11.5 }}>
                            {f.name}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                </ScrollView>
                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                  DESIGNATED CLUB HEADS (AUTO-INVITED AFTER FACULTY ACCEPTS)
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {createStudentList.map((s) => {
                    const picked = newClubHeadIds.includes(s.id);
                    return (
                      <TouchableOpacity
                        key={s.id}
                        onPress={() =>
                          setNewClubHeadIds((prev) =>
                            prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]
                          )
                        }
                        style={[
                          styles.selChip,
                          {
                            backgroundColor: picked ? '#0284C7' : theme.card,
                            borderColor: picked ? '#0284C7' : theme.border,
                          },
                        ]}
                      >
                        <Text style={{ color: picked ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11.5 }}>
                          {s.name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['open', 'application'] as const).map((m) => (
                <TouchableOpacity
                  key={m}
                  onPress={() => setNewClubJoinMode(m)}
                  style={[styles.selChip, { flex: 1, alignItems: 'center', backgroundColor: newClubJoinMode === m ? theme.primary : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: newClubJoinMode === m ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                    {m === 'open' ? 'Open Joining' : 'By Application'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {['#0EA5E9', '#8B5CF6', '#EC4899', '#10B981', '#F59E0B'].map((c) => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setNewClubColor(c)}
                  style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c, borderWidth: newClubColor === c ? 3 : 0, borderColor: '#FFF' }}
                />
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
              <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card }]} onPress={() => setShowCreateClub(false)}>
                <Text style={{ color: theme.text, fontWeight: '700' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (newClubName.trim().length < 2) return;
                  try {
                    await clubsApi.createClub({
                      name: newClubName.trim(),
                      short_tagline: newClubTagline.trim() || null,
                      description: newClubDesc.trim(),
                      category: newClubCategory.trim() || 'General',
                      joining_mode: newClubJoinMode,
                      ticket_color: newClubColor,
                      ...(newClubCoordIds.length > 0 ? { faculty_coordinator_ids: newClubCoordIds } : {}),
                      ...(newClubAdvIds.length > 0 ? { faculty_advisor_ids: newClubAdvIds } : {}),
                      ...(newClubHeadIds.length > 0 ? { club_head_ids: newClubHeadIds } : {}),
                    });
                    setNewClubName('');
                    setNewClubTagline('');
                    setNewClubDesc('');
                    setNewClubCoordIds([]);
                    setNewClubAdvIds([]);
                    setNewClubHeadIds([]);
                    setShowCreateClub(false);
                    await loadClubs();
                  } catch (e: any) {
                    setStatusBanner(e.message);
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Create Club</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  counterBody: { padding: 16, paddingBottom: 110, maxWidth: 640, width: '100%', alignSelf: 'center' },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, marginBottom: 12 },
  ticketGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  bunchWrapper: { width: '47.5%', minWidth: 155, position: 'relative', marginBottom: 6 },
  stackLayer2: { position: 'absolute', top: 8, left: 6, right: -4, bottom: -6, borderRadius: 16 },
  stackLayer1: { position: 'absolute', top: 4, left: 3, right: -2, bottom: -3, borderRadius: 16 },
  topTicket: { borderRadius: 16, borderWidth: 1.5, overflow: 'hidden' },
  ticketStripe: { paddingHorizontal: 10, paddingVertical: 6, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  newTicketCard: {
    width: '47.5%',
    minWidth: 155,
    minHeight: 132,
    borderRadius: 16,
    borderWidth: 2,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
  },
  clubHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 56, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  miniPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  infoCard: { borderRadius: 20, padding: 16, borderWidth: 1 },
  boardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#1E293B',
    padding: 12,
    borderRadius: 12,
    marginBottom: 8,
  },
  unreadPill: { backgroundColor: '#FBBF24', minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  handoverCard: { borderRadius: 16, padding: 14, borderWidth: 1.5, marginBottom: 12 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2, 6, 23, 0.84)', justifyContent: 'center', padding: 18 },
  modalCard: { borderRadius: 24, padding: 20, borderWidth: 1, maxWidth: 480, width: '100%', alignSelf: 'center' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  selChip: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, borderWidth: 1 },
  btn: { paddingVertical: 13, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
