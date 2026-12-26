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
  unread_count?: number;
}

interface ClubTeamRow {
  id: string;
  name: string;
  description: string;
  forum_id: string | null;
  members: { user_id: string; name: string; status: string }[];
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

/** Editorial Newspaper Office forum index for a club. */
export default function ClubForumsScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { accessToken } = useAuth();
  const t = useDestination('forums');

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [forums, setForums] = useState<ForumItem[]>([]);
  const [teams, setTeams] = useState<ClubTeamRow[]>([]);
  const [teamName, setTeamName] = useState('');
  const [inviteStudentId, setInviteStudentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [inviteCode, setInviteCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newVis, setNewVis] = useState<'public' | 'private_visible' | 'private_hidden'>('public');
  const [newPolicy, setNewPolicy] = useState<'everyone' | 'admins_only'>('everyone');
  const [lastInvite, setLastInvite] = useState<{ id: string; code: string; forumName: string } | null>(null);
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
      const [c, f, tmRows] = await Promise.all([
        apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken }),
        apiRequest<ForumItem[]>(`/forums?club_id=${clubId}`, { token: accessToken }),
        apiRequest<ClubTeamRow[]>(`/clubs/${clubId}/teams`, { token: accessToken }).catch(() => []),
      ]);
      setClub(c);
      setForums(f);
      setTeams(tmRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load departure board.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  const canManageForums = Boolean(
    club?.my_roles.some((r) => r === 'faculty_coordinator' || r === 'student_coordinator')
  );

  const joinPublic = async (forum: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/forums/${forum.id}/join`, { method: 'POST', token: accessToken });
      setFeedback(`Joined "${forum.name}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join forum.');
    } finally {
      setBusy(false);
    }
  };

  const joinByInvite = async () => {
    if (!accessToken || !inviteCode.trim() || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ forum_id: string; name: string }>(
        `/forums/join-by-invite?code=${encodeURIComponent(inviteCode.trim())}`,
        { method: 'POST', token: accessToken }
      );
      setInviteCode('');
      setFeedback(`Joined "${res.name}" via invite link.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired invite code.');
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

  const createInvite = async (f: ForumItem) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const inv = await apiRequest<{ id: string; code: string; expires_at: string }>(
        `/forums/${f.id}/invites`,
        { method: 'POST', token: accessToken, body: JSON.stringify({ ttl_hours: 48 }) }
      );
      setLastInvite({ id: inv.id, code: inv.code, forumName: f.name });
      setFeedback(`Created 48h invite code for ${f.name}: ${inv.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create invite.');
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

  const revokeLastInvite = async () => {
    if (!accessToken || !lastInvite || busy) return;
    setBusy(true);
    try {
      await apiRequest(`/forums/invites/${lastInvite.id}/revoke`, { method: 'POST', token: accessToken });
      setFeedback(`Revoked invite ${lastInvite.code}.`);
      setLastInvite(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke invite.');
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
            const visLabel =
              f.visibility === 'public' ? 'PUBLIC' : f.visibility === 'private_visible' ? 'INVITE' : 'HIDDEN';
            const statusTone = f.is_member ? 'success' : f.visibility === 'public' ? 'accent' : 'danger';
            return (
              <View key={f.id} style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Pressable
                  onPress={() => {
                    if (f.is_member || f.visibility === 'public') {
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
                      label={f.is_member ? 'Joined' : f.visibility === 'public' ? 'Open' : 'Locked'}
                      tone={statusTone}
                    />
                  </View>
                </Pressable>
                <View style={styles.rowActions}>
                  {!f.is_member && f.visibility === 'public' ? (
                    <DestButton theme="forums" title="Join Forum" variant="secondary" loading={busy} onPress={() => void joinPublic(f)} />
                  ) : null}
                  {f.is_member || f.visibility === 'public' ? (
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
                  {f.is_admin ? (
                    <>
                      <DestButton
                        theme="forums"
                        title="New Invite"
                        variant="secondary"
                        loading={busy}
                        onPress={() => void createInvite(f)}
                      />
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

      {lastInvite ? (
        <DestPanel theme="forums">
          <Text style={{ color: t.text, fontWeight: '800', fontFamily: SERIF_FONT }}>
            Active Invite ({lastInvite.forumName})
          </Text>
          <Text selectable style={{ color: t.accent, fontSize: 19, fontWeight: '900', letterSpacing: 1.2 }}>
            {lastInvite.code}
          </Text>
          <DestButton theme="forums" title="Revoke Invite Code" variant="danger" loading={busy} onPress={() => void revokeLastInvite()} />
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
          Join Private Forum with Invite
        </Text>
        <TextInput
          value={inviteCode}
          onChangeText={setInviteCode}
          placeholder="Paste invite code"
          placeholderTextColor={t.textMuted}
          autoCapitalize="none"
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <DestButton theme="forums" title="Join by Invite" variant="secondary" loading={busy} onPress={() => void joinByInvite()} />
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
            Organizing Teams ({teams.length})
          </Text>
          {canManageForums ? (
            <View style={{ gap: 8 }}>
              <TextInput
                value={teamName}
                onChangeText={setTeamName}
                placeholder="Team name (e.g., Technical, Design, Logistics)"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <DestButton
                theme="forums"
                title="Create Team & Auto-Provision Forum"
                loading={busy}
                onPress={async () => {
                  if (!accessToken || !clubId || !teamName.trim()) return;
                  setBusy(true);
                  setError(null);
                  try {
                    await apiRequest(`/clubs/${clubId}/teams`, {
                      method: 'POST',
                      token: accessToken,
                      body: JSON.stringify({ name: teamName.trim() }),
                    });
                    setTeamName('');
                    setFeedback('Organizing team created with dedicated forum!');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not create team.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <TextInput
                value={inviteStudentId}
                onChangeText={setInviteStudentId}
                placeholder="Student UUID to invite to a team"
                autoCapitalize="none"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
          ) : null}
          {teams.map((tm) => (
            <View key={tm.id} style={[styles.columnRow, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
              <Text style={[styles.forumName, { color: t.text, fontFamily: SERIF_FONT }]}>{tm.name}</Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {tm.members.filter((m) => m.status === 'accepted').length} accepted ·{' '}
                {tm.members.filter((m) => m.status === 'invited').length} invited
              </Text>
              <View style={styles.rowActions}>
                {tm.forum_id ? (
                  <DestButton
                    theme="forums"
                    title="Open Team Forum"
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
                    title="Invite Student"
                    onPress={async () => {
                      if (!accessToken) return;
                      try {
                        await apiRequest(`/clubs/teams/${tm.id}/invite`, {
                          method: 'POST',
                          token: accessToken,
                          body: JSON.stringify({ user_id: inviteStudentId.trim() }),
                        });
                        setInviteStudentId('');
                        setFeedback(`Invitation sent for ${tm.name}.`);
                        await load();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Invite failed.');
                      }
                    }}
                  />
                ) : null}
              </View>
            </View>
          ))}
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
