import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, ChipRow, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubDetail } from '@/types/clubs';

interface ForumItem {
  id: string;
  club_id: string;
  name: string;
  description: string;
  visibility: 'public' | 'private_visible' | 'private_hidden';
  posting_policy: 'everyone' | 'admins_only';
  is_member: boolean;
  is_admin: boolean;
}

/** Railway departure-board styled forum menu inside a club's train. */
export default function ClubForumsScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { accessToken } = useAuth();
  const { palette } = useTheme();

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [forums, setForums] = useState<ForumItem[]>([]);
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

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const [c, f] = await Promise.all([
        apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken }),
        apiRequest<ForumItem[]>(`/forums?club_id=${clubId}`, { token: accessToken }),
      ]);
      setClub(c);
      setForums(f);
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
      setFeedback(`Boarded "${forum.name}".`);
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
      setFeedback('Added new forum to the departure board.');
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
      <Screen scroll={false}>
        <View style={styles.center}><ActivityIndicator size="large" color={palette.primary} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      {/* Split-flap railway departure board header */}
      <View style={styles.board}>
        <View style={styles.boardHeader}>
          <Text style={styles.boardTitle}>DEPARTURES · {club?.name.toUpperCase() || 'FORUMS'}</Text>
          <Text style={styles.boardSub}>PLATFORM BOARD</Text>
        </View>
        <View style={styles.boardCols}>
          <Text style={[styles.colHead, { flex: 3 }]}>FORUM</Text>
          <Text style={[styles.colHead, { flex: 1.5 }]}>ACCESS</Text>
          <Text style={[styles.colHead, { flex: 1.2, textAlign: 'right' }]}>STATUS</Text>
        </View>

        {forums.length === 0 ? (
          <Text style={styles.emptyBoard}>No visible forums departing yet.</Text>
        ) : (
          forums.map((f) => {
            const visLabel =
              f.visibility === 'public' ? 'PUBLIC' : f.visibility === 'private_visible' ? 'INVITE' : 'HIDDEN';
            const statusColor = f.is_member ? '#4ADE80' : f.visibility === 'public' ? '#FACC15' : '#F87171';
            return (
              <View key={f.id} style={styles.boardRow}>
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
                  <View style={{ flex: 3 }}>
                    <Text style={styles.forumName} numberOfLines={1}>{f.name.toUpperCase()}</Text>
                    <Text style={styles.forumMeta} numberOfLines={1}>
                      {f.posting_policy === 'admins_only' ? 'ANNOUNCEMENTS' : 'OPEN CHAT'}
                    </Text>
                  </View>
                  <Text style={[styles.accessText, { flex: 1.5 }]}>{visLabel}</Text>
                  <Text style={[styles.statusText, { flex: 1.2, color: statusColor }]}>
                    {f.is_member ? 'OPEN' : f.visibility === 'public' ? 'JOIN' : 'LOCKED'}
                  </Text>
                </Pressable>
                <View style={styles.rowActions}>
                  {!f.is_member && f.visibility === 'public' ? (
                    <PrimaryButton title="Join Forum" variant="secondary" loading={busy} onPress={() => void joinPublic(f)} />
                  ) : null}
                  {f.is_member || f.visibility === 'public' ? (
                    <PrimaryButton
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
                    <PrimaryButton
                      title="New Invite"
                      variant="secondary"
                      loading={busy}
                      onPress={() => void createInvite(f)}
                    />
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </View>

      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      {lastInvite ? (
        <Card>
          <Text style={{ color: palette.text, fontWeight: '800' }}>Active Invite ({lastInvite.forumName})</Text>
          <Text selectable style={{ color: palette.primary, fontSize: 18, fontWeight: '900', letterSpacing: 1 }}>
            {lastInvite.code}
          </Text>
          <PrimaryButton title="Revoke Invite Code" variant="danger" loading={busy} onPress={() => void revokeLastInvite()} />
        </Card>
      ) : null}

      <Card>
        <Text style={[styles.secTitle, { color: palette.text }]}>Join Private Forum with Invite</Text>
        <TextInput
          value={inviteCode}
          onChangeText={setInviteCode}
          placeholder="Paste invite code"
          placeholderTextColor={palette.textMuted}
          autoCapitalize="none"
          style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
        />
        <PrimaryButton title="Join by Invite" variant="secondary" loading={busy} onPress={() => void joinByInvite()} />
      </Card>

      {canManageForums ? (
        <Card>
          <Text style={[styles.secTitle, { color: palette.text }]}>Create Forum (Coordinator)</Text>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder="Forum name"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
          />
          <TextInput
            value={newDesc}
            onChangeText={setNewDesc}
            placeholder="Short description"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
          />
          <Text style={{ color: palette.textMuted, fontSize: 12, fontWeight: '600' }}>Visibility</Text>
          <ChipRow
            options={['public', 'private_visible', 'private_hidden']}
            value={newVis}
            onSelect={(v) => setNewVis(v as 'public' | 'private_visible' | 'private_hidden')}
          />
          <Text style={{ color: palette.textMuted, fontSize: 12, fontWeight: '600' }}>Posting Policy</Text>
          <ChipRow
            options={['everyone', 'admins_only']}
            value={newPolicy}
            onSelect={(v) => setNewPolicy(v as 'everyone' | 'admins_only')}
          />
          <PrimaryButton title="Add Forum to Board" loading={busy} onPress={() => void createForum()} />
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  board: { backgroundColor: '#0F172A', borderRadius: 16, padding: 14, gap: 10, borderWidth: 2, borderColor: '#334155' },
  boardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#334155', paddingBottom: 8 },
  boardTitle: { color: '#FACC15', fontSize: 14, fontWeight: '900', letterSpacing: 1 },
  boardSub: { color: '#94A3B8', fontSize: 10, fontWeight: '800' },
  boardCols: { flexDirection: 'row', paddingHorizontal: 4 },
  colHead: { color: '#64748B', fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  emptyBoard: { color: '#CBD5E1', fontSize: 13, paddingVertical: 14, textAlign: 'center' },
  boardRow: { backgroundColor: '#1E293B', borderRadius: 10, padding: 10, gap: 8, borderLeftWidth: 3, borderLeftColor: '#FACC15' },
  rowTap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  forumName: { color: '#F8FAFC', fontSize: 13.5, fontWeight: '900', letterSpacing: 0.6 },
  forumMeta: { color: '#94A3B8', fontSize: 10.5, fontWeight: '700' },
  accessText: { color: '#CBD5E1', fontSize: 11, fontWeight: '800' },
  statusText: { fontSize: 11, fontWeight: '900', textAlign: 'right' },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  secTitle: { fontSize: 15, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
