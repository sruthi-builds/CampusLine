import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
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
import type { ClubHandover, ClubSummary, PageOut } from '@/types/clubs';

export default function ManageClubsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [managedClubs, setManagedClubs] = useState<ClubSummary[]>([]);
  const [incoming, setIncoming] = useState<ClubHandover[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busyHandoverId, setBusyHandoverId] = useState<string | null>(null);

  // Only College Administrators may create official college clubs (via /college-admin -> Clubs).
  const isCollegeAdmin = user?.role === 'college_admin';

  const loadWorkspace = useCallback(async (opts?: { silent?: boolean }) => {
    if (!accessToken) return;
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const [clubsResp, handoversResp] = await Promise.all([
        apiRequest<PageOut<ClubSummary>>('/clubs?member_only=true&limit=100', { token: accessToken }),
        apiRequest<ClubHandover[]>('/manage/clubs/handovers/incoming', { token: accessToken }),
      ]);
      setManagedClubs(clubsResp.items);
      setIncoming(handoversResp);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load management workspace.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useFocusEffect(
    useCallback(() => {
      void loadWorkspace({ silent: true });
    }, [loadWorkspace])
  );

  const respondHandover = async (h: ClubHandover, decision: 'accepted' | 'declined') => {
    if (!accessToken || busyHandoverId) return;
    setBusyHandoverId(h.id);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest<ClubHandover>(`/manage/clubs/${h.club_id}/handovers/${h.id}/respond`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ decision }),
      });
      setFeedback(`Handover ${decision} for ${h.club_name || 'club'}.`);
      void loadWorkspace({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to respond to handover.');
    } finally {
      setBusyHandoverId(null);
    }
  };

  const goBackToHome = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/home');
    }
  };

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Stationmaster's Office"
      title="Manage Clubs"
      subtitle="Create clubs, govern roles and application modes, review applications, and handle coordinator handovers."
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void loadWorkspace({ silent: true });
      }}
    >
      {error ? <DestBanner theme="clubs" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}

      {isCollegeAdmin ? (
        <DestButton
          theme="clubs"
          title="Create Official Club in College Admin"
          onPress={() => router.push('/college-admin')}
        />
      ) : (
        <DestPanel theme="clubs">
          <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
            Official college clubs are created by your College Administrator, who sends Faculty Coordinator
            and Faculty Advisor invitations for acceptance.
          </Text>
        </DestPanel>
      )}

      {incoming.length > 0 ? (
        <DestPanel theme="clubs">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Incoming Coordinator Handovers
          </Text>
          {incoming.map((h) => (
            <View key={h.id} style={[styles.handoverBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '800', fontSize: 14.5 }}>
                {h.club_name || 'Club'}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Requested {formatTimestampInCollegeTz(h.created_at, user?.college?.timezone)}
              </Text>
              {h.note ? <Text style={{ color: t.text, fontSize: 13 }}>{h.note}</Text> : null}
              <View style={styles.modeRow}>
                <DestButton
                  theme="clubs"
                  title="Accept"
                  loading={busyHandoverId === h.id}
                  onPress={() => void respondHandover(h, 'accepted')}
                />
                <DestButton
                  theme="clubs"
                  title="Decline"
                  variant="secondary"
                  loading={busyHandoverId === h.id}
                  onPress={() => void respondHandover(h, 'declined')}
                />
              </View>
            </View>
          ))}
        </DestPanel>
      ) : null}

      <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT, marginTop: 4 }]}>
        Your Managed Clubs
      </Text>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      ) : managedClubs.length === 0 ? (
        <DestPanel theme="clubs">
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            You are not a faculty coordinator or advisor for any club yet. Ask your College Administrator to send you an invitation.
          </Text>
        </DestPanel>
      ) : (
        managedClubs.map((club) => (
          <Pressable
            key={club.id}
            onPress={() => router.push({ pathname: '/(manage)/manage-club/[clubId]', params: { clubId: club.id } })}
          >
            <DestPanel theme="clubs">
              <View style={styles.rowBetween}>
                <Text style={[styles.clubName, { color: t.text, fontFamily: SERIF_FONT }]}>
                  {club.name}
                </Text>
                <DestBadge
                  theme="clubs"
                  label={club.joining_mode === 'open' ? 'Open Join' : 'Apply'}
                  tone={club.joining_mode === 'open' ? 'success' : 'accent'}
                />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                {club.category} · {club.is_active ? 'Active' : 'Inactive'} · {club.member_count} members ·{' '}
                {club.my_roles.map(formatRoleLabel).join(', ')}
              </Text>
            </DestPanel>
          </Pressable>
        ))
      )}

      <DestButton theme="clubs" title="Back to Home" variant="secondary" onPress={goBackToHome} />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 17, fontWeight: '800' },
  center: { paddingVertical: 30, alignItems: 'center' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  textarea: { minHeight: 74, textAlignVertical: 'top' },
  modeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  handoverBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  clubName: { fontSize: 17, fontWeight: '900', flex: 1 },
});
