import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ClubDetail } from '@/types/clubs';

interface ForumItem {
  id: string;
  club_id: string | null;
  name: string;
  description: string;
  visibility: 'public' | 'private_visible' | 'private_hidden';
  posting_policy: 'everyone' | 'admins_only';
  forum_type?: string;
  is_member: boolean;
  is_admin: boolean;
  can_join_open?: boolean;
  unread_count?: number;
}

interface ClubTeamRow {
  id: string;
  name: string;
  description: string;
  parent_vertical_id?: string | null;
  forum_id: string | null;
  members: { user_id: string; name: string; status: string; position?: string; permissions?: Record<string, boolean> }[];
}

interface ForumMemberRow {
  user_id: string;
  name: string;
  role: string;
}

interface ForumInviteRow {
  id: string;
  code: string;
  expires_at: string;
  is_revoked: boolean;
}

interface IncomingForumInviteRow {
  id: string;
  forum_id: string;
  forum_name: string;
  from_name: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
  is_revoked: boolean;
  is_expired: boolean;
  expires_at: string;
  created_at: string;
}

interface ForumModeratorRow {
  user_id: string;
  name: string;
  email: string;
  reason: string | null;
  granted_at: string;
}

interface DirMatch {
  id: string;
  name: string;
  email: string;
  role: string;
}

/** Editorial Newspaper Office forum index for a club. */
export default function ClubForumsScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('forums');

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [forums, setForums] = useState<ForumItem[]>([]);
  const [teams, setTeams] = useState<ClubTeamRow[]>([]);
  const [teamName, setTeamName] = useState('');
  const [teamParentId, setTeamParentId] = useState<string | null>(null);
  const [inviteStudentId, setInviteStudentId] = useState('');
  const [invitePosition, setInvitePosition] = useState('vertical_member');
  const [inviteCustomPos, setInviteCustomPos] = useState('');
  const [invitePerms, setInvitePerms] = useState<Record<string, boolean>>({});
  const [vertDirQuery, setVertDirQuery] = useState('');
  const [vertDirMatches, setVertDirMatches] = useState<DirMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newVis, setNewVis] = useState<'public' | 'private_visible' | 'private_hidden'>('public');
  const [newPolicy, setNewPolicy] = useState<'everyone' | 'admins_only'>('everyone');
  const [myForumInvites, setMyForumInvites] = useState<IncomingForumInviteRow[]>([]);
  const [inviteTargetForum, setInviteTargetForum] = useState<ForumItem | null>(null);
  const [inviteTargetUserId, setInviteTargetUserId] = useState('');
  const [inviteTtlHours, setInviteTtlHours] = useState('72');
  const [modForum, setModForum] = useState<ForumItem | null>(null);
  const [moderators, setModerators] = useState<ForumModeratorRow[]>([]);
  const [modUserId, setModUserId] = useState('');
  const [modReason, setModReason] = useState('');
  const [dirSearch, setDirSearch] = useState('');
  const [dirMatches, setDirMatches] = useState<DirMatch[]>([]);
  const [adminView, setAdminView] = useState<{
    forumName: string;
    members: ForumMemberRow[];
    invites: ForumInviteRow[];
  } | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const [c, f, tmRows, myInvs] = await Promise.all([
        apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken }),
        apiRequest<ForumItem[]>(`/forums?club_id=${clubId}`, { token: accessToken }),
        apiRequest<ClubTeamRow[]>(`/clubs/${clubId}/teams`, { token: accessToken }).catch(() => []),
        apiRequest<IncomingForumInviteRow[]>('/forums/my/invitations', { token: accessToken }).catch(() => []),
      ]);
      setClub(c);
      setForums(f);
      setTeams(tmRows);
      setMyForumInvites(Array.isArray(myInvs) ? myInvs : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load departure board.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['forums', 'clubs', 'appointments', 'responsibilities'], load);

  const canManageForums = Boolean(
    user?.role === 'student' && club?.my_roles.includes('club_head')
  );

  const searchCollegeUsers = async () => {
    if (!accessToken || !dirSearch.trim()) return;
    setError(null);
    try {
      const rows = await apiRequest<DirMatch[]>(
        `/directory?q=${encodeURIComponent(dirSearch.trim())}`,
        { token: accessToken }
      );
      setDirMatches(Array.isArray(rows) ? rows.filter((r) => r.id !== user?.id) : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  };

  const respondForumInvite = async (inviteId: string, decision: 'accepted' | 'declined') => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/invitations/${inviteId}/respond`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ decision }),
      });
      setFeedback(`Forum invitation ${decision}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not respond to invitation.');
    } finally {
      setBusy(false);
    }
  };

  const sendRecipientInvite = async () => {
    if (!accessToken || !inviteTargetForum || busy) return;
    if (!inviteTargetUserId.trim()) {
      setError('Select or enter a target user UUID.');
      return;
    }
    const ttl = Math.min(720, Math.max(1, parseInt(inviteTtlHours, 10) || 72));
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${inviteTargetForum.id}/invitations`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          target_user_id: inviteTargetUserId.trim(),
          ttl_hours: ttl,
        }),
      });
      setFeedback(`Sent recipient-specific invitation for "${inviteTargetForum.name}".`);
      setInviteTargetForum(null);
      setInviteTargetUserId('');
      setDirMatches([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send invitation.');
    } finally {
      setBusy(false);
    }
  };

  const openModeratorPanel = async (f: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const mods = await apiRequest<ForumModeratorRow[]>(`/forums/${f.id}/moderators`, {
        token: accessToken,
      });
      setModForum(f);
      setModerators(Array.isArray(mods) ? mods : []);
      setModUserId('');
      setModReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load forum moderators.');
    } finally {
      setBusy(false);
    }
  };

  const grantModerator = async () => {
    if (!accessToken || !modForum || busy) return;
    if (!modUserId.trim()) {
      setError('Select or enter a user UUID to grant moderation rights.');
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${modForum.id}/moderators`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          user_id: modUserId.trim(),
          reason: modReason.trim(),
        }),
      });
      setFeedback(`Granted Open Club Forum moderator rights on "${modForum.name}".`);
      setModUserId('');
      setModReason('');
      setDirMatches([]);
      await openModeratorPanel(modForum);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not grant moderator rights.');
    } finally {
      setBusy(false);
    }
  };

  const revokeModerator = async (targetId: string, targetName: string) => {
    if (!accessToken || !modForum || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${modForum.id}/moderators/${targetId}`, {
        method: 'DELETE',
        token: accessToken,
      });
      setFeedback(`Revoked moderator rights for ${targetName}.`);
      await openModeratorPanel(modForum);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke moderator rights.');
    } finally {
      setBusy(false);
    }
  };

  const joinPublic = async (forum: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${forum.id}/join`, { method: 'POST', token: accessToken });
      setFeedback(`Joined "${forum.name}". Joining this forum does not grant club membership.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join forum.');
    } finally {
      setBusy(false);
    }
  };

  const leavePublic = async (forum: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${forum.id}/leave`, { method: 'POST', token: accessToken });
      setFeedback(`Left "${forum.name}". Your club memberships remain unchanged.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not leave forum.');
    } finally {
      setBusy(false);
    }
  };

  const createForum = async () => {
    if (!accessToken || !clubId || !newName.trim() || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/forums', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          club_id: clubId,
          name: newName.trim(),
          description: newDesc.trim(),
          visibility: newVis,
          posting_policy: newPolicy,
        }),
      });
      setNewName('');
      setNewDesc('');
      setFeedback('Published new forum column.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create forum.');
    } finally {
      setBusy(false);
    }
  };

  const inspectForumAdmin = async (f: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const [members, invites] = await Promise.all([
        apiRequest<ForumMemberRow[]>(`/forums/${f.id}/members`, { token: accessToken }),
        apiRequest<ForumInviteRow[]>(`/forums/${f.id}/invites`, { token: accessToken }),
      ]);
      setAdminView({ forumName: f.name, members, invites });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load forum members/invites.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="forums" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="forums"
      kicker="The Campus Gazette · Editorial Desk"
      title={club ? `${club.name} Forums` : 'Club Forums'}
      subtitle="Public editions, invite-only columns, and club dispatches."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {/* Editorial Masthead Forum Index */}
      <DestPanel theme="forums">
        <View style={[styles.mastheadRow, { borderBottomColor: t.accent }]}>
          <Text style={[styles.mastheadTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            {(club?.name || 'CAMPUS').toUpperCase()} EDITION
          </Text>
          <Text style={[styles.mastheadMeta, { color: t.accentSecondary }]}>
            {forums.length} {forums.length === 1 ? 'COLUMN' : 'COLUMNS'}
          </Text>
        </View>

        {forums.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13.5, paddingVertical: 12, textAlign: 'center', fontStyle: 'italic' }}>
            No visible forum columns published yet.
          </Text>
        ) : (
          forums.map((f) => {
            const isOpenClubForum =
              f.visibility === 'public' && (!f.forum_type || f.forum_type === 'general');
            const canJoinOpen =
              f.can_join_open ?? (isOpenClubForum && !f.is_member && user?.role === 'student');
            const canEnterChat = f.is_member || f.is_admin;
            const visLabel = isOpenClubForum
              ? 'OPEN STUDENT FORUM'
              : f.visibility === 'private_visible'
              ? 'RESTRICTED'
              : 'ASSIGNED ONLY';
            const statusTone = canEnterChat
              ? 'success'
              : isOpenClubForum
              ? 'accent'
              : 'danger';
            return (
              <View key={f.id} style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Pressable
                  onPress={() => {
                    if (canEnterChat) {
                      router.push({
                        pathname: '/(student)/chat/[forumId]',
                        params: { forumId: f.id, title: f.name, clubId: f.club_id },
                      });
                    }
                  }}
                  style={styles.rowTap}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.forumName, { color: t.text, fontFamily: SERIF_FONT }]} numberOfLines={1}>
                      {f.name}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>
                      {f.forum_type ? `${f.forum_type.replace('_', ' ').toUpperCase()} · ` : ''}
                      {f.posting_policy === 'admins_only' ? 'Editorial Announcements Only' : 'Open Reader Discussion'} · {visLabel}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                    {(f.unread_count ?? 0) > 0 ? (
                      <DestBadge theme="forums" label={`${f.unread_count} unread`} tone="accent" />
                    ) : null}
                    <DestBadge
                      theme="forums"
                      label={
                        f.is_member
                          ? 'Joined'
                          : f.is_admin
                          ? 'Moderator'
                          : isOpenClubForum
                          ? 'Open'
                          : 'Restricted'
                      }
                      tone={statusTone}
                    />
                  </View>
                </Pressable>
                <View style={styles.rowActions}>
                  {canJoinOpen ? (
                    <DestButton theme="forums" title="Join Forum" variant="secondary" loading={busy} onPress={() => void joinPublic(f)} />
                  ) : null}
                  {isOpenClubForum && f.is_member && user?.role === 'student' ? (
                    <DestButton theme="forums" title="Leave Forum" variant="secondary" loading={busy} onPress={() => void leavePublic(f)} />
                  ) : null}
                  {canEnterChat ? (
                    <DestButton
                      theme="forums"
                      title="Open Chat"
                      onPress={() =>
                        router.push({
                          pathname: '/(student)/chat/[forumId]',
                          params: { forumId: f.id, title: f.name, clubId: f.club_id },
                        })
                      }
                    />
                  ) : null}
                  {!canEnterChat && !isOpenClubForum ? (
                    <Text style={{ color: t.textMuted, fontSize: 11.5, fontStyle: 'italic' }}>
                      Authorised assignment required
                    </Text>
                  ) : null}
                  {f.is_admin ? (
                    <>
                      <DestButton
                        theme="forums"
                        title="Invite User"
                        variant="secondary"
                        loading={busy}
                        onPress={() => {
                          setInviteTargetForum(f);
                          setModForum(null);
                          setDirMatches([]);
                        }}
                      />
                      {isOpenClubForum && canManageForums ? (
                        <DestButton
                          theme="forums"
                          title="Moderators"
                          variant="secondary"
                          loading={busy}
                          onPress={() => {
                            setInviteTargetForum(null);
                            void openModeratorPanel(f);
                          }}
                        />
                      ) : null}
                      <DestButton
                        theme="forums"
                        title="Members & Invites"
                        variant="secondary"
                        loading={busy}
                        onPress={() => void inspectForumAdmin(f)}
                      />
                    </>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </DestPanel>

      {error ? <DestBanner theme="forums" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="forums" tone="success" text={feedback} /> : null}

      {/* Recipient-Specific Forum Invitation Inbox */}
      <DestPanel theme="forums">
        <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
          My Forum Invitations ({myForumInvites.filter((i) => i.status === 'pending' && !i.is_revoked && !i.is_expired).length} pending)
        </Text>
        {myForumInvites.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 12.5, fontStyle: 'italic' }}>
            No incoming forum invitations.
          </Text>
        ) : (
          myForumInvites.map((inv) => {
            const actionable = inv.status === 'pending' && !inv.is_revoked && !inv.is_expired;
            const statusLabel = inv.is_revoked
              ? 'REVOKED'
              : inv.is_expired && inv.status === 'pending'
              ? 'EXPIRED'
              : inv.status.toUpperCase();
            return (
              <View
                key={inv.id}
                style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: actionable ? t.accent : t.border }]}
              >
                <View style={styles.rowTap}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.forumName, { color: t.text, fontFamily: SERIF_FONT }]} numberOfLines={1}>
                      {inv.forum_name}
                    </Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      Invited by {inv.from_name}
                    </Text>
                  </View>
                  <DestBadge
                    theme="forums"
                    label={statusLabel}
                    tone={inv.status === 'accepted' ? 'success' : actionable ? 'accent' : 'danger'}
                  />
                </View>
                {actionable ? (
                  <View style={styles.rowActions}>
                    <DestButton
                      theme="forums"
                      title="Accept"
                      loading={busy}
                      disabled={busy}
                      onPress={() => void respondForumInvite(inv.id, 'accepted')}
                    />
                    <DestButton
                      theme="forums"
                      title="Decline"
                      variant="danger"
                      disabled={busy}
                      onPress={() => void respondForumInvite(inv.id, 'declined')}
                    />
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </DestPanel>

      {/* Send Recipient-Specific Forum Invitation */}
      {inviteTargetForum ? (
        <DestPanel theme="forums">
          <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            Send Invitation — {inviteTargetForum.name}
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12 }}>
            Shareable invite codes are disabled. Invitations are delivered directly to the chosen
            college user&apos;s inbox and require acceptance.
          </Text>
          <View style={styles.rowActions}>
            <TextInput
              value={dirSearch}
              onChangeText={setDirSearch}
              placeholder="Search college user by name/email"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <DestButton theme="forums" title="Find" variant="secondary" onPress={() => void searchCollegeUsers()} />
          </View>
          {dirMatches.map((m) => (
            <Pressable
              key={m.id}
              onPress={() => setInviteTargetUserId(m.id)}
              style={[
                styles.columnRow,
                {
                  backgroundColor: t.surfaceAlt,
                  borderColor: inviteTargetUserId === m.id ? t.accent : t.border,
                },
              ]}
            >
              <Text style={{ color: t.text, fontWeight: '700' }}>
                {m.name} ({m.role})
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{m.email}</Text>
            </Pressable>
          ))}
          <TextInput
            value={inviteTargetUserId}
            onChangeText={setInviteTargetUserId}
            placeholder="Target user UUID"
            autoCapitalize="none"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={inviteTtlHours}
            onChangeText={setInviteTtlHours}
            keyboardType="number-pad"
            placeholder="Expires in hours (default 72)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <View style={styles.rowActions}>
            <DestButton theme="forums" title="Send Invitation" loading={busy} onPress={() => void sendRecipientInvite()} />
            <DestButton theme="forums" title="Cancel" variant="secondary" onPress={() => setInviteTargetForum(null)} />
          </View>
        </DestPanel>
      ) : null}

      {/* Open Club Forum Moderator Grant / Revoke Panel */}
      {modForum && canManageForums ? (
        <DestPanel theme="forums">
          <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            Open Club Forum Moderators — {modForum.name}
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12 }}>
            Explicit, revocable, audited moderation grants for Open Club Forums. Revoking removes
            access immediately if the user is not an ordinary member.
          </Text>
          {moderators.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 12.5, fontStyle: 'italic' }}>
              No explicit moderators granted yet.
            </Text>
          ) : (
            moderators.map((mod) => (
              <View key={mod.user_id} style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <View style={styles.rowTap}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.text, fontWeight: '800' }}>{mod.name}</Text>
                    <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                      {mod.email}
                      {mod.reason ? ` · ${mod.reason}` : ''}
                    </Text>
                  </View>
                  <DestButton
                    theme="forums"
                    title="Revoke"
                    variant="danger"
                    loading={busy}
                    onPress={() => void revokeModerator(mod.user_id, mod.name)}
                  />
                </View>
              </View>
            ))
          )}
          <View style={styles.rowActions}>
            <TextInput
              value={dirSearch}
              onChangeText={setDirSearch}
              placeholder="Search user to grant moderator"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <DestButton theme="forums" title="Find" variant="secondary" onPress={() => void searchCollegeUsers()} />
          </View>
          {dirMatches.map((m) => (
            <Pressable
              key={m.id}
              onPress={() => setModUserId(m.id)}
              style={[
                styles.columnRow,
                {
                  backgroundColor: t.surfaceAlt,
                  borderColor: modUserId === m.id ? t.accent : t.border,
                },
              ]}
            >
              <Text style={{ color: t.text, fontWeight: '700' }}>
                {m.name} ({m.role})
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{m.email}</Text>
            </Pressable>
          ))}
          <TextInput
            value={modUserId}
            onChangeText={setModUserId}
            placeholder="User UUID to grant moderator"
            autoCapitalize="none"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={modReason}
            onChangeText={setModReason}
            placeholder="Reason / audit note (optional)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <View style={styles.rowActions}>
            <DestButton theme="forums" title="Grant Moderator" loading={busy} onPress={() => void grantModerator()} />
            <DestButton theme="forums" title="Close" variant="secondary" onPress={() => setModForum(null)} />
          </View>
        </DestPanel>
      ) : null}

      {adminView ? (
        <DestPanel theme="forums">
          <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            {adminView.forumName} — Members ({adminView.members.length}) & Invites ({adminView.invites.length})
          </Text>
          {adminView.members.map((m) => (
            <Text key={m.user_id} style={{ color: t.textMuted, fontSize: 12.5 }}>
              • {m.name} ({m.role})
            </Text>
          ))}
          {adminView.invites.map((inv) => (
            <Text key={inv.id} style={{ color: inv.is_revoked ? t.danger : t.accent, fontSize: 12 }}>
              Invite: {inv.code} {inv.is_revoked ? '(revoked)' : ''}
            </Text>
          ))}
          <DestButton theme="forums" title="Close" variant="secondary" onPress={() => setAdminView(null)} />
        </DestPanel>
      ) : null}

      <DestPanel theme="forums">
        <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
          Restricted Forum Access
        </Text>
        <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
          Only Open Club Forums allow eligible students to join directly. All restricted,
          leadership, coordination, and vertical forums require an authorised appointment or
          assignment from the responsible club or college authority.
        </Text>
      </DestPanel>

      {canManageForums ? (
        <DestPanel theme="forums">
          <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            Publish New Column (Coordinator)
          </Text>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder="Forum name"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={newDesc}
            onChangeText={setNewDesc}
            placeholder="Short description"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>Visibility</Text>
          <DestChipRow
            theme="forums"
            options={['public', 'private_visible', 'private_hidden']}
            value={newVis}
            onSelect={(v) => setNewVis(v as 'public' | 'private_visible' | 'private_hidden')}
          />
          <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>Posting Policy</Text>
          <DestChipRow
            theme="forums"
            options={['everyone', 'admins_only']}
            value={newPolicy}
            onSelect={(v) => setNewPolicy(v as 'everyone' | 'admins_only')}
          />
          <DestButton theme="forums" title="Publish Forum Column" loading={busy} onPress={() => void createForum()} />
        </DestPanel>
      ) : null}

      {canManageForums || teams.length > 0 ? (
        <DestPanel theme="forums">
          <Text style={[styles.secTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            Verticals & Organizing Teams ({teams.length})
          </Text>
          {canManageForums ? (
            <View style={{ gap: 8 }}>
              <TextInput
                value={teamName}
                onChangeText={setTeamName}
                placeholder="Vertical name (e.g., Technical, Design, Logistics)"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              {teams.length > 0 ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>
                    Parent Vertical (optional — creates sub-vertical)
                  </Text>
                  <View style={styles.rowActions}>
                    <DestButton
                      theme="forums"
                      title="Top-level"
                      variant={teamParentId === null ? 'primary' : 'secondary'}
                      onPress={() => setTeamParentId(null)}
                    />
                    {teams.map((pt) => (
                      <DestButton
                        key={`pv-${pt.id}`}
                        theme="forums"
                        title={pt.name}
                        variant={teamParentId === pt.id ? 'primary' : 'secondary'}
                        onPress={() => setTeamParentId(pt.id)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
              <DestButton
                theme="forums"
                title="Create Vertical & Auto-Provision Forum"
                loading={busy}
                onPress={async () => {
                  if (!accessToken || !clubId || !teamName.trim()) return;
                  setBusy(true);
                  setError(null);
                  try {
                    await apiRequest(`/clubs/${clubId}/teams`, {
                      method: 'POST',
                      token: accessToken,
                      body: JSON.stringify({
                        name: teamName.trim(),
                        parent_vertical_id: teamParentId,
                      }),
                    });
                    setTeamName('');
                    setTeamParentId(null);
                    setFeedback('Vertical created with dedicated forum!');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not create vertical.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '800', marginTop: 6 }}>
                Invite Student to a Vertical
              </Text>
              <View style={styles.rowActions}>
                <TextInput
                  value={vertDirQuery}
                  onChangeText={setVertDirQuery}
                  placeholder="Search student name or email..."
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <DestButton
                  theme="forums"
                  title="Find"
                  variant="secondary"
                  onPress={async () => {
                    if (!accessToken || !vertDirQuery.trim()) return;
                    try {
                      const rows = await apiRequest<DirMatch[]>(
                        `/directory?q=${encodeURIComponent(vertDirQuery.trim())}`,
                        { token: accessToken }
                      );
                      setVertDirMatches(rows.filter((r) => r.role === 'student' && r.id !== user?.id));
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Directory search failed.');
                    }
                  }}
                />
              </View>
              {vertDirMatches.slice(0, 5).map((m) => (
                <Pressable
                  key={`vm-${m.id}`}
                  onPress={() => setInviteStudentId(m.id)}
                  style={[
                    styles.columnRow,
                    { backgroundColor: t.surfaceAlt, borderColor: inviteStudentId === m.id ? t.accent : t.border },
                  ]}
                >
                  <Text style={{ color: t.text, fontWeight: '700', fontSize: 12.5 }}>{m.name} — tap to select</Text>
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{m.email}</Text>
                </Pressable>
              ))}
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Position</Text>
              <View style={styles.rowActions}>
                {(['vertical_head', 'vertical_member', 'senior_core', 'junior_core', 'custom'] as const).map((pos) => (
                  <DestButton
                    key={`pos-${pos}`}
                    theme="forums"
                    title={pos.replace(/_/g, ' ')}
                    variant={invitePosition === pos ? 'primary' : 'secondary'}
                    onPress={() => setInvitePosition(pos)}
                  />
                ))}
              </View>
              {invitePosition === 'custom' ? (
                <TextInput
                  value={inviteCustomPos}
                  onChangeText={setInviteCustomPos}
                  placeholder="Custom position title (e.g., Media Lead)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
              ) : null}
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>
                Explicit Delegated Permissions (optional)
              </Text>
              <View style={styles.rowActions}>
                {(['create_activity', 'manage_verticals', 'manage_events', 'scan_qr'] as const).map((flag) => {
                  const on = Boolean(invitePerms[flag]);
                  return (
                    <DestButton
                      key={`ip-${flag}`}
                      theme="forums"
                      title={on ? `✓ ${flag.replace(/_/g, ' ')}` : `+ ${flag.replace(/_/g, ' ')}`}
                      variant={on ? 'primary' : 'secondary'}
                      onPress={() => setInvitePerms((prev) => ({ ...prev, [flag]: !prev[flag] }))}
                    />
                  );
                })}
              </View>
              <TextInput
                value={inviteStudentId}
                onChangeText={setInviteStudentId}
                placeholder="Selected Student UUID"
                autoCapitalize="none"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
          ) : null}
          {teams.map((tm) => {
            const parentName = tm.parent_vertical_id
              ? teams.find((x) => x.id === tm.parent_vertical_id)?.name
              : null;
            return (
              <View key={tm.id} style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={[styles.forumName, { color: t.text, fontFamily: SERIF_FONT }]}>
                  {parentName ? `${parentName} / ` : ''}{tm.name}
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>
                  {tm.members.filter((m) => m.status === 'accepted').length} accepted ·{' '}
                  {tm.members.filter((m) => m.status === 'invited').length} invited
                </Text>
                {canManageForums && tm.members.filter((m) => m.status === 'accepted' || m.status === 'invited').length > 0 ? (
                  <View style={{ gap: 4, marginTop: 4 }}>
                    {tm.members
                      .filter((m) => m.status === 'accepted' || m.status === 'invited')
                      .map((m) => {
                        const hasCreateAct = Boolean(m.permissions?.create_activity);
                        return (
                          <View
                            key={`${tm.id}-${m.user_id}`}
                            style={{ gap: 4, paddingTop: 4, borderTopWidth: 1, borderColor: t.border }}
                          >
                            <Text style={{ color: t.text, fontSize: 12.5, fontWeight: '700' }}>
                              {m.name} · {(m.position || 'vertical_member').replace(/_/g, ' ')} ({m.status})
                            </Text>
                            <View style={styles.rowActions}>
                              <DestButton
                                theme="forums"
                                title={hasCreateAct ? 'Revoke create_activity' : 'Grant create_activity'}
                                variant="secondary"
                                onPress={async () => {
                                  if (!accessToken) return;
                                  const nextPerms: Record<string, boolean> = { ...(m.permissions || {}) };
                                  if (hasCreateAct) delete nextPerms.create_activity;
                                  else nextPerms.create_activity = true;
                                  try {
                                    await apiRequest(`/clubs/teams/${tm.id}/members/${m.user_id}`, {
                                      method: 'PATCH',
                                      token: accessToken,
                                      body: JSON.stringify({ permissions_json: nextPerms }),
                                    });
                                    setFeedback(`Updated permissions for ${m.name}.`);
                                    await load();
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : 'Update failed.');
                                  }
                                }}
                              />
                              <DestButton
                                theme="forums"
                                title="Remove"
                                variant="danger"
                                onPress={async () => {
                                  if (!accessToken) return;
                                  try {
                                    await apiRequest(`/clubs/teams/${tm.id}/members/${m.user_id}`, {
                                      method: 'DELETE',
                                      token: accessToken,
                                    });
                                    setFeedback(`Removed ${m.name} from ${tm.name}.`);
                                    await load();
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : 'Remove failed.');
                                  }
                                }}
                              />
                            </View>
                          </View>
                        );
                      })}
                  </View>
                ) : null}
                <View style={styles.rowActions}>
                  {tm.forum_id ? (
                    <DestButton
                      theme="forums"
                      title="Open Vertical Forum"
                      variant="secondary"
                      onPress={() =>
                        router.push({
                          pathname: '/(student)/chat/[forumId]',
                          params: { forumId: tm.forum_id!, title: `${tm.name} Team` },
                        })
                      }
                    />
                  ) : null}
                  {canManageForums && inviteStudentId.trim() ? (
                    <DestButton
                      theme="forums"
                      title="Send Vertical Invite"
                      onPress={async () => {
                        if (!accessToken) return;
                        const pos =
                          invitePosition === 'custom'
                            ? inviteCustomPos.trim() || 'custom_member'
                            : invitePosition;
                        const cleanPerms: Record<string, boolean> = {};
                        Object.entries(invitePerms).forEach(([k, v]) => {
                          if (v) cleanPerms[k] = true;
                        });
                        try {
                          await apiRequest(`/clubs/teams/${tm.id}/invite`, {
                            method: 'POST',
                            token: accessToken,
                            body: JSON.stringify({
                              user_id: inviteStudentId.trim(),
                              position: pos,
                              permissions_json: cleanPerms,
                            }),
                          });
                          setInviteStudentId('');
                          setInviteCustomPos('');
                          setInvitePerms({});
                          setVertDirMatches([]);
                          setFeedback(`Invitation sent for ${tm.name} (${pos.replace(/_/g, ' ')}).`);
                          await load();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Invite failed.');
                        }
                      }}
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  mastheadRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', borderBottomWidth: 2, paddingBottom: 8 },
  mastheadTitle: { fontSize: 15.5, fontWeight: '900', letterSpacing: 1 },
  mastheadMeta: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.9 },
  columnRow: { borderRadius: 6, borderWidth: 1, padding: 12, gap: 9 },
  rowTap: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  forumName: { fontSize: 16.5, fontWeight: '900' },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  secTitle: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
