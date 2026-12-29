import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, unwrapItems } from '../api/client';
import { PlatformTrainTopView } from '../components/art/PlatformTrainTopView';
import { TicketCounterHeader } from '../components/art/TicketCounterArt';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { TrainChatModal } from './TrainChatModal';

interface Props {
  onOpenClubEventsOnWheel: (club: { id: string; name: string }) => void;
  onOpenCreateEventForClub: (clubId: string) => void;
}

const LEAD_ROLES = ['faculty_coordinator', 'club_head', 'senior_core'];
const STAFF_ROLES = ['faculty_coordinator', 'faculty_advisor', 'club_head', 'senior_core'];

function primaryRoleLabel(roles: string[] | undefined): string | null {
  if (!roles || roles.length === 0) return null;
  if (roles.includes('faculty_coordinator')) return 'faculty_coordinator';
  if (roles.includes('faculty_advisor')) return 'faculty_advisor';
  if (roles.includes('club_head')) return 'club_head';
  if (roles.includes('senior_core')) return 'senior_core';
  if (roles.includes('junior_core')) return 'junior_core';
  return roles[0];
}

export const ClubsTicketCounterScreen: React.FC<Props> = ({
  onOpenClubEventsOnWheel,
  onOpenCreateEventForClub,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();

  const [clubs, setClubs] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Ticket tear-off animation state (~1s, skippable)
  const [tearingClub, setTearingClub] = useState<any>(null);
  const tearTimer = useRef<any>(null);

  // Handed ticket preview (Join / Apply / Enter Platform)
  const [ticketClub, setTicketClub] = useState<any>(null);
  const [applyAnswers, setApplyAnswers] = useState<Record<string, string>>({});
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Selected Club -> Top-Down Platform & Train Screen
  const [activeClub, setActiveClub] = useState<any>(null);
  const [clubForums, setClubForums] = useState<any[]>([]);
  const [clubEventCount, setClubEventCount] = useState(0);
  const [insideTrainBoard, setInsideTrainBoard] = useState(false);
  const [openForum, setOpenForum] = useState<any>(null);
  const [forumInvites, setForumInvites] = useState<any[]>([]);

  // Create Club (College Administrator only on /api/v1/manage/clubs)
  const [showCreateClub, setShowCreateClub] = useState(false);
  const [newClubName, setNewClubName] = useState('');
  const [newClubTagline, setNewClubTagline] = useState('');
  const [newClubDesc, setNewClubDesc] = useState('');
  const [newClubJoinMode, setNewClubJoinMode] = useState<'open' | 'application'>('open');
  const [newClubColor, setNewClubColor] = useState('#0EA5E9');

  // Create Forum modal (inside train departure board)
  const [showCreateForum, setShowCreateForum] = useState(false);
  const [forumName, setForumName] = useState('');
  const [forumVis, setForumVis] = useState<'public' | 'private_visible' | 'private_hidden'>('public');
  const [forumPosting, setForumPosting] = useState<'everyone' | 'admins_only'>('everyone');

  // Club Management modal
  const [showManage, setShowManage] = useState(false);
  const [clubDetail, setClubDetail] = useState<any>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [apps, setApps] = useState<any[]>([]);
  const [collegePeople, setCollegePeople] = useState<any[]>([]);
  const [incomingHandovers, setIncomingHandovers] = useState<any[]>([]);
  const [roleTargetId, setRoleTargetId] = useState('');
  const [roleType, setRoleType] = useState<'club_head' | 'senior_core' | 'junior_core' | 'faculty_coordinator' | 'faculty_advisor'>('senior_core');
  const [customTitle, setCustomTitle] = useState('');
  const [handoverToId, setHandoverToId] = useState('');

  const loadClubs = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `&q=${encodeURIComponent(search.trim())}` : '';
      const res = await apiRequest<any>(`/clubs?limit=100${q}`);
      setClubs(unwrapItems(res));
      if (user?.role === 'faculty' || user?.role === 'college_admin') {
        apiRequest<any[]>('/manage/clubs/handovers/incoming')
          .then((h) => setIncomingHandovers(Array.isArray(h) ? h : []))
          .catch(() => {});
      }
      apiRequest<any[]>('/forums/my/invitations')
        .then((invs) => setForumInvites(Array.isArray(invs) ? invs : []))
        .catch(() => {});
    } catch {
      setClubs([]);
    } finally {
      setLoading(false);
    }
  }, [search, user?.role]);

  useEffect(() => {
    loadClubs();
  }, [loadClubs]);

  const finishTearAndShowTicket = async (club: any) => {
    if (tearTimer.current) clearTimeout(tearTimer.current);
    setTearingClub(null);
    setApplyAnswers({});
    setStatusBanner(null);
    setTicketClub(club);
    try {
      const detail = await apiRequest<any>(`/clubs/${club.id}`);
      setTicketClub(detail);
    } catch {}
  };

  const handleSelectClubBunch = (club: any) => {
    apiRequest(`/clubs/${club.id}/visit`, { method: 'POST' }).catch(() => {});
    setTearingClub(club);
    tearTimer.current = setTimeout(() => {
      finishTearAndShowTicket(club);
    }, 950);
  };

  const loadClubForums = async (clubId: string) => {
    try {
      const list = await apiRequest<any[]>(`/forums?club_id=${clubId}`);
      setClubForums(Array.isArray(list) ? list : []);
    } catch {
      setClubForums([]);
    }
  };

  const enterClubPlatform = async (club: any) => {
    setTicketClub(null);
    setActiveClub(club);
    setInsideTrainBoard(false);
    try {
      const [forumsData, evs, detail] = await Promise.all([
        apiRequest<any[]>(`/forums?club_id=${club.id}`),
        apiRequest<any[]>(`/events?club_id=${club.id}`),
        apiRequest<any>(`/clubs/${club.id}`),
      ]);
      setClubForums(Array.isArray(forumsData) ? forumsData : []);
      setClubEventCount(Array.isArray(evs) ? evs.length : 0);
      setClubDetail(detail);
    } catch {}
  };

  const openManageModal = async () => {
    if (!activeClub) return;
    setShowManage(true);
    setStatusBanner(null);
    try {
      const [detail, people, memRes] = await Promise.all([
        apiRequest<any>(`/clubs/${activeClub.id}`),
        apiRequest<any[]>('/directory?q='),
        apiRequest<any>(`/manage/clubs/${activeClub.id}/members?limit=100`).catch(() => ({ items: [] })),
      ]);
      setClubDetail(detail);
      setCollegePeople(Array.isArray(people) ? people : []);
      setMembers(unwrapItems(memRes));
      const roles: string[] = detail?.my_roles || [];
      if (user?.role === 'college_admin' || roles.some((r) => STAFF_ROLES.includes(r))) {
        const a = await apiRequest<any>(`/manage/clubs/${activeClub.id}/applications?limit=100`).catch(() => ({ items: [] }));
        setApps(unwrapItems(a));
      }
    } catch (e: any) {
      setStatusBanner(e.message);
    }
  };

  // VIEW B: INSIDE A SELECTED CLUB -> TOP-DOWN PLATFORM & TRAIN OR DEPARTURE BOARD
  if (activeClub) {
    const myRoles: string[] = clubDetail?.my_roles || activeClub.my_roles || [];
    const isCoord = user?.role === 'college_admin' || myRoles.some((r) => LEAD_ROLES.includes(r));
    const isFacCoord = user?.role === 'college_admin' || myRoles.includes('faculty_coordinator');
    const accentColor = activeClub.ticket_color || '#0EA5E9';

    const groupedForums = {
      public: clubForums.filter((f) => f.visibility === 'public'),
      private_visible: clubForums.filter((f) => f.visibility === 'private_visible'),
      private_hidden: clubForums.filter((f) => f.visibility === 'private_hidden'),
    };

    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.clubHeader, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity
            onPress={() => {
              if (insideTrainBoard) setInsideTrainBoard(false);
              else {
                setActiveClub(null);
                loadClubs();
              }
            }}
            style={{ padding: 4 }}
          >
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: accentColor, letterSpacing: 1.2 }}>
              {insideTrainBoard ? 'INSIDE EXPRESS TRAIN · DEPARTURE BOARD' : 'TOP VIEW · STATION PLATFORM'}
            </Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }} numberOfLines={1}>
              {activeClub.name}
            </Text>
          </View>
          {isCoord && (
            <TouchableOpacity
              onPress={() => onOpenCreateEventForClub(activeClub.id)}
              style={[styles.miniPill, { backgroundColor: '#059669' }]}
            >
              <Ionicons name="add" size={15} color="#FFF" />
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Event</Text>
            </TouchableOpacity>
          )}
          {(myRoles.length > 0 || user?.role === 'college_admin') && (
            <TouchableOpacity
              onPress={openManageModal}
              style={[styles.miniPill, { backgroundColor: theme.primarySoft }]}
            >
              <Ionicons name="settings-outline" size={15} color={theme.primary} />
              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>Club</Text>
            </TouchableOpacity>
          )}
        </View>

        {!insideTrainBoard ? (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 110, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
            <PlatformTrainTopView
              isDark={theme.isDark}
              clubName={activeClub.name}
              accentColor={accentColor}
              forumCount={clubForums.length}
              eventCount={clubEventCount}
              onOpenForums={() => setInsideTrainBoard(true)}
              onOpenEvents={() => onOpenClubEventsOnWheel({ id: activeClub.id, name: activeClub.name })}
            />

            <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, marginTop: 14 }]}>
              <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>About {activeClub.name}</Text>
              <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 4, lineHeight: 19 }}>
                {clubDetail?.description || activeClub.short_tagline || ''}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                <Text style={[styles.metaTag, { backgroundColor: theme.primarySoft, color: theme.primary }]}>
                  {activeClub.member_count} members
                </Text>
                <Text style={[styles.metaTag, { backgroundColor: theme.primarySoft, color: theme.text }]}>
                  Role: {primaryRoleLabel(myRoles) || 'Visitor'}
                </Text>
                {clubDetail?.payments_disabled && (
                  <Text style={[styles.metaTag, { backgroundColor: 'rgba(16,185,129,0.16)', color: '#059669' }]}>
                    All Events Free (Payments Disabled)
                  </Text>
                )}
              </View>
            </View>
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 110, maxWidth: 640, width: '100%', alignSelf: 'center', gap: 14 }}>
            {statusBanner ? (
              <Text style={{ color: theme.primary, fontWeight: '800' }}>{statusBanner}</Text>
            ) : null}
            <View style={[styles.departureBoard, { backgroundColor: '#0B1120', borderColor: '#F59E0B' }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="train" size={20} color="#FBBF24" />
                  <Text style={{ color: '#FDE68A', fontWeight: '900', letterSpacing: 1.5, fontSize: 13 }}>
                    FORUM DEPARTURE BOARD
                  </Text>
                </View>
                {isCoord && (
                  <TouchableOpacity
                    onPress={() => setShowCreateForum(true)}
                    style={{ backgroundColor: '#F59E0B', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 }}
                  >
                    <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 11 }}>+ NEW FORUM</Text>
                  </TouchableOpacity>
                )}
              </View>

              {[
                { key: 'public' as const, label: 'OPEN CLUB FORUMS (STUDENTS ONLY)', color: '#38BDF8' },
                { key: 'private_visible' as const, label: 'PRIVATE FORUMS (MEMBERS & INVITEES)', color: '#FBBF24' },
                { key: 'private_hidden' as const, label: 'HIDDEN FORUMS (INVITE-ONLY)', color: '#F472B6' },
              ].map((sec) => {
                const list = groupedForums[sec.key];
                return (
                  <View key={sec.key} style={{ marginBottom: 12 }}>
                    <Text style={{ color: sec.color, fontSize: 10, fontWeight: '900', letterSpacing: 1.2, marginBottom: 6 }}>
                      {sec.label}
                    </Text>
                    {list.length === 0 ? (
                      <Text style={{ color: '#64748B', fontSize: 12, paddingLeft: 4 }}>No accessible forums in this track.</Text>
                    ) : (
                      list.map((f: any) => (
                        <TouchableOpacity
                          key={f.id}
                          onPress={async () => {
                            if (f.can_join_open) {
                              try {
                                await apiRequest(`/forums/${f.id}/join`, { method: 'POST' });
                                await loadClubForums(activeClub.id);
                              } catch (e: any) {
                                setStatusBanner(e.message);
                                return;
                              }
                            }
                            setOpenForum(f);
                          }}
                          style={styles.boardRow}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: '#F8FAFC', fontWeight: '800', fontSize: 14 }}>{f.name}</Text>
                            <Text style={{ color: '#94A3B8', fontSize: 11.5 }} numberOfLines={1}>
                              {f.can_join_open
                                ? 'Tap to join Open Club Forum'
                                : f.description || (f.posting_policy === 'admins_only' ? 'Admins only' : 'Open chat')}
                            </Text>
                          </View>
                          {f.unread_count > 0 && (
                            <View style={styles.unreadPill}>
                              <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 11 }}>{f.unread_count}</Text>
                            </View>
                          )}
                          <Ionicons name="chevron-forward" size={18} color="#FBBF24" />
                        </TouchableOpacity>
                      ))
                    )}
                  </View>
                );
              })}

              {forumInvites.length > 0 && (
                <View style={{ marginTop: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#1E293B', gap: 6 }}>
                  <Text style={{ color: '#38BDF8', fontSize: 10, fontWeight: '900', letterSpacing: 1.2 }}>
                    MY PENDING FORUM INVITATIONS
                  </Text>
                  {forumInvites.map((inv: any) => (
                    <View key={inv.id} style={styles.boardRow}>
                      <Text style={{ color: '#F8FAFC', fontWeight: '700', flex: 1, fontSize: 12.5 }}>
                        {inv.forum_name || 'Private Forum'}
                      </Text>
                      <TouchableOpacity
                        style={[styles.miniPill, { backgroundColor: '#059669' }]}
                        onPress={async () => {
                          await apiRequest(`/forums/invitations/${inv.id}/respond`, {
                            method: 'POST',
                            body: { decision: 'accepted' },
                          });
                          loadClubForums(activeClub.id);
                          loadClubs();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Accept</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                        onPress={async () => {
                          await apiRequest(`/forums/invitations/${inv.id}/respond`, {
                            method: 'POST',
                            body: { decision: 'declined' },
                          });
                          loadClubs();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Decline</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
            </View>
          </ScrollView>
        )}

        <TrainChatModal
          forumMeta={openForum}
          clubMembers={members}
          onClose={() => {
            setOpenForum(null);
            loadClubForums(activeClub.id);
          }}
        />

        {/* Create Forum Modal */}
        <Modal visible={showCreateForum} transparent animationType="slide" onRequestClose={() => setShowCreateForum(false)}>
          <View style={styles.modalBackdrop}>
            <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text, marginBottom: 12 }}>Create Train Forum</Text>
              <TextInput
                value={forumName}
                onChangeText={setForumName}
                placeholder="Forum Name (e.g. Hospitality Crew)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted, marginTop: 10, marginBottom: 6 }}>VISIBILITY</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {(['public', 'private_visible', 'private_hidden'] as const).map((v) => (
                  <TouchableOpacity
                    key={v}
                    onPress={() => setForumVis(v)}
                    style={[styles.selChip, { backgroundColor: forumVis === v ? theme.primary : theme.card, borderColor: theme.border }]}
                  >
                    <Text style={{ color: forumVis === v ? '#FFF' : theme.text, fontWeight: '800', fontSize: 11 }}>
                      {v === 'public' ? 'Public' : v === 'private_visible' ? 'Private Visible' : 'Hidden'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted, marginTop: 10, marginBottom: 6 }}>POSTING</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['everyone', 'admins_only'] as const).map((p) => (
                  <TouchableOpacity
                    key={p}
                    onPress={() => setForumPosting(p)}
                    style={[styles.selChip, { backgroundColor: forumPosting === p ? theme.accent : theme.card, borderColor: theme.border }]}
                  >
                    <Text style={{ color: forumPosting === p ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                      {p === 'everyone' ? 'Everyone can post' : 'Admins only'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card }]} onPress={() => setShowCreateForum(false)}>
                  <Text style={{ color: theme.text, fontWeight: '700' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]}
                  onPress={async () => {
                    if (!forumName.trim()) return;
                    try {
                      await apiRequest('/forums', {
                        method: 'POST',
                        body: {
                          club_id: activeClub.id,
                          name: forumName.trim(),
                          visibility: forumVis,
                          posting_policy: forumPosting,
                        },
                      });
                      setForumName('');
                      setShowCreateForum(false);
                      loadClubForums(activeClub.id);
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

        {/* Club Management Modal */}
        <Modal visible={showManage} animationType="slide" onRequestClose={() => setShowManage(false)}>
          <View style={{ flex: 1, backgroundColor: theme.bg }}>
            <View style={[styles.clubHeader, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
              <TouchableOpacity onPress={() => setShowManage(false)}>
                <Ionicons name="close" size={24} color={theme.text} />
              </TouchableOpacity>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Manage {activeClub.name}</Text>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
              {statusBanner && <Text style={{ color: theme.primary, fontWeight: '800' }}>{statusBanner}</Text>}

              {isFacCoord && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Payment Control</Text>
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: clubDetail?.payments_disabled ? '#059669' : '#D97706' }]}
                    onPress={async () => {
                      await apiRequest(`/manage/clubs/${activeClub.id}/payments`, {
                        method: 'PATCH',
                        body: { payments_disabled: !clubDetail?.payments_disabled },
                      });
                      openManageModal();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800' }}>
                      {clubDetail?.payments_disabled ? 'Payments Disabled (Tap to Re-Enable)' : 'Disable Payments Club-Wide (All Free)'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {(user?.role === 'college_admin' || myRoles.some((r) => STAFF_ROLES.includes(r))) && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Membership Applications ({apps.length})</Text>
                  {apps.length === 0 ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No applications yet.</Text>
                  ) : (
                    apps.map((a) => (
                      <View key={a.id} style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 8 }}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>
                          {a.applicant_name || a.applicant_email} — {a.status}
                        </Text>
                        <Text style={{ fontSize: 12, color: theme.textMuted }}>{JSON.stringify(a.answers_json || {})}</Text>
                        {a.status === 'pending' && isCoord && (
                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                            <TouchableOpacity
                              style={[styles.miniPill, { backgroundColor: '#059669' }]}
                              onPress={async () => {
                                await apiRequest(`/manage/clubs/${activeClub.id}/applications/${a.id}/decision`, {
                                  method: 'POST',
                                  body: { decision: 'approved' },
                                });
                                openManageModal();
                              }}
                            >
                              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Approve</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                              onPress={async () => {
                                await apiRequest(`/manage/clubs/${activeClub.id}/applications/${a.id}/decision`, {
                                  method: 'POST',
                                  body: { decision: 'rejected', review_note: 'Not selected this cycle' },
                                });
                                openManageModal();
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

              {isFacCoord && (
                <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Invite Club Role (Recipient Must Accept)</Text>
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
                    {(['club_head', 'senior_core', 'junior_core', 'faculty_coordinator', 'faculty_advisor'] as const).map((r) => (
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
                    placeholder="Custom Title (optional)"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                  />
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: theme.primary }]}
                    onPress={async () => {
                      if (!roleTargetId) return;
                      try {
                        await apiRequest(`/manage/clubs/${activeClub.id}/invitations`, {
                          method: 'POST',
                          body: { to_user_id: roleTargetId, role: roleType, custom_title: customTitle.trim() || null },
                        });
                        setStatusBanner('Role invitation sent! The nominee must accept it before activation.');
                      } catch (e: any) {
                        setStatusBanner(e.message);
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800' }}>Send Role Invitation</Text>
                  </TouchableOpacity>
                </View>
              )}

              <View style={[styles.infoCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>Members ({members.length}) & Handover</Text>
                {members.map((m: any) => (
                  <Text key={m.id || m.user_id} style={{ color: theme.textMuted, fontSize: 12.5 }}>
                    • {m.user_name || m.user_email} — {m.custom_title || m.role}
                  </Text>
                ))}
                {myRoles.includes('faculty_coordinator') && (
                  <View style={{ gap: 6, marginTop: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: theme.text }}>Handover Coordinator Role to Faculty:</Text>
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
                          await apiRequest(`/manage/clubs/${activeClub.id}/handovers`, {
                            method: 'POST',
                            body: { to_user_id: handoverToId },
                          });
                          setStatusBanner('Handover sent! Once accepted, your coordinator role transfers.');
                        } catch (e: any) {
                          setStatusBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800' }}>Send Handover Request</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </ScrollView>
          </View>
        </Modal>
      </View>
    );
  }

  // VIEW A: GRAND STATION TICKET COUNTER TABLE
  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <TicketCounterHeader
        isDark={theme.isDark}
        tearingClubName={tearingClub?.name || null}
        tearingColor={tearingClub?.ticket_color || '#0EA5E9'}
        onSkipTear={() => tearingClub && finishTearAndShowTicket(tearingClub)}
      />

      <ScrollView contentContainerStyle={styles.counterBody}>
        {incomingHandovers.map((h) => (
          <View key={h.id} style={[styles.handoverCard, { backgroundColor: theme.card, borderColor: '#F59E0B' }]}>
            <Text style={{ fontWeight: '900', color: theme.text }}>
              Incoming Coordinator Handover: {h.club_name}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <TouchableOpacity
                style={[styles.miniPill, { backgroundColor: '#059669' }]}
                onPress={async () => {
                  await apiRequest(`/manage/clubs/${h.club_id}/handovers/${h.id}/respond`, {
                    method: 'POST',
                    body: { decision: 'accepted' },
                  });
                  loadClubs();
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept Handover</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniPill, { backgroundColor: '#DC2626' }]}
                onPress={async () => {
                  await apiRequest(`/manage/clubs/${h.club_id}/handovers/${h.id}/respond`, {
                    method: 'POST',
                    body: { decision: 'declined' },
                  });
                  loadClubs();
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}

        <View style={[styles.searchBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Ionicons name="search" size={18} color={theme.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search club tickets..."
            placeholderTextColor={theme.textMuted}
            style={{ flex: 1, color: theme.text, fontSize: 14, paddingVertical: 10 }}
          />
        </View>

        <Text style={{ fontSize: 11, fontWeight: '900', color: theme.textMuted, letterSpacing: 1.1, marginBottom: 10 }}>
          TAP A TICKET BUNCH ON THE COUNTER · RECENTLY VISITED ON TOP
        </Text>

        {loading ? (
          <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 28 }} />
        ) : (
          <View style={styles.ticketGrid}>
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
              const topRole = primaryRoleLabel(club.my_roles);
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
                        {(club.category || 'CLUB').toUpperCase()} · {club.joining_mode === 'open' ? 'OPEN' : 'APPLY'}
                      </Text>
                      {topRole && <Ionicons name="checkmark-circle" size={14} color="#FFF" />}
                    </View>
                    <View style={{ padding: 12 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: theme.text }} numberOfLines={2}>
                        {club.name}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 4 }} numberOfLines={2}>
                        {club.short_tagline || ''}
                      </Text>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color }}>
                          {club.member_count} {club.member_count === 1 ? 'member' : 'members'}
                        </Text>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: theme.textMuted }}>
                          {topRole ? topRole.replace(/_/g, ' ') : 'Tear ticket →'}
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

      {/* Handed Torn Ticket Action Sheet */}
      <Modal visible={Boolean(ticketClub)} transparent animationType="fade" onRequestClose={() => setTicketClub(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: ticketClub?.ticket_color || theme.primary, borderWidth: 2 }]}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: ticketClub?.ticket_color || theme.primary, letterSpacing: 1.4 }}>
              TORN CLUB TICKET · ADMIT ONE
            </Text>
            <Text style={{ fontSize: 22, fontWeight: '900', color: theme.text, marginTop: 4 }}>{ticketClub?.name}</Text>
            <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 4, lineHeight: 19 }}>
              {ticketClub?.description || ticketClub?.short_tagline}
            </Text>

            {statusBanner && <Text style={{ color: theme.success, fontWeight: '800', marginTop: 8 }}>{statusBanner}</Text>}

            {ticketClub &&
              !(ticketClub.my_roles?.length > 0) &&
              ticketClub.joining_mode === 'application' &&
              user?.role === 'student' &&
              (Array.isArray(ticketClub.application_form_json) && ticketClub.application_form_json.length > 0 ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  {ticketClub.application_form_json.map((q: any, idx: number) => {
                    const qKey = q.id || q.key || q.name || `q_${idx}`;
                    return (
                      <View key={qKey}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: theme.text, marginBottom: 4 }}>
                          {q.label || q.question || qKey}
                        </Text>
                        <TextInput
                          value={applyAnswers[qKey] || ''}
                          onChangeText={(t) => setApplyAnswers((p) => ({ ...p, [qKey]: t }))}
                          placeholder="Write your response..."
                          placeholderTextColor={theme.textMuted}
                          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                        />
                      </View>
                    );
                  })}
                </View>
              ) : (
                <Text style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 12 }}>
                  No additional application questions — submit your membership application below.
                </Text>
              ))}

            <View style={{ gap: 8, marginTop: 16 }}>
              {ticketClub && !(ticketClub.my_roles?.length > 0) && user?.role === 'student' && (
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: ticketClub.ticket_color || theme.primary }]}
                  onPress={async () => {
                    try {
                      if (ticketClub.joining_mode === 'open') {
                        await apiRequest(`/clubs/${ticketClub.id}/join`, { method: 'POST' });
                        setStatusBanner('Welcome! You joined this club.');
                        setTicketClub({ ...ticketClub, my_roles: ['member'] });
                        loadClubs();
                      } else {
                        // Uses exact backend contract: answers_json (empty object when form has no questions)
                        const hasQuestions =
                          Array.isArray(ticketClub.application_form_json) &&
                          ticketClub.application_form_json.length > 0;
                        await apiRequest(`/clubs/${ticketClub.id}/applications`, {
                          method: 'POST',
                          body: { answers_json: hasQuestions ? applyAnswers : {} },
                        });
                        setStatusBanner('Application submitted! Club leaders will review it soon.');
                        loadClubs();
                      }
                    } catch (e: any) {
                      setStatusBanner(e.message);
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '900' }}>
                    {ticketClub.joining_mode === 'open' ? 'Join Club Instantly' : 'Submit Membership Application'}
                  </Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.primary }]}
                onPress={() => ticketClub && enterClubPlatform(ticketClub)}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Step onto Club Platform & Train →</Text>
              </TouchableOpacity>

              <TouchableOpacity style={{ alignSelf: 'center', padding: 6 }} onPress={() => setTicketClub(null)}>
                <Text style={{ color: theme.textMuted, fontWeight: '700' }}>Back to Ticket Counter</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Create New Club Modal (College Admin Only) */}
      <Modal visible={showCreateClub} transparent animationType="slide" onRequestClose={() => setShowCreateClub(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
            <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text }}>Print New Club Ticket</Text>
            <TextInput value={newClubName} onChangeText={setNewClubName} placeholder="Club Name" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
            <TextInput value={newClubTagline} onChangeText={setNewClubTagline} placeholder="Short Tagline" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
            <TextInput value={newClubDesc} onChangeText={setNewClubDesc} placeholder="Description" multiline placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card, minHeight: 70 }]} />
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
                  if (!newClubName.trim()) return;
                  try {
                    await apiRequest('/manage/clubs', {
                      method: 'POST',
                      body: {
                        name: newClubName.trim(),
                        short_tagline: newClubTagline.trim() || null,
                        description: newClubDesc.trim(),
                        category: 'general',
                        joining_mode: newClubJoinMode,
                        ticket_color: newClubColor,
                      },
                    });
                    setNewClubName('');
                    setNewClubTagline('');
                    setNewClubDesc('');
                    setShowCreateClub(false);
                    loadClubs();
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
  topTicket: { borderRadius: 16, borderWidth: 1.5, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 8, elevation: 5 },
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
  clubHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  miniPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  infoCard: { borderRadius: 20, padding: 16, borderWidth: 1 },
  metaTag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, fontSize: 11.5, fontWeight: '800', overflow: 'hidden' },
  departureBoard: { borderRadius: 22, padding: 16, borderWidth: 2 },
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
  modalCard: {
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 24,
    elevation: 16,
  },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  selChip: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, borderWidth: 1 },
  btn: { paddingVertical: 13, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
