import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatRoleLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ClubRole, ClubRoleName } from '@/types/clubs';

export default function MyMembershipsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [memberships, setMemberships] = useState<ClubRole[]>([]);
  const [roleInvites, setRoleInvites] = useState<
    { id: string; club_name: string; from_name: string; role: ClubRoleName; custom_title: string | null; status: string }[]
  >([]);
  const [teamInvites, setTeamInvites] = useState<
    { team_id: string; team_name: string; club_name: string; status: string; forum_id: string | null }[]
  >([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!accessToken) return;
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const [data, rInvs, tInvs] = await Promise.all([
          apiRequest<ClubRole[]>('/clubs/my/memberships', { token: accessToken }),
          apiRequest<typeof roleInvites>('/clubs/my/invitations', { token: accessToken }).catch(() => []),
          apiRequest<typeof teamInvites>('/clubs/my/team-invitations', { token: accessToken }).catch(() => []),
        ]);
        setMemberships(data);
        setRoleInvites(rInvs);
        setTeamInvites(tInvs);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load memberships.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const goBackToClubs = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(student)/clubs');
    }
  };

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Railway Station"
      title="My Memberships"
      subtitle="Official active club memberships and station roles assigned to your account. Following a club does not appear here."
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void load({ silent: true });
      }}
    >
      {error ? (
        <DestPanel theme="clubs">
          <DestBanner theme="clubs" tone="error" text={error} />
          <DestButton theme="clubs" title="Retry" variant="secondary" onPress={() => void load()} />
        </DestPanel>
      ) : null}

      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}
      {roleInvites.filter((i) => i.status === 'pending').length > 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.emptyTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Pending Coordinator Invitations
          </Text>
          {roleInvites
            .filter((i) => i.status === 'pending')
            .map((inv) => (
              <View key={inv.id} style={{ gap: 6, paddingTop: 6, borderTopWidth: 1, borderColor: t.border }}>
                <Text style={{ color: t.text, fontWeight: '700' }}>
                  {inv.club_name} — {formatRoleLabel(inv.role)}
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>Invited by {inv.from_name}</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <DestButton
                    theme="clubs"
                    title="Accept"
                    onPress={async () => {
                      if (!accessToken) return;
                      await apiRequest(`/clubs/invitations/${inv.id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'accepted' }),
                      });
                      setFeedback(`Accepted ${formatRoleLabel(inv.role)} for ${inv.club_name}!`);
                      await load({ silent: true });
                    }}
                  />
                  <DestButton
                    theme="clubs"
                    title="Decline"
                    variant="danger"
                    onPress={async () => {
                      if (!accessToken) return;
                      await apiRequest(`/clubs/invitations/${inv.id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'declined' }),
                      });
                      setFeedback(`Declined invitation for ${inv.club_name}.`);
                      await load({ silent: true });
                    }}
                  />
                </View>
              </View>
            ))}
        </DestPanel>
      ) : null}

      {teamInvites.length > 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.emptyTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Organizing Teams
          </Text>
          {teamInvites.map((ti) => (
            <View key={ti.team_id} style={{ gap: 6, paddingTop: 6, borderTopWidth: 1, borderColor: t.border }}>
              <View style={styles.headerRow}>
                <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>
                  {ti.team_name} ({ti.club_name})
                </Text>
                <DestBadge theme="clubs" label={ti.status} tone={ti.status === 'accepted' ? 'success' : 'secondary'} />
              </View>
              {ti.status === 'invited' ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <DestButton
                    theme="clubs"
                    title="Accept"
                    onPress={async () => {
                      if (!accessToken) return;
                      await apiRequest(`/clubs/teams/${ti.team_id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'accepted' }),
                      });
                      setFeedback(`Joined ${ti.team_name} organizing team!`);
                      await load({ silent: true });
                    }}
                  />
                  <DestButton
                    theme="clubs"
                    title="Decline"
                    variant="danger"
                    onPress={async () => {
                      if (!accessToken) return;
                      await apiRequest(`/clubs/teams/${ti.team_id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'declined' }),
                      });
                      setFeedback(`Declined ${ti.team_name} team invitation.`);
                      await load({ silent: true });
                    }}
                  />
                </View>
              ) : ti.status === 'accepted' && ti.forum_id ? (
                <DestButton
                  theme="clubs"
                  title="Open Team Forum"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: '/(student)/chat/[forumId]',
                      params: { forumId: ti.forum_id!, title: `${ti.team_name} Team` },
                    })
                  }
                />
              ) : null}
            </View>
          ))}
        </DestPanel>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      ) : memberships.length === 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.emptyTitle, { color: t.text, fontFamily: SERIF_FONT }]}>
            No official memberships yet
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            Explore the Clubs Ticket Counter and join or apply to board your first club station.
          </Text>
          <DestButton theme="clubs" title="Explore Clubs Counter" onPress={goBackToClubs} />
        </DestPanel>
      ) : (
        memberships.map((m) => (
          <Pressable
            key={m.id}
            onPress={() =>
              router.push({ pathname: '/(student)/club/[clubId]', params: { clubId: m.club_id } })
            }
          >
            <DestPanel theme="clubs">
              <View style={styles.headerRow}>
                <Text style={[styles.clubName, { color: t.text, fontFamily: SERIF_FONT }]}>
                  {m.club_name || 'Club'}
                </Text>
                <DestBadge theme="clubs" label={formatRoleLabel(m.role)} tone="accent" />
              </View>
              {m.custom_title ? (
                <Text style={{ color: t.accentSecondary, fontSize: 13, fontWeight: '600' }}>
                  Title (display only): {m.custom_title}
                </Text>
              ) : null}
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Active since {formatTimestampInCollegeTz(m.created_at, user?.college?.timezone)}
              </Text>
              {m.role === 'student_coordinator' ? (
                <DestButton
                  theme="clubs"
                  title="Open Coordinator Desk"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: '/(student)/coordinator/[clubId]',
                      params: { clubId: m.club_id },
                    })
                  }
                />
              ) : null}
            </DestPanel>
          </Pressable>
        ))
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: 40, alignItems: 'center' },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  clubName: { fontSize: 17.5, fontWeight: '900', flex: 1 },
});
