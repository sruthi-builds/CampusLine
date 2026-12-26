import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { ApplicationFormEditor } from '@/components/clubs/ApplicationFormEditor';
import {
  formatRoleLabel,
  formatStatusLabel,
  formatTimestampInCollegeTz,
} from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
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
  const { palette } = useTheme();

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

  // Handover draft
  const [handoverToUserId, setHandoverToUserId] = useState('');
  const [handoverNote, setHandoverNote] = useState('');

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
      <Screen scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      </Screen>
    );
  }

  if (!club) {
    return (
      <Screen>
        <Card>
          <Banner tone="error" text={error || 'Club not found.'} />
          <PrimaryButton title="Back" variant="secondary" onPress={goBack} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}
      {!isFacultyCoord ? (
        <Banner tone="info" text="Advisor mode: you have read-only access to members, applications, and handovers." />
      ) : null}

      <Card>
        <Text style={[styles.title, { color: palette.text }]}>{club.name}</Text>
        <Text style={{ color: palette.textMuted, fontSize: 13 }}>
          {club.category} · {club.is_active ? 'Active' : 'Inactive'} · {club.joining_mode === 'open' ? 'Open Joining' : 'Application Required'} · Payments {club.payments_disabled ? 'Disabled' : 'Enabled'}
        </Text>

        {isFacultyCoord ? (
          <View style={{ gap: 10, marginTop: 8 }}>
            <TextInput
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder="Club name"
              placeholderTextColor={palette.textMuted}
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={taglineDraft}
              onChangeText={setTaglineDraft}
              placeholder="Short tagline"
              placeholderTextColor={palette.textMuted}
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <View style={styles.rowWrap}>
              {(['application', 'open'] as const).map((m) => (
                <Pressable
                  key={m}
                  onPress={() => setModeDraft(m)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: modeDraft === m ? palette.primary : palette.surfaceAlt,
                      borderColor: modeDraft === m ? palette.primary : palette.border,
                    },
                  ]}
                >
                  <Text style={{ color: modeDraft === m ? palette.primaryText : palette.text, fontWeight: '700', fontSize: 12 }}>
                    {m === 'open' ? 'Open Joining' : 'Application'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <PrimaryButton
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
              <PrimaryButton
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
              <PrimaryButton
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
      </Card>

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
      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>Applications ({applications.length})</Text>
        {applications.length === 0 ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>No applications yet.</Text>
        ) : (
          applications.map((a) => (
            <View key={a.id} style={[styles.itemBox, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>
                {a.applicant_name || a.applicant_email || a.user_id} · {formatStatusLabel(a.status)}
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                {formatTimestampInCollegeTz(a.created_at, user?.college?.timezone)}
              </Text>
              {isFacultyCoord && a.status === 'pending' ? (
                <View style={styles.rowWrap}>
                  <PrimaryButton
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
                  <PrimaryButton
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
      </Card>

      {/* Members & Roles */}
      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>Members & Roles ({members.length})</Text>
        {members.map((m) => (
          <View key={m.id} style={[styles.itemBox, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
            <Text style={{ color: palette.text, fontWeight: '700' }}>
              {m.user_name || m.user_email || m.user_id} — {formatRoleLabel(m.role)}
            </Text>
            {m.custom_title ? (
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>Title (display only): {m.custom_title}</Text>
            ) : null}
            {isFacultyCoord ? (
              <PrimaryButton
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
            <Text style={[styles.subTitle, { color: palette.text }]}>Appoint Role</Text>
            <TextInput
              value={appointUserId}
              onChangeText={setAppointUserId}
              placeholder="Target user UUID"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <View style={styles.rowWrap}>
              {(['student_coordinator', 'advisor', 'faculty_coordinator'] as const).map((r) => (
                <Pressable
                  key={r}
                  onPress={() => setAppointRole(r)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: appointRole === r ? palette.primary : palette.surfaceAlt,
                      borderColor: appointRole === r ? palette.primary : palette.border,
                    },
                  ]}
                >
                  <Text style={{ color: appointRole === r ? palette.primaryText : palette.text, fontSize: 11.5, fontWeight: '700' }}>
                    {formatRoleLabel(r)}
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={appointTitle}
              onChangeText={setAppointTitle}
              placeholder="Custom title (display only, optional)"
              placeholderTextColor={palette.textMuted}
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <PrimaryButton
              title="Appoint Role"
              loading={busy}
              onPress={() =>
                void runAction(async () => {
                  await apiRequest(`/manage/clubs/${club.id}/roles`, {
                    method: 'POST',
                    token: accessToken || undefined,
                    body: JSON.stringify({
                      user_id: appointUserId.trim(),
                      role: appointRole,
                      custom_title: appointTitle.trim() || null,
                      permissions_json: {},
                    }),
                  });
                  setAppointUserId('');
                  setAppointTitle('');
                }, 'Role appointed.')
              }
            />
          </View>
        ) : null}
      </Card>

      {/* Handovers */}
      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>Coordinator Handovers ({handovers.length})</Text>
        {handovers.map((h) => (
          <View key={h.id} style={[styles.itemBox, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
            <Text style={{ color: palette.text, fontWeight: '700' }}>
              Status: {h.status} · {formatTimestampInCollegeTz(h.created_at, user?.college?.timezone)}
            </Text>
            {h.note ? <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>{h.note}</Text> : null}
            {h.status === 'pending' && h.from_user_id === user?.id ? (
              <PrimaryButton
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
                <PrimaryButton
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
                <PrimaryButton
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
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={handoverNote}
              onChangeText={setHandoverNote}
              placeholder="Note (optional)"
              placeholderTextColor={palette.textMuted}
              style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
            />
            <PrimaryButton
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
      </Card>

      <PrimaryButton title="Back to Manage Clubs" variant="secondary" onPress={goBack} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 20, fontWeight: '800' },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  subTitle: { fontSize: 14, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  itemBox: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
});
