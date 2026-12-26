import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton } from '@/components/UI';
import { formatRoleLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubDetail, ClubHandover, ClubJoiningMode, ClubSummary, PageOut } from '@/types/clubs';

export default function ManageClubsScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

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
    <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void loadWorkspace({ silent: true });
            }}
            tintColor={palette.primary}
          />
        }
      >
        <View style={styles.inner}>
          <Text style={[styles.subtitle, { color: palette.textMuted }]}>
            Create clubs, govern roles and application modes, review applications, and handle coordinator handovers.
          </Text>

          {error ? <Banner tone="error" text={error} /> : null}
          {feedback ? <Banner tone="success" text={feedback} /> : null}

          <PrimaryButton
            title={showCreate ? 'Cancel New Club' : '+ Create a Club'}
            variant={showCreate ? 'secondary' : 'primary'}
            onPress={() => setShowCreate((v) => !v)}
          />

          {showCreate ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: palette.text }]}>New Club</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Club name (e.g., Robotics Guild)"
                placeholderTextColor={palette.textMuted}
                style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
              />
              <TextInput
                value={slug}
                onChangeText={setSlug}
                placeholder="URL slug (e.g., robotics-guild)"
                placeholderTextColor={palette.textMuted}
                autoCapitalize="none"
                style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
              />
              <TextInput
                value={category}
                onChangeText={setCategory}
                placeholder="Category (e.g., Tech, Cultural)"
                placeholderTextColor={palette.textMuted}
                style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
              />
              <TextInput
                value={tagline}
                onChangeText={setTagline}
                placeholder="Short tagline (optional)"
                placeholderTextColor={palette.textMuted}
                style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
              />
              <TextInput
                value={description}
                onChangeText={setDescription}
                placeholder="Description"
                placeholderTextColor={palette.textMuted}
                multiline
                style={[styles.input, styles.textarea, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
              />
              <TextInput
                value={ticketColor}
                onChangeText={setTicketColor}
                placeholder="Ticket hex color (#0F5C75)"
                placeholderTextColor={palette.textMuted}
                autoCapitalize="characters"
                style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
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
                          backgroundColor: active ? palette.primary : palette.surfaceAlt,
                          borderColor: active ? palette.primary : palette.border,
                        },
                      ]}
                    >
                      <Text style={{ color: active ? palette.primaryText : palette.text, fontWeight: '700', fontSize: 12.5 }}>
                        {m === 'open' ? 'Open Joining (JOIN)' : 'Application Required (APPLY)'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <PrimaryButton title="Create Club" loading={creating} onPress={() => void handleCreateClub()} />
            </Card>
          ) : null}

          {incoming.length > 0 ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: palette.text }]}>Incoming Coordinator Handovers</Text>
              {incoming.map((h) => (
                <View key={h.id} style={[styles.handoverBox, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
                  <Text style={{ color: palette.text, fontWeight: '700', fontSize: 14.5 }}>
                    {h.club_name || 'Club'}
                  </Text>
                  <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                    Requested {formatTimestampInCollegeTz(h.created_at, user?.college?.timezone)}
                  </Text>
                  {h.note ? <Text style={{ color: palette.text, fontSize: 13 }}>{h.note}</Text> : null}
                  <View style={styles.modeRow}>
                    <PrimaryButton
                      title="Accept"
                      loading={busyHandoverId === h.id}
                      onPress={() => void respondHandover(h, 'accepted')}
                    />
                    <PrimaryButton
                      title="Decline"
                      variant="secondary"
                      loading={busyHandoverId === h.id}
                      onPress={() => void respondHandover(h, 'declined')}
                    />
                  </View>
                </View>
              ))}
            </Card>
          ) : null}

          <Text style={[styles.sectionTitle, { color: palette.text }]}>Your Managed Clubs</Text>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : managedClubs.length === 0 ? (
            <Card>
              <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                You are not a faculty coordinator or advisor for any club yet. Create one above to get started.
              </Text>
            </Card>
          ) : (
            managedClubs.map((club) => (
              <Pressable
                key={club.id}
                onPress={() => router.push({ pathname: '/(manage)/manage-club/[clubId]', params: { clubId: club.id } })}
              >
                <Card>
                  <View style={styles.rowBetween}>
                    <Text style={[styles.clubName, { color: palette.text }]}>{club.name}</Text>
                    <Text style={{ color: palette.primary, fontSize: 11.5, fontWeight: '800' }}>
                      {club.joining_mode === 'open' ? 'OPEN JOIN' : 'APPLY'}
                    </Text>
                  </View>
                  <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                    {club.category} · {club.is_active ? 'Active' : 'Inactive'} · {club.member_count} members ·{' '}
                    {club.my_roles.map(formatRoleLabel).join(', ')}
                  </Text>
                </Card>
              </Pressable>
            ))
          )}

          <PrimaryButton title="Back to Home" variant="secondary" onPress={goBackToHome} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 16, paddingBottom: 40 },
  inner: { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 12 },
  subtitle: { fontSize: 13.5, lineHeight: 20 },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  center: { paddingVertical: 30, alignItems: 'center' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  textarea: { minHeight: 74, textAlignVertical: 'top' },
  modeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  handoverBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  clubName: { fontSize: 16, fontWeight: '800', flex: 1 },
});
