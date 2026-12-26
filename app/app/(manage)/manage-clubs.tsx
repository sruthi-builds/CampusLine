import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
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
import type { ClubDetail, ClubHandover, ClubJoiningMode, ClubSummary, PageOut } from '@/types/clubs';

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

  // Create Club form
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [category, setCategory] = useState('General');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [ticketColor, setTicketColor] = useState('#0F5C75');
  const [joiningMode, setJoiningMode] = useState<ClubJoiningMode>('application');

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

  const handleCreateClub = async () => {
    if (!accessToken || creating) return;
    setError(null);
    setFeedback(null);
    const cleanName = name.trim();
    const cleanSlug = slug.trim().toLowerCase();
    if (cleanName.length < 2 || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(cleanSlug)) {
      setError('Enter a club name (2+ chars) and valid slug (e.g., robotics-club).');
      return;
    }
    if (ticketColor.trim() && !/^#[0-9A-Fa-f]{6}$/.test(ticketColor.trim())) {
      setError('Ticket color must be a 6-digit hex code like #0F5C75.');
      return;
    }
    setCreating(true);
    try {
      const created = await apiRequest<ClubDetail>('/manage/clubs', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          name: cleanName,
          slug: cleanSlug,
          category: category.trim() || 'General',
          short_tagline: tagline.trim() || null,
          description: description.trim(),
          ticket_color: ticketColor.trim() || null,
          joining_mode: joiningMode,
          application_form_json: [],
        }),
      });
      setName('');
      setSlug('');
      setTagline('');
      setDescription('');
      setJoiningMode('application');
      setShowCreate(false);
      setFeedback(`Created "${created.name}". You are its Faculty Coordinator.`);
      void loadWorkspace({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create club.');
    } finally {
      setCreating(false);
    }
  };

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

      <DestButton
        theme="clubs"
        title={showCreate ? 'Cancel New Club' : '+ Create a Club'}
        variant={showCreate ? 'secondary' : 'primary'}
        onPress={() => setShowCreate((v) => !v)}
      />

      {showCreate ? (
        <DestPanel theme="clubs">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Charter New Club
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Club name (e.g., Robotics Guild)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={slug}
            onChangeText={setSlug}
            placeholder="URL slug (e.g., robotics-guild)"
            placeholderTextColor={t.textMuted}
            autoCapitalize="none"
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={category}
            onChangeText={setCategory}
            placeholder="Category (e.g., Tech, Cultural)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={tagline}
            onChangeText={setTagline}
            placeholder="Short tagline (optional)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="Description"
            placeholderTextColor={t.textMuted}
            multiline
            style={[styles.input, styles.textarea, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={ticketColor}
            onChangeText={setTicketColor}
            placeholder="Ticket hex color (#0F5C75)"
            placeholderTextColor={t.textMuted}
            autoCapitalize="characters"
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <View style={styles.modeRow}>
            {(['application', 'open'] as const).map((m) => {
              const active = joiningMode === m;
              return (
                <Pressable
                  key={m}
                  onPress={() => setJoiningMode(m)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? t.accent : t.surfaceAlt,
                      borderColor: active ? t.accent : t.border,
                    },
                  ]}
                >
                  <Text style={{ color: active ? t.onAccent : t.text, fontWeight: '700', fontSize: 12.5 }}>
                    {m === 'open' ? 'Open Joining (JOIN)' : 'Application Required (APPLY)'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <DestButton theme="clubs" title="Create Club" loading={creating} onPress={() => void handleCreateClub()} />
        </DestPanel>
      ) : null}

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
            You are not a faculty coordinator or advisor for any club yet. Create one above to get started.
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
