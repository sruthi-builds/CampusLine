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
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { ApplicationFormEditor } from '@/components/clubs/ApplicationFormEditor';
import { formatStatusLabel, formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { SERIF_FONT } from '@/theme/destinations';
import type { ApplicationStatus, ClubApplication, ClubDetail, PageOut } from '@/types/clubs';
import type { EventItem } from '@/types/events';

interface ScannerRow {
  id: string;
  event_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
}

interface DirUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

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
  const t = useDestination('clubs');

  const [club, setClub] = useState<ClubDetail | null>(null);
  const [applications, setApplications] = useState<ClubApplication[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('pending');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [savingForm, setSavingForm] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [clubEvents, setClubEvents] = useState<EventItem[]>([]);
  const [scannerEventId, setScannerEventId] = useState<string>('');
  const [eventScanners, setEventScanners] = useState<ScannerRow[]>([]);
  const [dirQuery, setDirQuery] = useState('');
  const [dirMatches, setDirMatches] = useState<DirUser[]>([]);
  const [scannerBusy, setScannerBusy] = useState(false);

  const load = useCallback(async () => {
    if (!accessToken || !clubId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<ClubDetail>(`/clubs/${clubId}`, { token: accessToken });
      setClub(detail);
      if (!detail.my_roles.includes('club_head')) {
        setApplications([]);
        return;
      }
      const params = new URLSearchParams({ limit: '100', offset: '0' });
      if (statusFilter !== 'all') params.set('status_filter', statusFilter);
      const [appsResp, evRows] = await Promise.all([
        apiRequest<PageOut<ClubApplication>>(
          `/manage/clubs/${clubId}/applications?${params.toString()}`,
          { token: accessToken }
        ),
        apiRequest<EventItem[]>(`/events?club_id=${clubId}&include_drafts=true`, { token: accessToken }).catch(
          () => [] as EventItem[]
        ),
      ]);
      setApplications(appsResp.items);
      setClubEvents(Array.isArray(evRows) ? evRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load coordinator desk.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, clubId, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['clubs', 'appointments', 'events', 'responsibilities'], load);

  const loadScanners = async (evId: string) => {
    if (!accessToken) return;
    setScannerEventId(evId);
    setError(null);
    try {
      const rows = await apiRequest<ScannerRow[]>(`/events/${evId}/scanners`, { token: accessToken });
      setEventScanners(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load event scanners.');
    }
  };

  const searchMembersForScanner = async () => {
    if (!accessToken || !dirQuery.trim()) return;
    setError(null);
    try {
      const rows = await apiRequest<DirUser[]>(
        `/directory?q=${encodeURIComponent(dirQuery.trim())}`,
        { token: accessToken }
      );
      setDirMatches(Array.isArray(rows) ? rows.filter((u) => u.role !== 'college_admin') : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  };

  const assignScanner = async (targetUser: DirUser) => {
    if (!accessToken || !scannerEventId || scannerBusy) return;
    setScannerBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/events/${scannerEventId}/scanners`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ user_id: targetUser.id }),
      });
      setFeedback(`Assigned QR scanning duty to ${targetUser.name}.`);
      setDirMatches([]);
      setDirQuery('');
      await loadScanners(scannerEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign scanner duty.');
    } finally {
      setScannerBusy(false);
    }
  };

  const revokeScanner = async (sc: ScannerRow) => {
    if (!accessToken || !scannerEventId || scannerBusy) return;
    setScannerBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/events/${scannerEventId}/scanners/${sc.id}`, {
        method: 'DELETE',
        token: accessToken,
      });
      setFeedback(`Revoked QR scanning duty for ${sc.user_name}.`);
      await loadScanners(scannerEventId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke scanner duty.');
    } finally {
      setScannerBusy(false);
    }
  };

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
      <DestinationScreen theme="clubs" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  if (!club || user?.role !== 'student' || !club.my_roles.includes('club_head')) {
    return (
      <DestinationScreen theme="clubs" kicker="Railway Station" title="Coordinator Desk">
        <DestPanel theme="clubs">
          <DestBanner
            theme="clubs"
            tone="error"
            text={error || 'Student coordinator role is required to open this coordinator desk.'}
          />
          <DestButton theme="clubs" title="Back to My Memberships" variant="secondary" onPress={goBack} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="clubs"
      kicker="Station Coordinator Desk"
      title={club.name}
      subtitle="Manage this club's application form and review incoming membership applications. Overall club settings, payments, role appointments, and coordinator handovers remain restricted to faculty coordinators."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="clubs" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="clubs" tone="success" text={feedback} /> : null}

      <ApplicationFormEditor
        initialForm={club.application_form_json || []}
        saving={savingForm}
        onSave={handleSaveForm}
      />

      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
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
                    backgroundColor: active ? t.accent : t.surfaceAlt,
                    borderColor: active ? t.accent : t.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? t.onAccent : t.text,
                    fontSize: 12,
                    fontWeight: active ? '800' : '600',
                  }}
                >
                  {st === 'all' ? 'All' : formatStatusLabel(st)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {applications.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>
            No {statusFilter === 'all' ? '' : `${statusFilter} `}applications found.
          </Text>
        ) : (
          applications.map((app) => {
            const entries = Object.entries(app.answers_json || {});
            return (
              <View
                key={app.id}
                style={[styles.appBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}
              >
                <View style={styles.headerRow}>
                  <Text style={{ color: t.text, fontWeight: '800', fontSize: 14, flex: 1 }}>
                    {app.applicant_name || app.applicant_email || app.user_id}
                  </Text>
                  <DestBadge
                    theme="clubs"
                    label={formatStatusLabel(app.status)}
                    tone={
                      app.status === 'approved'
                        ? 'success'
                        : app.status === 'rejected'
                        ? 'danger'
                        : 'accent'
                    }
                  />
                </View>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>
                  Submitted {formatTimestampInCollegeTz(app.created_at, user?.college?.timezone)}
                </Text>
                {entries.length > 0 ? (
                  <View style={[styles.answersBox, { backgroundColor: t.surface, borderColor: t.border }]}>
                    {entries.map(([k, v]) => (
                      <Text key={k} style={{ color: t.text, fontSize: 12.5 }}>
                        <Text style={{ fontWeight: '700', color: t.accentSecondary }}>{k}: </Text>
                        {Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}
                      </Text>
                    ))}
                  </View>
                ) : null}
                {app.review_note ? (
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    Reviewer note: {app.review_note}
                  </Text>
                ) : null}
                {app.status === 'pending' ? (
                  <View style={{ gap: 8 }}>
                    <TextInput
                      value={reviewNotes[app.id] || ''}
                      onChangeText={(text) => setReviewNotes((prev) => ({ ...prev, [app.id]: text }))}
                      placeholder="Optional note to applicant"
                      placeholderTextColor={t.textMuted}
                      style={[styles.input, { backgroundColor: t.surface, borderColor: t.border, color: t.text }]}
                    />
                    <View style={styles.rowWrap}>
                      <DestButton
                        theme="clubs"
                        title="Approve"
                        loading={decidingId === app.id}
                        onPress={() => void handleDecision(app, 'approved')}
                      />
                      <DestButton
                        theme="clubs"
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
      </DestPanel>

      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Verticals, Forums & Coordination
        </Text>
        <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
          Manage this club&apos;s verticals, appoint Vertical Members, and open the Faculty Coordination Forum.
        </Text>
        <DestButton
          theme="clubs"
          title="Open Verticals & Forums"
          variant="secondary"
          onPress={() => router.push({ pathname: '/(student)/forums/[clubId]', params: { clubId: club.id } })}
        />
      </DestPanel>

      <DestPanel theme="clubs">
        <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
          Club Events & QR Scanner Duty ({clubEvents.length})
        </Text>
        <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
          Create authorised activities and events for {club.name}, view registrations, and assign event-specific QR scanners.
        </Text>
        <DestButton
          theme="clubs"
          title="Create & Manage Club Events"
          onPress={() => router.push({ pathname: '/(student)/club-events/[clubId]' as never, params: { clubId: club.id } })}
        />
        {clubEvents.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No events created for this club yet.</Text>
        ) : (
          clubEvents.map((ev) => (
            <View
              key={ev.id}
              style={[styles.appBox, { backgroundColor: t.surfaceAlt, borderColor: scannerEventId === ev.id ? t.accent : t.border }]}
            >
              <View style={styles.headerRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontWeight: '800', fontSize: 14 }}>{ev.title}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                    {ev.venue} · {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}
                  </Text>
                </View>
                <DestButton
                  theme="clubs"
                  title={scannerEventId === ev.id ? 'Selected' : 'Manage Scanners'}
                  variant={scannerEventId === ev.id ? 'primary' : 'secondary'}
                  onPress={() => void loadScanners(ev.id)}
                />
              </View>
              {scannerEventId === ev.id ? (
                <View style={{ gap: 8, paddingTop: 6 }}>
                  <Text style={{ color: t.accentSecondary, fontWeight: '700', fontSize: 12.5 }}>
                    Active Scanners ({eventScanners.length})
                  </Text>
                  {eventScanners.length === 0 ? (
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>No scanners assigned to this event.</Text>
                  ) : (
                    eventScanners.map((sc) => (
                      <View key={sc.id} style={styles.headerRow}>
                        <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                          {sc.user_name} ({sc.user_email})
                        </Text>
                        <DestButton
                          theme="clubs"
                          title="Revoke"
                          variant="danger"
                          loading={scannerBusy}
                          onPress={() => void revokeScanner(sc)}
                        />
                      </View>
                    ))
                  )}
                  <TextInput
                    value={dirQuery}
                    onChangeText={setDirQuery}
                    placeholder="Search Vertical Member by name or email"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surface, borderColor: t.border, color: t.text }]}
                  />
                  <DestButton
                    theme="clubs"
                    title="Search Users"
                    variant="secondary"
                    onPress={() => void searchMembersForScanner()}
                  />
                  {dirMatches.map((m) => (
                    <View key={m.id} style={styles.headerRow}>
                      <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }}>
                        {m.name} ({m.role}) · {m.email}
                      </Text>
                      <DestButton
                        theme="clubs"
                        title="Assign"
                        loading={scannerBusy}
                        onPress={() => void assignScanner(m)}
                      />
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          ))
        )}
      </DestPanel>

      <DestButton theme="clubs" title="Back" variant="secondary" onPress={goBack} />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sectionTitle: { fontSize: 16.5, fontWeight: '800' },
  filterRow: { gap: 8, paddingVertical: 2 },
  chip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  appBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  answersBox: { borderWidth: 1, borderRadius: 8, padding: 8, gap: 3 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
