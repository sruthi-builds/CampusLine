import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { pickAndUploadImage } from '@/utils/mediaUpload';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { ApplicationFormEditor } from '@/components/clubs/ApplicationFormEditor';
import {
  formatRoleLabel,
  formatStatusLabel,
  formatTimestampInCollegeTz,
} from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import type {
  AppointableClubRole,
  ClubApplication,
  ClubDetail,
  ClubHandover,
  ClubJoiningMode,
  ClubRole,
  PageOut,
} from '@/types/clubs';

export default function ManageClubDetailScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [members, setMembers] = useState<ClubRole[]>([]);
  const [applications, setApplications] = useState<ClubApplication[]>([]);
  const [handovers, setHandovers] = useState<ClubHandover[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Settings drafts
  const [nameDraft, setNameDraft] = useState('');
  const [taglineDraft, setTaglineDraft] = useState('');
  const [modeDraft, setModeDraft] = useState<ClubJoiningMode>('application');

  // Role appoint draft
  const [appointUserId, setAppointUserId] = useState('');
  const [appointRole, setAppointRole] = useState<AppointableClubRole>('student_coordinator');
  const [appointTitle, setAppointTitle] = useState('');
  const [dirQuery, setDirQuery] = useState('');
  const [dirMatches, setDirMatches] = useState<{ id: string; name: string; email: string; role: string }[]>([]);

  // Handover draft
  const [handoverToUserId, setHandoverToUserId] = useState('');
  const [handoverNote, setHandoverNote] = useState('');

  const searchDirectory = async () => {
    if (!accessToken || !dirQuery.trim()) return;
    try {
      const rows = await apiRequest<{ id: string; name: string; email: string; role: string }[]>(
        `/directory?q=${encodeURIComponent(dirQuery.trim())}`,
        { token: accessToken }
      );
      setDirMatches(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  };

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const [detail, mems, apps, hos] = await Promise.all([
        apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken }),
        apiRequest<PageOut<ClubRole>>(`/manage/clubs/${clubId}/members?limit=100`, { token: accessToken }),
        apiRequest<PageOut<ClubApplication>>(`/manage/clubs/${clubId}/applications?limit=100`, { token: accessToken }),
        apiRequest<ClubHandover[]>(`/manage/clubs/${clubId}/handovers`, { token: accessToken }),
      ]);
      setClub(detail);
      setNameDraft(detail.name);
      setTaglineDraft(detail.short_tagline || '');
      setModeDraft(detail.joining_mode);
      setMembers(mems.items);
      setApplications(apps.items);
      setHandovers(hos);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load club governance data.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  const isFacultyCoord = Boolean(club?.my_roles.includes('faculty_coordinator'));

  const runAction = async (fn: () => Promise<void>, okMsg: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await fn();
      setFeedback(okMsg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(manage)/manage-clubs');
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="clubs" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  if (!club) {
    return (
      <DestinationScreen theme="clubs" kicker="Stationmaster's Office" title="Club Governance">
        <DestPanel theme="clubs">
          <DestBanner theme="clubs" tone="error" text={error || 'Club not found.'} />
          <DestButton theme="clubs" title="Back" variant="secondary" onPress={goBack} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Stationmaster's Office"
      title={club.name}
      subtitle={`${club.category} · ${club.is_active ? 'Active' : 'Inactive'} · ${club.joining_mode === 'open' ? 'Open Joining' : 'Application Required'} · Payments ${club.payments_disabled ? 'Disabled' : 'Enabled'}`}
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="clubs" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}
      {!isFacultyCoord ? (
        <DestBanner theme="clubs" tone="info" text="Advisor mode: you have read-only access to members, applications, and handovers." />
      ) : null}

      <DestPanel theme="clubs">
        <View style={styles.rowWrap}>
          <DestBadge theme="clubs" label={club.is_active ? 'Active' : 'Inactive'} tone={club.is_active ? 'success' : 'danger'} />
          <DestBadge theme="clubs" label={club.joining_mode === 'open' ? 'Open Join' : 'Apply'} tone="accent" />
          <DestBadge theme="clubs" label={club.payments_disabled ? 'Payments Off' : 'Payments On'} tone="secondary" />
        </View>

        {isFacultyCoord ? (
          <View style={{ gap: 10, marginTop: 4 }}>
            <TextInput
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder="Club name"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <TextInput
              value={taglineDraft}
              onChangeText={setTaglineDraft}
              placeholder="Short tagline"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <View style={styles.rowWrap}>
              {(['application', 'open'] as const).map((m) => (
                <Pressable
                  key={m}
                  onPress={() => setModeDraft(m)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: modeDraft === m ? t.accent : t.surfaceAlt,
                      borderColor: modeDraft === m ? t.accent : t.border,
                    },
                  ]}
                >
                  <Text style={{ color: modeDraft === m ? t.onAccent : t.text, fontWeight: '700', fontSize: 12 }}>
                    {m === 'open' ? 'Open Joining' : 'Application'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <DestButton
              theme="clubs"
              title="Save Club Settings"
              loading={busy}
              onPress={() =>
                void runAction(async () => {
                  await apiRequest(`/manage/clubs/${club.id}`, {
                    method: 'PATCH',
                    token: accessToken || undefined,
                    body: JSON.stringify({
                      name: nameDraft.trim(),
                      short_tagline: taglineDraft.trim(),
                      joining_mode: modeDraft,
                    }),
                  });
                }, 'Club settings updated.')
              }
            />
            <View style={styles.rowWrap}>
              <DestButton
                theme="clubs"
                title={club.payments_disabled ? 'Enable Payments' : 'Disable Payments'}
                variant="secondary"
                loading={busy}
                onPress={() =>
                  void runAction(async () => {
                    await apiRequest(`/manage/clubs/${club.id}/payments`, {
                      method: 'PATCH',
                      token: accessToken || undefined,
                      body: JSON.stringify({ payments_disabled: !club.payments_disabled }),
                    });
                  }, 'Payment setting updated.')
                }
              />
              <DestButton
                theme="clubs"
                title="Upload Club Logo"
                variant="secondary"
                loading={busy}
                onPress={async () => {
                  if (!accessToken) return;
                  setBusy(true);
                  setError(null);
                  try {
                    const up = await pickAndUploadImage(`/clubs/${club.id}/logo`, accessToken, [1, 1]);
                    if (up) {
                      setFeedback('Club logo updated.');
                      await load();
                    }
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Logo upload failed.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <DestButton
                theme="clubs"
                title={club.is_active ? 'Deactivate Club' : 'Reactivate Club'}
                variant={club.is_active ? 'danger' : 'secondary'}
                loading={busy}
                onPress={() =>
                  void runAction(async () => {
                    await apiRequest(`/manage/clubs/${club.id}`, {
                      method: 'PATCH',
                      token: accessToken || undefined,
                      body: JSON.stringify({ is_active: !club.is_active }),
                    });
                  }, 'Club active status updated.')
                }
              />
            </View>
          </View>
        ) : null}
      </DestPanel>

      {/* Application Form Builder (faculty coordinator only; advisors stay read-only) */}
      {isFacultyCoord ? (
        <ApplicationFormEditor
          initialForm={club.application_form_json || []}
          saving={busy}
          onSave={async (formJson) => {
            await runAction(async () => {
              await apiRequest(`/manage/clubs/${club.id}/application-form`, {
                method: 'PUT',
                token: accessToken || undefined,
                body: JSON.stringify({ application_form_json: formJson }),
              });
            }, 'Application form updated.');
          }}
        />
      ) : null}

      {/* Applications */}
      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Applications ({applications.length})
        </Text>
        {applications.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No applications yet.</Text>
        ) : (
          applications.map((a) => (
            <View key={a.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '700' }}>
                {a.applicant_name || a.applicant_email || a.user_id} · {formatStatusLabel(a.status)}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {formatTimestampInCollegeTz(a.created_at, user?.college?.timezone)}
              </Text>
              {isFacultyCoord && a.status === 'pending' ? (
                <View style={styles.rowWrap}>
                  <DestButton
                    theme="clubs"
                    title="Approve"
                    loading={busy}
                    onPress={() =>
                      void runAction(async () => {
                        await apiRequest(`/manage/clubs/${club.id}/applications/${a.id}/decision`, {
                          method: 'POST',
                          token: accessToken || undefined,
                          body: JSON.stringify({ decision: 'approved' }),
                        });
                      }, 'Application approved.')
                    }
                  />
                  <DestButton
                    theme="clubs"
                    title="Reject"
                    variant="danger"
                    loading={busy}
                    onPress={() =>
                      void runAction(async () => {
                        await apiRequest(`/manage/clubs/${club.id}/applications/${a.id}/decision`, {
                          method: 'POST',
                          token: accessToken || undefined,
                          body: JSON.stringify({ decision: 'rejected' }),
                        });
                      }, 'Application rejected.')
                    }
                  />
                </View>
              ) : null}
            </View>
          ))
        )}
      </DestPanel>

      {/* Members & Roles */}
      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Members & Roles ({members.length})
        </Text>
        {members.map((m) => (
          <View key={m.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
            <Text style={{ color: t.text, fontWeight: '700' }}>
              {m.user_name || m.user_email || m.user_id} — {formatRoleLabel(m.role)}
            </Text>
            {m.custom_title ? (
              <Text style={{ color: t.textMuted, fontSize: 12 }}>Title (display only): {m.custom_title}</Text>
            ) : null}
            {isFacultyCoord ? (
              <DestButton
                theme="clubs"
                title="Remove Role"
                variant="danger"
                loading={busy}
                onPress={() =>
                  void runAction(async () => {
                    await apiRequest(`/manage/clubs/${club.id}/roles/${m.id}`, {
                      method: 'DELETE',
                      token: accessToken || undefined,
                      body: JSON.stringify({ removal_reason: 'Removed via management workspace' }),
                    });
                  }, 'Role removed.')
                }
              />
            ) : null}
          </View>
        ))}

        {isFacultyCoord ? (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Text style={[styles.subTitle, { color: t.accentSecondary }]}>Appoint Role (Search Directory or Paste UUID)</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={dirQuery}
                onChangeText={setDirQuery}
                placeholder="Search name or email..."
                placeholderTextColor={t.textMuted}
                style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <DestButton theme="clubs" title="Find" variant="secondary" onPress={() => void searchDirectory()} />
            </View>
            {dirMatches.slice(0, 5).map((u) => (
              <Pressable
                key={u.id}
                onPress={() => {
                  setAppointUserId(u.id);
                  if (u.role === 'faculty_mgmt') setHandoverToUserId(u.id);
                }}
                style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}
              >
                <Text style={{ color: t.text, fontWeight: '700', fontSize: 12.5 }}>
                  {u.name} ({u.role}) — tap to select
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{u.email}</Text>
              </Pressable>
            ))}
            <TextInput
              value={appointUserId}
              onChangeText={setAppointUserId}
              placeholder="Target user UUID"
              placeholderTextColor={t.textMuted}
              autoCapitalize="none"
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <View style={styles.rowWrap}>
              {(['student_coordinator', 'advisor', 'faculty_coordinator'] as const).map((r) => (
                <Pressable
                  key={r}
                  onPress={() => setAppointRole(r)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: appointRole === r ? t.accent : t.surfaceAlt,
                      borderColor: appointRole === r ? t.accent : t.border,
                    },
                  ]}
                >
                  <Text style={{ color: appointRole === r ? t.onAccent : t.text, fontSize: 11.5, fontWeight: '700' }}>
                    {formatRoleLabel(r)}
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={appointTitle}
              onChangeText={setAppointTitle}
              placeholder="Custom title (display only, optional)"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <DestButton
              theme="clubs"
              title="Send Coordinator Invitation (Accept Required)"
              loading={busy}
              onPress={() =>
                void runAction(async () => {
                  await apiRequest(`/manage/clubs/${club.id}/invitations`, {
                    method: 'POST',
                    token: accessToken || undefined,
                    body: JSON.stringify({
                      to_user_id: appointUserId.trim(),
                      role: appointRole,
                      custom_title: appointTitle.trim() || null,
                    }),
                  });
                  setAppointUserId('');
                  setAppointTitle('');
                }, 'Invitation sent! Recipient must accept before role becomes active.')
              }
            />
            <DestButton
              theme="clubs"
              title="Provision Community Forums"
              variant="secondary"
              loading={busy}
              onPress={() =>
                void runAction(async () => {
                  await apiRequest(`/clubs/${club.id}/forums/provision-community`, {
                    method: 'POST',
                    token: accessToken || undefined,
                  });
                }, 'Provisioned Faculty, Student Coordinators, Organizing & General forums.')
              }
            />
          </View>
        ) : null}
      </DestPanel>

      {/* Handovers */}
      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Coordinator Handovers ({handovers.length})
        </Text>
        {handovers.map((h) => (
          <View key={h.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
            <Text style={{ color: t.text, fontWeight: '700' }}>
              Status: {h.status} · {formatTimestampInCollegeTz(h.created_at, user?.college?.timezone)}
            </Text>
            {h.note ? <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{h.note}</Text> : null}
            {h.status === 'pending' && h.from_user_id === user?.id ? (
              <DestButton
                theme="clubs"
                title="Cancel Handover"
                variant="secondary"
                loading={busy}
                onPress={() =>
                  void runAction(async () => {
                    await apiRequest(`/manage/clubs/${club.id}/handovers/${h.id}/cancel`, {
                      method: 'POST',
                      token: accessToken || undefined,
                      body: JSON.stringify({ note: 'Cancelled by initiator' }),
                    });
                  }, 'Handover cancelled.')
                }
              />
            ) : null}
            {h.status === 'pending' && h.to_user_id === user?.id ? (
              <View style={styles.rowWrap}>
                <DestButton
                  theme="clubs"
                  title="Accept Handover"
                  loading={busy}
                  onPress={() =>
                    void runAction(async () => {
                      await apiRequest(`/manage/clubs/${club.id}/handovers/${h.id}/respond`, {
                        method: 'POST',
                        token: accessToken || undefined,
                        body: JSON.stringify({ decision: 'accepted', note: 'Accepted by target coordinator' }),
                      });
                    }, 'Handover accepted — you are now a faculty coordinator.')
                  }
                />
                <DestButton
                  theme="clubs"
                  title="Decline"
                  variant="danger"
                  loading={busy}
                  onPress={() =>
                    void runAction(async () => {
                      await apiRequest(`/manage/clubs/${club.id}/handovers/${h.id}/respond`, {
                        method: 'POST',
                        token: accessToken || undefined,
                        body: JSON.stringify({ decision: 'declined', note: 'Declined by target faculty' }),
                      });
                    }, 'Handover declined.')
                  }
                />
              </View>
            ) : null}
          </View>
        ))}

        {isFacultyCoord ? (
          <View style={{ gap: 8, marginTop: 8 }}>
            <TextInput
              value={handoverToUserId}
              onChangeText={setHandoverToUserId}
              placeholder="Target faculty user UUID"
              placeholderTextColor={t.textMuted}
              autoCapitalize="none"
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <TextInput
              value={handoverNote}
              onChangeText={setHandoverNote}
              placeholder="Note (optional)"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <DestButton
              theme="clubs"
              title="Initiate Handover"
              variant="secondary"
              loading={busy}
              onPress={() =>
                void runAction(async () => {
                  await apiRequest(`/manage/clubs/${club.id}/handovers`, {
                    method: 'POST',
                    token: accessToken || undefined,
                    body: JSON.stringify({
                      to_user_id: handoverToUserId.trim(),
                      note: handoverNote.trim() || null,
                    }),
                  });
                  setHandoverToUserId('');
                  setHandoverNote('');
                }, 'Handover request sent.')
              }
            />
          </View>
        ) : null}
      </DestPanel>

      <DestButton theme="clubs" title="Back to Manage Clubs" variant="secondary" onPress={goBack} />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sectionTitle: { fontSize: 16.5, fontWeight: '800' },
  subTitle: { fontSize: 14, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  itemBox: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
});
