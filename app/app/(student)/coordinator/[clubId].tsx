import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { ApplicationFormEditor } from '@/components/clubs/ApplicationFormEditor';
import { formatStatusLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import type { ApplicationStatus, ClubApplication, ClubDetail, PageOut } from '@/types/clubs';

const STATUS_FILTERS: readonly ('all' | ApplicationStatus)[] = [
  'pending',
  'all',
  'approved',
  'rejected',
  'withdrawn',
];

/**
 * Student Coordinator Desk (`feature/student-coordinator-ui`).
 *
 * Strictly exposes ONLY student-coordinator-authorized operations:
 *   - View & review membership applications (`VIEW_PRIVATE`, `REVIEW_APPLICATIONS`)
 *   - Edit club application form (`MANAGE_APPLICATION_FORMS`)
 *
 * Faculty-only controls (club settings, joining_mode, payments, role appointments/removals,
 * and coordinator handovers) are intentionally excluded here and enforced server-side.
 */
export default function StudentCoordinatorDeskScreen() {
  const { clubId } = useLocalSearchParams<{ clubId: string }>();
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [applications, setApplications] = useState<ClubApplication[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('pending');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [savingForm, setSavingForm] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken });
      setClub(detail);
      if (!detail.my_roles.includes('student_coordinator')) {
        setApplications([]);
        return;
      }
      const params = new URLSearchParams({ limit: '100', offset: '0' });
      if (statusFilter !== 'all') params.set('status_filter', statusFilter);
      const appsResp = await apiRequest<PageOut<ClubApplication>>(
        `/manage/clubs/${clubId}/applications?${params.toString()}`,
        { token: accessToken }
      );
      setApplications(appsResp.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load coordinator desk.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveForm = async (formJson: Record<string, unknown>[]) => {
    if (!accessToken || !club || savingForm) return;
    setSavingForm(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await apiRequest<ClubDetail>(`/manage/clubs/${club.id}/application-form`, {
        method: 'PUT',
        token: accessToken,
        body: JSON.stringify({ application_form_json: formJson }),
      });
      setClub(updated);
      setFeedback('Application form saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update application form.');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDecision = async (app: ClubApplication, decision: 'approved' | 'rejected') => {
    if (!accessToken || !club || decidingId) return;
    setDecidingId(app.id);
    setError(null);
    setFeedback(null);
    try {
      const note = (reviewNotes[app.id] || '').trim() || null;
      await apiRequest<ClubApplication>(
        `/manage/clubs/${club.id}/applications/${app.id}/decision`,
        {
          method: 'POST',
          token: accessToken,
          body: JSON.stringify({ decision, review_note: note }),
        }
      );
      setFeedback(`Application ${decision} for ${app.applicant_name || 'student'}.`);
      setReviewNotes((prev) => ({ ...prev, [app.id]: '' }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit application decision.');
    } finally {
      setDecidingId(null);
    }
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(student)/my-memberships');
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

  if (!club || user?.role !== 'student' || !club.my_roles.includes('student_coordinator')) {
    return (
      <Screen>
        <Card>
          <Banner
            tone="error"
            text={error || 'Student coordinator role is required to open this coordinator desk.'}
          />
          <PrimaryButton title="Back to My Memberships" variant="secondary" onPress={goBack} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      <Card>
        <Text style={[styles.title, { color: palette.text }]}>{club.name} — Coordinator Desk</Text>
        <Text style={{ color: palette.textMuted, fontSize: 13, lineHeight: 19 }}>
          You can manage this club&apos;s application form and review incoming membership
          applications. Overall club settings, payments, role appointments, and coordinator
          handovers remain restricted to faculty coordinators.
        </Text>
      </Card>

      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      <ApplicationFormEditor
        initialForm={club.application_form_json || []}
        saving={savingForm}
        onSave={handleSaveForm}
      />

      <Card>
        <Text style={[styles.sectionTitle, { color: palette.text }]}>
          Membership Applications ({applications.length})
        </Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {STATUS_FILTERS.map((st) => {
            const active = statusFilter === st;
            return (
              <Pressable
                key={st}
                onPress={() => setStatusFilter(st)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceAlt,
                    borderColor: active ? palette.primary : palette.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? palette.primaryText : palette.text,
                    fontSize: 12,
                    fontWeight: active ? '700' : '500',
                  }}
                >
                  {st === 'all' ? 'All' : formatStatusLabel(st)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {applications.length === 0 ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>
            No {statusFilter === 'all' ? '' : `${statusFilter} `}applications found.
          </Text>
        ) : (
          applications.map((app) => {
            const entries = Object.entries(app.answers_json || {});
            return (
              <View
                key={app.id}
                style={[styles.appBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
              >
                <Text style={{ color: palette.text, fontWeight: '700', fontSize: 14 }}>
                  {app.applicant_name || app.applicant_email || app.user_id} · {formatStatusLabel(app.status)}
                </Text>
                <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                  Submitted {formatTimestampInCollegeTz(app.created_at, user?.college?.timezone)}
                </Text>
                {entries.length > 0 ? (
                  <View style={[styles.answersBox, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                    {entries.map(([k, v]) => (
                      <Text key={k} style={{ color: palette.text, fontSize: 12.5 }}>
                        <Text style={{ fontWeight: '700' }}>{k}: </Text>
                        {Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}
                      </Text>
                    ))}
                  </View>
                ) : null}
                {app.review_note ? (
                  <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                    Reviewer note: {app.review_note}
                  </Text>
                ) : null}
                {app.status === 'pending' ? (
                  <View style={{ gap: 8 }}>
                    <TextInput
                      value={reviewNotes[app.id] || ''}
                      onChangeText={(text) => setReviewNotes((prev) => ({ ...prev, [app.id]: text }))}
                      placeholder="Optional note to applicant"
                      placeholderTextColor={palette.textMuted}
                      style={[styles.input, { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text }]}
                    />
                    <View style={styles.rowWrap}>
                      <PrimaryButton
                        title="Approve"
                        loading={decidingId === app.id}
                        onPress={() => void handleDecision(app, 'approved')}
                      />
                      <PrimaryButton
                        title="Reject"
                        variant="danger"
                        loading={decidingId === app.id}
                        onPress={() => void handleDecision(app, 'rejected')}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </Card>

      <PrimaryButton title="Back" variant="secondary" onPress={goBack} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 20, fontWeight: '800' },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  filterRow: { gap: 8, paddingVertical: 2 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  appBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  answersBox: { borderWidth: 1, borderRadius: 8, padding: 8, gap: 3 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
