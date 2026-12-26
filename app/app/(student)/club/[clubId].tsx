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
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import {
  buildValidatedAnswersPayload,
  formatRoleLabel,
  getAccessibleAccentTextColor,
  getAccessibleOnAccentTextColor,
  isValidHexColor,
  normalizeApplicationForm,
} from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ClubApplication, ClubDetail, ClubRole } from '@/types/clubs';

export default function ClubDetailScreen() {
  const { clubId, visitRecorded } = useLocalSearchParams<{ clubId: string; visitRecorded?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('clubs');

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
      <DestinationScreen theme="clubs" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
          <Text style={{ color: t.textMuted }}>Punching club ticket…</Text>
        </View>
      </DestinationScreen>
    );
  }

  if (error && !club) {
    return (
      <DestinationScreen theme="clubs" kicker="Railway Station" title="Club Ticket">
        <DestPanel theme="clubs">
          <DestBanner theme="clubs" tone="error" text={error} />
          <DestButton theme="clubs" title="Back to Clubs Counter" variant="secondary" onPress={goBack} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  if (!club) return null;

  const accent = isValidHexColor(club.ticket_color) ? club.ticket_color : t.accent;
  const accentText = getAccessibleAccentTextColor(accent, '#2D1633', true);
  const onAccentText = getAccessibleOnAccentTextColor(accent);
  const isStudent = user?.role === 'student';
  const isMember = club.my_roles.length > 0;

  return (
    <DestinationScreen theme="clubs" refreshing={loading} onRefresh={() => void loadClub()}>
      {/* Vintage Railway Ticket Hero */}
      <View
        style={[
          styles.heroTicket,
          { backgroundColor: t.surface, borderColor: t.accent },
        ]}
      >
        <View style={[styles.heroStripe, { backgroundColor: accent }]} />
        <View style={styles.heroBody}>
          <View style={styles.stationTopRow}>
            <Text style={[styles.stationKicker, { color: t.accent }]}>
              RAILWAY STATION · CLUB PASS
            </Text>
            <Text style={[styles.stationNo, { color: t.accentSecondary }]}>
              {club.joining_mode === 'open' ? 'OPEN LINE' : 'APPLY PASS'}
            </Text>
          </View>

          <View style={styles.badgeRow}>
            <View style={[styles.pill, { backgroundColor: `${accent}26`, borderColor: accent }]}>
              <Text style={{ color: accentText, fontSize: 10.5, fontWeight: '800' }}>
                {club.category.toUpperCase()}
              </Text>
            </View>
            <DestBadge
              theme="clubs"
              label={club.joining_mode === 'open' ? 'Open Join' : 'Apply'}
              tone={club.joining_mode === 'open' ? 'success' : 'accent'}
            />
            {!club.is_active ? (
              <DestBadge theme="clubs" label="Inactive" tone="danger" />
            ) : null}
          </View>

          <Text style={[styles.title, { color: t.text, fontFamily: SERIF_FONT }]}>{club.name}</Text>
          {club.short_tagline ? (
            <Text style={{ color: t.textMuted, fontSize: 14, lineHeight: 20 }}>
              {club.short_tagline}
            </Text>
          ) : null}

          <View style={[styles.perfLine, { borderColor: t.border }]} />

          <Text style={{ color: t.accentSecondary, fontSize: 12.5, fontWeight: '700' }}>
            {club.member_count} official {club.member_count === 1 ? 'member' : 'members'} ·{' '}
            {club.follower_count} {club.follower_count === 1 ? 'follower' : 'followers'}
          </Text>

          <View style={styles.actionRow}>
            {club.is_active || club.is_following ? (
              <DestButton
                theme="clubs"
                title={club.is_following ? 'Following ✓ (Unfollow)' : 'Follow Club'}
                variant={club.is_following ? 'secondary' : 'primary'}
                loading={followBusy}
                onPress={() => void toggleFollow()}
              />
            ) : null}
            <DestButton
              theme="clubs"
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

      {error ? <DestBanner theme="clubs" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}
      {!club.is_active ? (
        <DestBanner
          theme="clubs"
          tone="warning"
          text="This club is currently inactive and is not accepting new followers or membership applications."
        />
      ) : null}

      {/* Official Roles */}
      {isMember ? (
        <DestPanel theme="clubs">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Your Official Club Role
          </Text>
          <View style={styles.badgeRow}>
            {club.my_roles.map((r) => (
              <DestBadge key={r} theme="clubs" label={formatRoleLabel(r)} tone="success" />
            ))}
          </View>
          <DestButton
            theme="clubs"
            title="View All My Memberships"
            variant="secondary"
            onPress={() => router.push('/(student)/my-memberships')}
          />
          {club.my_roles.includes('student_coordinator') ? (
            <DestButton
              theme="clubs"
              title="Open Coordinator Desk"
              onPress={() =>
                router.push({
                  pathname: '/(student)/coordinator/[clubId]',
                  params: { clubId: club.id },
                })
              }
            />
          ) : null}
        </DestPanel>
      ) : null}

      {/* About */}
      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Station Dispatch · About
        </Text>
        <Text style={{ color: t.textMuted, fontSize: 14, lineHeight: 21 }}>
          {club.description || 'No description added yet.'}
        </Text>
      </DestPanel>

      {/* Membership Application Section */}
      {isStudent ? (
        <DestPanel theme="clubs">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Official Membership
          </Text>
          {formError ? <DestBanner theme="clubs" tone="error" text={formError} /> : null}

          {isMember ? (
            <DestBanner
              theme="clubs"
              tone="success"
              text="You are already an active official member of this club."
            />
          ) : !club.is_active ? (
            club.my_pending_application_id ? (
              <View style={{ gap: 10 }}>
                <DestBanner
                  theme="clubs"
                  tone="warning"
                  text="This club is inactive. You can still withdraw your pending application."
                />
                <DestButton
                  theme="clubs"
                  title="Withdraw Application"
                  variant="danger"
                  loading={withdrawing}
                  onPress={confirmWithdraw}
                />
              </View>
            ) : (
              <DestBanner
                theme="clubs"
                tone="warning"
                text="Membership is closed while this club is inactive."
              />
            )
          ) : club.joining_mode === 'open' ? (
            <View style={{ gap: 10 }}>
              <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
                This club uses open joining. Join directly below to become an official member
                (following alone does not grant membership).
              </Text>
              <DestButton
                theme="clubs"
                title="Join Club"
                loading={joining}
                onPress={() => void joinOpenClub()}
              />
              {club.my_pending_application_id ? (
                <DestButton
                  theme="clubs"
                  title="Withdraw Earlier Pending Application"
                  variant="secondary"
                  loading={withdrawing}
                  onPress={confirmWithdraw}
                />
              ) : null}
            </View>
          ) : club.my_pending_application_id ? (
            <View style={{ gap: 10 }}>
              <DestBanner
                theme="clubs"
                tone="info"
                text="Your membership application is pending review by this club's coordinators."
              />
              <DestButton
                theme="clubs"
                title="Withdraw Application"
                variant="danger"
                loading={withdrawing}
                onPress={confirmWithdraw}
              />
              <DestButton
                theme="clubs"
                title="View My Applications"
                variant="secondary"
                onPress={() => router.push('/(student)/my-applications')}
              />
            </View>
          ) : parsedForm.error ? (
            <DestBanner theme="clubs" tone="error" text={parsedForm.error} />
          ) : (
            <View style={{ gap: 12 }}>
              <Text style={{ color: t.textMuted, fontSize: 13, lineHeight: 19 }}>
                {parsedForm.fields.length === 0
                  ? 'Official membership requires coordinator approval. Submit your application below (no extra questions required).'
                  : 'Complete the club application form below. Following alone does not grant membership.'}
              </Text>

              {parsedForm.fields.map((field) => {
                const val = drafts[field.key];
                return (
                  <View key={field.key} style={{ gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: t.text }]}>
                      {field.label}
                      {field.required ? <Text style={{ color: t.danger }}> *</Text> : null}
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
                        placeholderTextColor={t.textMuted}
                        keyboardType={field.type === 'number' ? 'decimal-pad' : 'default'}
                        multiline={field.type === 'textarea'}
                        maxLength={field.maxLength ?? 2000}
                        style={[
                          styles.input,
                          field.type === 'textarea' && styles.textarea,
                          {
                            backgroundColor: t.surfaceAlt,
                            borderColor: t.border,
                            color: t.text,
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
                            backgroundColor: t.surfaceAlt,
                            borderColor: val === true ? accent : t.border,
                          },
                        ]}
                      >
                        <Text style={{ color: val === true ? accent : t.textMuted, fontWeight: '900' }}>
                          {val === true ? '☑' : '☐'}
                        </Text>
                        <Text style={{ color: t.text, fontSize: 13.5, flex: 1 }}>
                          {field.placeholder || 'Yes, I confirm'}
                        </Text>
                      </Pressable>
                    ) : field.type === 'select' ? (
                      field.hasOptionsList && field.options.length === 0 ? (
                        <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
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
                                    backgroundColor: selected ? accent : t.surfaceAlt,
                                    borderColor: selected ? accent : t.border,
                                  },
                                ]}
                              >
                                <Text
                                  style={{
                                    color: selected ? onAccentText : t.text,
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
                        <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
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
                                    backgroundColor: selected ? accent : t.surfaceAlt,
                                    borderColor: selected ? accent : t.border,
                                  },
                                ]}
                              >
                                <Text
                                  style={{
                                    color: selected ? onAccentText : t.text,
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

              <DestButton
                theme="clubs"
                title="Submit Application"
                loading={submitting}
                onPress={() => void submitApplication()}
              />
            </View>
          )}
        </DestPanel>
      ) : (
        <DestPanel theme="clubs">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Faculty & Management Access
          </Text>
          <DestBanner
            theme="clubs"
            tone="info"
            text="Faculty and management accounts can browse and follow clubs here. Official faculty roles (Faculty Coordinator / Advisor) are assigned via club appointments and handovers."
          />
        </DestPanel>
      )}

      <DestButton theme="clubs" title="Back to Clubs Counter" variant="secondary" onPress={goBack} />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10 },
  heroTicket: {
    borderRadius: 18,
    borderWidth: 1.5,
    overflow: 'hidden',
  },
  heroStripe: { height: 10, width: '100%' },
  heroBody: { padding: 16, gap: 9 },
  stationTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stationKicker: { fontSize: 10, fontWeight: '900', letterSpacing: 1.2 },
  stationNo: { fontSize: 10, fontWeight: '800', letterSpacing: 0.9 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  perfLine: { borderBottomWidth: 1.2, borderStyle: 'dashed', marginVertical: 2 },
  title: { fontSize: 25, fontWeight: '900', letterSpacing: -0.3 },
  actionRow: { gap: 8, marginTop: 4 },
  sectionTitle: { fontSize: 16.5, fontWeight: '800' },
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
