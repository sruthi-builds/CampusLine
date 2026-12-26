import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import {
  buildValidatedAnswersPayload,
  formatRoleLabel,
  getAccessibleAccentTextColor,
  getAccessibleOnAccentTextColor,
  isValidHexColor,
  normalizeApplicationForm,
} from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ClubApplication, ClubDetail, ClubRole } from '@/types/clubs';

export default function ClubDetailScreen() {
  const { clubId, visitRecorded } = useLocalSearchParams<{ clubId: string; visitRecorded?: string }>();
  const { user, accessToken } = useAuth();
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string | boolean | string[]>>({});

  const loadClub = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken });
      setClub(detail);
      // Record the visit on direct deep-links without duplicating the counter-tap upsert.
      // Only active clubs or clubs where the caller is an active member accept visit tracking.
      if (visitRecorded !== '1' && (detail.is_active || detail.my_roles.length > 0)) {
        apiRequest(`/clubs/${clubId}/visit`, { method: 'POST', token: accessToken }).catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load club details.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId, visitRecorded]);

  useEffect(() => {
    void loadClub();
  }, [loadClub]);

  const parsedForm = useMemo(
    () => normalizeApplicationForm(club?.application_form_json || []),
    [club?.application_form_json]
  );

  const toggleFollow = async () => {
    if (!accessToken || !club || followBusy) return;
    setFollowBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const method = club.is_following ? 'DELETE' : 'POST';
      const resp = await apiRequest<{ club_id: string; is_following: boolean }>(
        `/clubs/${club.id}/follow`,
        { method, token: accessToken }
      );
      setClub((prev) => {
        if (!prev) return prev;
        const delta = resp.is_following === prev.is_following ? 0 : resp.is_following ? 1 : -1;
        return {
          ...prev,
          is_following: resp.is_following,
          follower_count: Math.max(0, prev.follower_count + delta),
        };
      });
      setFeedback(
        resp.is_following
          ? 'You are now following this club. Note: following does not grant official membership.'
          : 'Unfollowed this club.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update follow status.');
    } finally {
      setFollowBusy(false);
    }
  };

  const joinOpenClub = async () => {
    if (!accessToken || !club || joining) return;
    setJoining(true);
    setFormError(null);
    setFeedback(null);
    try {
      await apiRequest<ClubRole>(`/clubs/${club.id}/join`, {
        method: 'POST',
        token: accessToken,
      });
      setClub((prev) =>
        prev
          ? {
              ...prev,
              my_roles: prev.my_roles.includes('member') ? prev.my_roles : [...prev.my_roles, 'member'],
              member_count: prev.my_roles.length === 0 ? prev.member_count + 1 : prev.member_count,
              my_pending_application_id: null,
            }
          : prev
      );
      setFeedback('You have joined this club as an official member!');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to join this club right now.');
    } finally {
      setJoining(false);
    }
  };

  const submitApplication = async () => {
    if (!accessToken || !club || submitting) return;
    setFormError(null);
    setFeedback(null);

    if (parsedForm.error) {
      setFormError(parsedForm.error);
      return;
    }

    const { payload, error: validationErr } = buildValidatedAnswersPayload(parsedForm.fields, drafts);
    if (validationErr || !payload) {
      setFormError(validationErr || 'Please check your application answers.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<ClubApplication>(`/clubs/${club.id}/applications`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ answers_json: payload }),
      });
      setClub((prev) => (prev ? { ...prev, my_pending_application_id: created.id } : prev));
      setDrafts({});
      setFeedback('Application submitted! Your request is now pending review.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Application submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const performWithdraw = async () => {
    if (!accessToken || !club?.my_pending_application_id || withdrawing) return;
    setWithdrawing(true);
    setFormError(null);
    setFeedback(null);
    try {
      await apiRequest<ClubApplication>(
        `/clubs/${club.id}/applications/${club.my_pending_application_id}`,
        { method: 'DELETE', token: accessToken }
      );
      setClub((prev) => (prev ? { ...prev, my_pending_application_id: null } : prev));
      setFeedback('Your pending application has been withdrawn.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not withdraw application.');
    } finally {
      setWithdrawing(false);
    }
  };

  const confirmWithdraw = () => {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm('Withdraw your pending club application?')) {
        void performWithdraw();
      }
      return;
    }
    Alert.alert(
      'Withdraw application?',
      'Your pending membership request will be marked withdrawn. You can apply again later.',
      [
        { text: 'Keep Pending', style: 'cancel' },
        { text: 'Withdraw', style: 'destructive', onPress: () => void performWithdraw() },
      ]
    );
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(student)/clubs');
    }
  };

  if (loading) {
    return (
      <Screen scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={{ color: palette.textMuted }}>Loading club ticket…</Text>
        </View>
      </Screen>
    );
  }

  if (error && !club) {
    return (
      <Screen>
        <Card>
          <Banner tone="error" text={error} />
          <PrimaryButton title="Back to Clubs Counter" variant="secondary" onPress={goBack} />
        </Card>
      </Screen>
    );
  }

  if (!club) return null;

  const accent = isValidHexColor(club.ticket_color) ? club.ticket_color : palette.primary;
  const accentText = getAccessibleAccentTextColor(accent, palette.surface, isDark);
  const onAccentText = getAccessibleOnAccentTextColor(accent);
  const isStudent = user?.role === 'student';
  const isMember = club.my_roles.length > 0;

  return (
    <Screen>
      {/* Ticket Header Banner */}
      <View
        style={[
          styles.heroTicket,
          { backgroundColor: palette.surface, borderColor: accent },
        ]}
      >
        <View style={[styles.heroStripe, { backgroundColor: accent }]} />
        <View style={styles.heroBody}>
          <View style={styles.badgeRow}>
            <View style={[styles.pill, { backgroundColor: `${accent}20`, borderColor: `${accent}55` }]}>
              <Text style={{ color: accentText, fontSize: 10.5, fontWeight: '800' }}>
                {club.category.toUpperCase()}
              </Text>
            </View>
            <View
              style={[
                styles.pill,
                {
                  backgroundColor:
                    club.joining_mode === 'open' ? `${palette.success}1F` : `${palette.primary}1A`,
                  borderColor: club.joining_mode === 'open' ? palette.success : palette.primary,
                },
              ]}
            >
              <Text
                style={{
                  color: club.joining_mode === 'open' ? palette.success : palette.primary,
                  fontSize: 10.5,
                  fontWeight: '800',
                }}
              >
                {club.joining_mode === 'open' ? 'OPEN JOIN' : 'APPLY'}
              </Text>
            </View>
            {!club.is_active ? (
              <View style={[styles.pill, { backgroundColor: `${palette.danger}1F`, borderColor: palette.danger }]}>
                <Text style={{ color: palette.danger, fontSize: 10.5, fontWeight: '800' }}>INACTIVE</Text>
              </View>
            ) : null}
          </View>

          <Text style={[styles.title, { color: palette.text }]}>{club.name}</Text>
          {club.short_tagline ? (
            <Text style={{ color: palette.textMuted, fontSize: 14, lineHeight: 20 }}>
              {club.short_tagline}
            </Text>
          ) : null}
          <Text style={{ color: palette.textMuted, fontSize: 12.5, fontWeight: '600' }}>
            {club.member_count} official {club.member_count === 1 ? 'member' : 'members'} ·{' '}
            {club.follower_count} {club.follower_count === 1 ? 'follower' : 'followers'}
          </Text>

          <View style={styles.actionRow}>
            {club.is_active || club.is_following ? (
              <PrimaryButton
                title={club.is_following ? 'Following ✓ (Unfollow)' : 'Follow Club'}
                variant={club.is_following ? 'secondary' : 'primary'}
                loading={followBusy}
                onPress={() => void toggleFollow()}
              />
            ) : null}
            <PrimaryButton
              title="Open Club Platform (Train & Forums)"
              variant="secondary"
              onPress={() =>
                router.push({
                  pathname: '/(student)/club-platform/[clubId]',
                  params: { clubId: club.id },
                })
              }
            />
          </View>
        </View>
      </View>

      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}
      {!club.is_active ? (
        <Banner
          tone="warning"
          text="This club is currently inactive and is not accepting new followers or membership applications."
        />
      ) : null}

      {/* Official Roles (kept clearly separate from Follow status) */}
      {isMember ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>Your Official Club Role</Text>
          <View style={styles.badgeRow}>
            {club.my_roles.map((r) => (
              <View
                key={r}
                style={[styles.pill, { backgroundColor: `${palette.success}20`, borderColor: palette.success }]}
              >
                <Text style={{ color: palette.success, fontSize: 12, fontWeight: '700' }}>
                  {formatRoleLabel(r)}
                </Text>
              </View>
            ))}
          </View>
          <PrimaryButton
            title="View All My Memberships"
            variant="secondary"
            onPress={() => router.push('/(student)/my-memberships')}
          />
          {club.my_roles.includes('student_coordinator') ? (
            <PrimaryButton
              title="Open Coordinator Desk"
              onPress={() =>
                router.push({
                  pathname: '/(student)/coordinator/[clubId]',
                  params: { clubId: club.id },
                })
              }
            />
          ) : null}
        </Card>
      ) : null}

      {/* About */}
      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>About</Text>
        <Text style={{ color: palette.textMuted, fontSize: 14, lineHeight: 21 }}>
          {club.description || 'No description added yet.'}
        </Text>
      </Card>

      {/* Membership Application Section */}
      {isStudent ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>Official Membership</Text>
          {formError ? <Banner tone="error" text={formError} /> : null}

          {isMember ? (
            <Banner
              tone="success"
              text="You are already an active official member of this club."
            />
          ) : !club.is_active ? (
            club.my_pending_application_id ? (
              <View style={{ gap: 10 }}>
                <Banner
                  tone="warning"
                  text="This club is inactive. You can still withdraw your pending application."
                />
                <PrimaryButton
                  title="Withdraw Application"
                  variant="danger"
                  loading={withdrawing}
                  onPress={confirmWithdraw}
                />
              </View>
            ) : (
              <Banner
                tone="warning"
                text="Membership is closed while this club is inactive."
              />
            )
          ) : club.joining_mode === 'open' ? (
            <View style={{ gap: 10 }}>
              <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                This club uses open joining. Join directly below to become an official member
                (following alone does not grant membership).
              </Text>
              <PrimaryButton
                title="Join Club"
                loading={joining}
                onPress={() => void joinOpenClub()}
              />
              {club.my_pending_application_id ? (
                <PrimaryButton
                  title="Withdraw Earlier Pending Application"
                  variant="secondary"
                  loading={withdrawing}
                  onPress={confirmWithdraw}
                />
              ) : null}
            </View>
          ) : club.my_pending_application_id ? (
            <View style={{ gap: 10 }}>
              <Banner
                tone="info"
                text="Your membership application is pending review by this club's coordinators."
              />
              <PrimaryButton
                title="Withdraw Application"
                variant="danger"
                loading={withdrawing}
                onPress={confirmWithdraw}
              />
              <PrimaryButton
                title="View My Applications"
                variant="secondary"
                onPress={() => router.push('/(student)/my-applications')}
              />
            </View>
          ) : parsedForm.error ? (
            <Banner tone="error" text={parsedForm.error} />
          ) : (
            <View style={{ gap: 12 }}>
              <Text style={{ color: palette.textMuted, fontSize: 13, lineHeight: 19 }}>
                {parsedForm.fields.length === 0
                  ? 'Official membership requires coordinator approval. Submit your application below (no extra questions required).'
                  : 'Complete the club application form below. Following alone does not grant membership.'}
              </Text>

              {parsedForm.fields.map((field) => {
                const val = drafts[field.key];
                return (
                  <View key={field.key} style={{ gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: palette.text }]}>
                      {field.label}
                      {field.required ? <Text style={{ color: palette.danger }}> *</Text> : null}
                    </Text>

                    {field.type === 'text' || field.type === 'textarea' || field.type === 'number' ? (
                      <TextInput
                        value={typeof val === 'string' ? val : ''}
                        onChangeText={(text) =>
                          setDrafts((prev) => ({ ...prev, [field.key]: text }))
                        }
                        placeholder={
                          field.placeholder ||
                          (field.type === 'number' ? 'Enter a number' : 'Type your answer')
                        }
                        placeholderTextColor={palette.textMuted}
                        keyboardType={field.type === 'number' ? 'decimal-pad' : 'default'}
                        multiline={field.type === 'textarea'}
                        maxLength={field.maxLength ?? 2000}
                        style={[
                          styles.input,
                          field.type === 'textarea' && styles.textarea,
                          {
                            backgroundColor: palette.surfaceAlt,
                            borderColor: palette.border,
                            color: palette.text,
                          },
                        ]}
                      />
                    ) : field.type === 'boolean' ? (
                      <Pressable
                        onPress={() =>
                          setDrafts((prev) => ({ ...prev, [field.key]: !(prev[field.key] === true) }))
                        }
                        style={[
                          styles.checkRow,
                          {
                            backgroundColor: palette.surfaceAlt,
                            borderColor: val === true ? accent : palette.border,
                          },
                        ]}
                      >
                        <Text style={{ color: val === true ? accent : palette.textMuted, fontWeight: '900' }}>
                          {val === true ? '☑' : '☐'}
                        </Text>
                        <Text style={{ color: palette.text, fontSize: 13.5, flex: 1 }}>
                          {field.placeholder || 'Yes, I confirm'}
                        </Text>
                      </Pressable>
                    ) : field.type === 'select' ? (
                      field.hasOptionsList && field.options.length === 0 ? (
                        <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                          No options are currently configured for this question.
                        </Text>
                      ) : (
                      <View style={styles.optionRow}>
                        {field.options.map((opt) => {
                          const selected = val === opt.value;
                          return (
                            <Pressable
                              key={opt.value}
                              onPress={() =>
                                setDrafts((prev) => ({ ...prev, [field.key]: opt.value }))
                              }
                              style={[
                                styles.optionChip,
                                {
                                  backgroundColor: selected ? accent : palette.surfaceAlt,
                                  borderColor: selected ? accent : palette.border,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  color: selected ? onAccentText : palette.text,
                                  fontSize: 12.5,
                                  fontWeight: selected ? '700' : '500',
                                }}
                              >
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      )
                    ) : field.type === 'multi_select' ? (
                      field.hasOptionsList && field.options.length === 0 ? (
                        <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                          No options are currently configured for this question.
                        </Text>
                      ) : (
                      <View style={styles.optionRow}>
                        {field.options.map((opt) => {
                          const current = Array.isArray(val) ? val : [];
                          const selected = current.includes(opt.value);
                          return (
                            <Pressable
                              key={opt.value}
                              onPress={() => {
                                const next = selected
                                  ? current.filter((x) => x !== opt.value)
                                  : [...current, opt.value];
                                setDrafts((prev) => ({ ...prev, [field.key]: next }));
                              }}
                              style={[
                                styles.optionChip,
                                {
                                  backgroundColor: selected ? accent : palette.surfaceAlt,
                                  borderColor: selected ? accent : palette.border,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  color: selected ? onAccentText : palette.text,
                                  fontSize: 12.5,
                                  fontWeight: selected ? '700' : '500',
                                }}
                              >
                                {selected ? '✓ ' : ''}
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      )
                    ) : null}
                  </View>
                );
              })}

              <PrimaryButton
                title="Submit Application"
                loading={submitting}
                onPress={() => void submitApplication()}
              />
            </View>
          )}
        </Card>
      ) : (
        <Card>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>Faculty & Management Access</Text>
          <Banner
            tone="info"
            text="Faculty and management accounts can browse and follow clubs here. Official faculty roles (Faculty Coordinator / Advisor) are assigned via club appointments and handovers."
          />
        </Card>
      )}

      <PrimaryButton title="Back to Clubs Counter" variant="secondary" onPress={goBack} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10 },
  heroTicket: {
    borderRadius: 16,
    borderWidth: 1.5,
    overflow: 'hidden',
  },
  heroStripe: { height: 10, width: '100%' },
  heroBody: { padding: 16, gap: 8 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.4 },
  actionRow: { marginTop: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  fieldLabel: { fontSize: 13, fontWeight: '700' },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14.5,
  },
  textarea: { minHeight: 88, textAlignVertical: 'top' },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  optionChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
});
