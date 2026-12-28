import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { router, useLocalSearchParams } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import type { ClubJoiningMode, ClubSummary, PageOut } from '@/types/clubs';

type AdminTab = 'Policy & Domains' | 'Clubs' | 'Team & Faculty' | 'Bulk Import' | 'Students' | 'ID Queue';
type AllowedRole = 'both' | 'student' | 'faculty' | 'college_admin';

interface PolicyData {
  student_reg_regex: string | null;
  faculty_emp_regex: string | null;
  student_id_prefix: string | null;
  faculty_id_prefix: string | null;
  eligible_grad_year_min: number | null;
  eligible_grad_year_max: number | null;
  require_id_verification_self_reg: boolean;
  require_id_verification_bulk: boolean;
  auto_approve_enabled: boolean;
}

interface CollegeDomain {
  id: string;
  domain: string;
  is_active: boolean;
  allowed_role: AllowedRole;
}

interface QueueRow {
  id: string;
  status: string;
  user_name: string;
  user_email: string;
  user_role: string;
  auto_decision: string;
  review_reason: string | null;
}

interface ImportRowItem {
  id: string;
  row_number: number;
  email: string;
  reg_number: string;
  name: string;
  batch: string;
  grad_year: number | null;
  stream: string;
  is_valid: boolean;
  status: string;
  errors: string[];
  provisioned_user_id: string | null;
  activation_sent_at: string | null;
}

interface ImportBatchSummary {
  id: string;
  filename: string;
  file_format: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  provisioned_rows: number;
  created_at: string;
  committed_at: string | null;
  rows?: ImportRowItem[];
}

interface StudentRow {
  id: string;
  name: string;
  email: string;
  status: string;
  reg_number: string | null;
  batch: string | null;
  grad_year: number | null;
  stream: string | null;
  disabled_reason: string | null;
}

interface CollegeAdminApptRow {
  id: string;
  user_id: string;
  name: string;
  email: string;
  user_status: string;
  position: 'primary_college_admin' | 'additional_college_admin';
  status: 'pending' | 'active' | 'declined' | 'revoked';
  reason: string | null;
  created_at: string;
  responded_at: string | null;
}

interface PendingAdminInviteRow {
  id: string;
  college_id: string;
  college_name: string;
  position: string;
  reason: string | null;
  invited_by_name: string | null;
  created_at: string;
}

interface FacultyRow {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  disabled_reason: string | null;
}

const ADMIN_TABS: readonly AdminTab[] = ['Policy & Domains', 'Clubs', 'Team & Faculty', 'Bulk Import', 'Students', 'ID Queue'];

export default function CollegeAdminScreen() {
  const { user, accessToken, refreshUser } = useAuth();
  const params = useLocalSearchParams<{ tab?: string }>();
  const t = useDestination('observatory');
  const isCollegeAdmin = user?.role === 'college_admin';

  const initialTab: AdminTab =
    typeof params.tab === 'string' && (ADMIN_TABS as readonly string[]).includes(params.tab)
      ? (params.tab as AdminTab)
      : 'Policy & Domains';
  const [tab, setTab] = useState<AdminTab>(initialTab);

  useEffect(() => {
    if (typeof params.tab === 'string' && (ADMIN_TABS as readonly string[]).includes(params.tab)) {
      setTab(params.tab as AdminTab);
    }
  }, [params.tab]);
  const [reason, setReason] = useState('');
  const [policy, setPolicy] = useState<PolicyData>({
    student_reg_regex: '',
    faculty_emp_regex: '',
    student_id_prefix: '',
    faculty_id_prefix: '',
    eligible_grad_year_min: null,
    eligible_grad_year_max: null,
    require_id_verification_self_reg: true,
    require_id_verification_bulk: true,
    auto_approve_enabled: false,
  });
  const [gradMin, setGradMin] = useState('');
  const [gradMax, setGradMax] = useState('');
  const [domains, setDomains] = useState<CollegeDomain[]>([]);
  const [newDomain, setNewDomain] = useState('');
  const [newDomainRole, setNewDomainRole] = useState<AllowedRole>('both');
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [decReason, setDecReason] = useState('');

  const [batches, setBatches] = useState<ImportBatchSummary[]>([]);
  const [activeBatch, setActiveBatch] = useState<ImportBatchSummary | null>(null);
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [students, setStudents] = useState<StudentRow[]>([]);
  const [studentQuery, setStudentQuery] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState('all');
  const [suspendReason, setSuspendReason] = useState('');
  const [gradYearEdits, setGradYearEdits] = useState<Record<string, string>>({});
  const [gradReasonEdits, setGradReasonEdits] = useState<Record<string, string>>({});
  const [savingGradId, setSavingGradId] = useState<string | null>(null);

  // Clubs creation & listing
  const [clubs, setClubs] = useState<ClubSummary[]>([]);
  const [clubName, setClubName] = useState('');
  const [clubSlug, setClubSlug] = useState('');
  const [clubCategory, setClubCategory] = useState('');
  const [clubTagline, setClubTagline] = useState('');
  const [clubDesc, setClubDesc] = useState('');
  const [clubMode, setClubMode] = useState<ClubJoiningMode>('application');
  const [selectedCoordIds, setSelectedCoordIds] = useState<string[]>([]);
  const [selectedAdvisorIds, setSelectedAdvisorIds] = useState<string[]>([]);
  const [creatingClub, setCreatingClub] = useState(false);

  // Additional College Admins & Faculty management
  const [adminAppts, setAdminAppts] = useState<CollegeAdminApptRow[]>([]);
  const [pendingMyInvites, setPendingMyInvites] = useState<PendingAdminInviteRow[]>([]);
  const [facultyRows, setFacultyRows] = useState<FacultyRow[]>([]);
  const [inviteFacId, setInviteFacId] = useState('');
  const [inviteReason, setInviteReason] = useState('');
  const [deactivateReason, setDeactivateReason] = useState('');
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isCallerPrimary = adminAppts.some(
    (a) => a.user_id === user?.id && a.position === 'primary_college_admin' && a.status === 'active'
  );

  const loadPendingInvites = useCallback(async () => {
    if (!accessToken || (user?.role !== 'faculty' && user?.role !== 'college_admin')) return;
    try {
      const rows = await apiRequest<PendingAdminInviteRow[]>('/college-admin/admins/my-pending', {
        token: accessToken,
      });
      setPendingMyInvites(Array.isArray(rows) ? rows : []);
    } catch {
      setPendingMyInvites([]);
    }
  }, [accessToken, user?.role]);

  const load = useCallback(async () => {
    if (!accessToken) return;
    await loadPendingInvites();
    if (!isCollegeAdmin) return;
    setLoading(true);
    setError(null);
    try {
      if (tab === 'Policy & Domains') {
        const [pol, doms] = await Promise.all([
          apiRequest<PolicyData>('/college-admin/policy', { token: accessToken }),
          apiRequest<CollegeDomain[]>('/college-admin/domains', { token: accessToken }),
        ]);
        setPolicy(pol);
        setGradMin(pol.eligible_grad_year_min ? String(pol.eligible_grad_year_min) : '');
        setGradMax(pol.eligible_grad_year_max ? String(pol.eligible_grad_year_max) : '');
        setDomains(doms);
      } else if (tab === 'Clubs') {
        const [res, facs] = await Promise.all([
          apiRequest<PageOut<ClubSummary>>('/clubs?limit=100&offset=0', {
            token: accessToken,
          }),
          apiRequest<FacultyRow[]>('/college-admin/faculty', { token: accessToken }).catch(() => [] as FacultyRow[]),
        ]);
        setClubs(Array.isArray(res?.items) ? res.items : []);
        setFacultyRows(Array.isArray(facs) ? facs : []);
      } else if (tab === 'Team & Faculty') {
        const [appts, facs] = await Promise.all([
          apiRequest<CollegeAdminApptRow[]>('/college-admin/admins', { token: accessToken }),
          apiRequest<FacultyRow[]>('/college-admin/faculty', { token: accessToken }),
        ]);
        setAdminAppts(Array.isArray(appts) ? appts : []);
        setFacultyRows(Array.isArray(facs) ? facs : []);
      } else if (tab === 'ID Queue') {
        const q = await apiRequest<QueueRow[]>('/college-admin/review-queue?status_filter=pending', {
          token: accessToken,
        });
        setQueue(q);
      } else if (tab === 'Bulk Import') {
        const hist = await apiRequest<ImportBatchSummary[]>('/college-admin/imports?limit=25', {
          token: accessToken,
        });
        setBatches(hist);
      } else if (tab === 'Students') {
        const list = await apiRequest<StudentRow[]>(
          `/college-admin/students?q=${encodeURIComponent(studentQuery)}&status_filter=${studentStatusFilter}`,
          { token: accessToken }
        );
        setStudents(list);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load college admin settings.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, isCollegeAdmin, loadPendingInvites, studentQuery, studentStatusFilter, tab]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['clubs', 'appointments', 'responsibilities'], load);

  const pickAndPreviewFile = async () => {
    if (!accessToken || uploading) return;
    setError(null);
    setFeedback(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: [
          'text/csv',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
        ],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.length) return;
      const asset = picked.assets[0];
      setUploading(true);

      const form = new FormData();
      if (Platform.OS === 'web' && asset.file) {
        form.append('file', asset.file, asset.name);
      } else {
        form.append('file', {
          uri: asset.uri,
          name: asset.name || 'students.csv',
          type: asset.mimeType || 'text/csv',
        } as unknown as Blob);
      }

      const resp = await fetch(`${API_BASE_URL}/college-admin/imports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.detail || `Upload failed (${resp.status})`);
      }
      setActiveBatch(data as ImportBatchSummary);
      setFeedback(`Validated ${data.total_rows} row(s): ${data.valid_rows} valid, ${data.invalid_rows} invalid.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not validate uploaded file.');
    } finally {
      setUploading(false);
    }
  };

  const openBatch = async (batchId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const detail = await apiRequest<ImportBatchSummary>(`/college-admin/imports/${batchId}`, {
        token: accessToken,
      });
      setActiveBatch(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load import batch.');
    }
  };

  const commitBatch = async (batchId: string) => {
    if (!accessToken || committing) return;
    setCommitting(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<ImportBatchSummary & { skipped_duplicates: number; email_failed: number }>(
        `/college-admin/imports/${batchId}/commit`,
        { method: 'POST', token: accessToken }
      );
      setFeedback(
        `Provisioned ${res.provisioned_rows} student(s) (skipped ${res.skipped_duplicates} duplicate(s), ${res.email_failed} email failure(s)).`
      );
      await openBatch(batchId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not commit import.');
    } finally {
      setCommitting(false);
    }
  };

  const downloadErrors = async (batchId: string, format: 'csv' | 'xlsx') => {
    if (!accessToken) return;
    setError(null);
    try {
      const url = `${API_BASE_URL}/college-admin/imports/${batchId}/errors?format=${format}`;
      if (Platform.OS === 'web') {
        const resp = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!resp.ok) throw new Error('Could not download error report.');
        const blob = await resp.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `import-${batchId}-errors.${format}`;
        a.click();
        URL.revokeObjectURL(a.href);
        setFeedback(`Downloaded error report (.${format}).`);
      } else {
        const dest = `${FileSystem.cacheDirectory}import-${batchId}-errors.${format}`;
        const dl = await FileSystem.downloadAsync(url, dest, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (dl.status !== 200) throw new Error(`Download failed (${dl.status}).`);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(dl.uri);
        } else {
          setFeedback(`Saved error report to ${dl.uri}`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download error report.');
    }
  };

  const resendRow = async (batchId: string, rowId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiRequest(`/college-admin/imports/${batchId}/rows/${rowId}/resend`, {
        method: 'POST',
        token: accessToken,
      });
      setFeedback('Fresh activation email sent.');
      await openBatch(batchId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend activation email.');
    }
  };

  if (user?.role !== 'faculty' && user?.role !== 'college_admin') {
    return (
      <DestinationScreen theme="observatory" kicker="College Administration" title="College Verification">
        <DestPanel theme="observatory">
          <DestBanner theme="observatory" tone="error" text="Faculty or management account required." />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="observatory"
      kicker="College Verification Admin"
      title={user.college?.name || 'College Admin'}
      subtitle="Manage email domains, verification rules, CSV/Excel student onboarding, and accounts."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="observatory" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="observatory" tone="success" text={feedback} /> : null}

      {pendingMyInvites.length > 0 ? (
        <DestPanel theme="observatory">
          <Text style={[styles.heading, { color: t.accent }]}>
            Pending College Admin Invitations ({pendingMyInvites.length})
          </Text>
          {pendingMyInvites.map((inv) => (
            <View key={inv.id} style={[styles.box, { borderColor: t.accent, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '800' }}>
                {inv.college_name} · {inv.position.replace(/_/g, ' ')}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Invited by {inv.invited_by_name || 'Primary College Admin'}
                {inv.reason ? ` · ${inv.reason}` : ''}
              </Text>
              <View style={styles.wrapRow}>
                <DestButton
                  theme="observatory"
                  title="Accept"
                  loading={busyActionId === inv.id}
                  disabled={busyActionId === inv.id}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusyActionId(inv.id);
                    setError(null);
                    try {
                      await apiRequest(`/college-admin/admins/${inv.id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'accepted' }),
                      });
                      setFeedback('Appointment accepted. Refreshing your College Admin workspace.');
                      await refreshUser();
                      await loadPendingInvites();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not accept invitation.');
                    } finally {
                      setBusyActionId(null);
                    }
                  }}
                />
                <DestButton
                  theme="observatory"
                  title="Decline"
                  variant="danger"
                  disabled={busyActionId === inv.id}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusyActionId(inv.id);
                    setError(null);
                    try {
                      await apiRequest(`/college-admin/admins/${inv.id}/respond`, {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({ decision: 'declined' }),
                      });
                      setFeedback('Invitation declined.');
                      await loadPendingInvites();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not decline invitation.');
                    } finally {
                      setBusyActionId(null);
                    }
                  }}
                />
              </View>
            </View>
          ))}
        </DestPanel>
      ) : null}

      {!isCollegeAdmin ? (
        <DestPanel theme="observatory">
          <Text style={[styles.heading, { color: t.accent }]}>Request College Administrator Access</Text>
          <Text style={{ color: t.textMuted, fontSize: 13, lineHeight: 19 }}>
            Authorized college representatives can apply here. Once approved by CampusLine founders,
            you will configure your college&apos;s email domains, student/faculty ID patterns, bulk
            student onboarding, and review queue strictly for your own college.
          </Text>
          <TextInput
            value={reason}
            onChangeText={setReason}
            placeholder="Your role/designation & authorization note"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <DestButton
            theme="observatory"
            title="Submit College Admin Request"
            onPress={async () => {
              if (!accessToken) return;
              setError(null);
              try {
                await apiRequest('/college-admin/requests', {
                  method: 'POST',
                  token: accessToken,
                  body: JSON.stringify({ reason: reason.trim() }),
                });
                setReason('');
                setFeedback('Request submitted to founders for review.');
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Request failed.');
              }
            }}
          />
        </DestPanel>
      ) : (
        <>
          <DestChipRow
            theme="observatory"
            options={['Policy & Domains', 'Clubs', 'Team & Faculty', 'Bulk Import', 'Students', 'ID Queue']}
            value={tab}
            onSelect={(v) => setTab(v as AdminTab)}
          />
          {loading ? <ActivityIndicator size="large" color={t.accent} style={{ marginTop: 12 }} /> : null}

          {tab === 'Clubs' ? (
            <>
              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>Create Official Club</Text>
                <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
                  Only College Administrators may create official college clubs. The URL slug and a
                  single student-only Open Club Forum are created automatically. Members are added
                  through invitations that recipients must accept.
                </Text>
                <TextInput
                  value={clubName}
                  onChangeText={setClubName}
                  placeholder="Club name (e.g., Robotics & AI Guild)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={clubCategory}
                  onChangeText={setClubCategory}
                  placeholder="Category (e.g., Technical, Cultural, Sports)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={clubTagline}
                  onChangeText={setClubTagline}
                  placeholder="Short tagline (optional)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={clubDesc}
                  onChangeText={setClubDesc}
                  placeholder="Club description (optional)"
                  multiline
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text, minHeight: 68 }]}
                />
                {facultyRows.filter((f) => f.status === 'active').length > 0 ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: t.text, fontWeight: '700', fontSize: 12.5 }}>
                      Invite Faculty Coordinators (pending until accepted)
                    </Text>
                    <View style={styles.wrapRow}>
                      {facultyRows
                        .filter((f) => f.status === 'active')
                        .map((f) => {
                          const picked = selectedCoordIds.includes(f.id);
                          return (
                            <DestButton
                              key={`coord-${f.id}`}
                              theme="observatory"
                              title={picked ? `✓ ${f.name}` : f.name}
                              variant={picked ? 'primary' : 'secondary'}
                              onPress={() => {
                                setSelectedCoordIds((prev) =>
                                  prev.includes(f.id) ? prev.filter((id) => id !== f.id) : [...prev, f.id]
                                );
                                setSelectedAdvisorIds((prev) => prev.filter((id) => id !== f.id));
                              }}
                            />
                          );
                        })}
                    </View>
                    <Text style={{ color: t.text, fontWeight: '700', fontSize: 12.5, marginTop: 4 }}>
                      Invite Faculty Advisors (oversight only, pending until accepted)
                    </Text>
                    <View style={styles.wrapRow}>
                      {facultyRows
                        .filter((f) => f.status === 'active')
                        .map((f) => {
                          const picked = selectedAdvisorIds.includes(f.id);
                          return (
                            <DestButton
                              key={`adv-${f.id}`}
                              theme="observatory"
                              title={picked ? `✓ ${f.name}` : f.name}
                              variant={picked ? 'primary' : 'secondary'}
                              onPress={() => {
                                setSelectedAdvisorIds((prev) =>
                                  prev.includes(f.id) ? prev.filter((id) => id !== f.id) : [...prev, f.id]
                                );
                                setSelectedCoordIds((prev) => prev.filter((id) => id !== f.id));
                              }}
                            />
                          );
                        })}
                    </View>
                  </View>
                ) : (
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    No active faculty accounts available yet. You can invite coordinators and advisors later.
                  </Text>
                )}
                <DestButton
                  theme="observatory"
                  title="Create Club & Send Invitations"
                  loading={creatingClub}
                  disabled={creatingClub}
                  onPress={async () => {
                    if (!accessToken) return;
                    const nm = clubName.trim();
                    if (nm.length < 2) {
                      setError('Enter a club name (2+ characters).');
                      return;
                    }
                    setCreatingClub(true);
                    setError(null);
                    setFeedback(null);
                    try {
                      await apiRequest('/manage/clubs', {
                        method: 'POST',
                        token: accessToken,
                        body: JSON.stringify({
                          name: nm,
                          category: clubCategory.trim() || 'General',
                          short_tagline: clubTagline.trim() || null,
                          description: clubDesc.trim(),
                          faculty_coordinator_ids: selectedCoordIds,
                          faculty_advisor_ids: selectedAdvisorIds,
                        }),
                      });
                      const invCount = selectedCoordIds.length + selectedAdvisorIds.length;
                      setClubName('');
                      setClubSlug('');
                      setClubCategory('');
                      setClubTagline('');
                      setClubDesc('');
                      setClubMode('application');
                      setSelectedCoordIds([]);
                      setSelectedAdvisorIds([]);
                      setFeedback(
                        invCount > 0
                          ? `Created "${nm}" and sent ${invCount} pending faculty invitation(s). Positions activate only after acceptance.`
                          : `Created club "${nm}" with its Open Club Forum.`
                      );
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not create club.');
                    } finally {
                      setCreatingClub(false);
                    }
                  }}
                />
              </DestPanel>

              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>College Clubs ({clubs.length})</Text>
                {clubs.length === 0 ? (
                  <Text style={{ color: t.textMuted, fontSize: 13 }}>No clubs exist for your college yet.</Text>
                ) : (
                  clubs.map((c) => (
                    <View key={c.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                      <View style={styles.rowBetween}>
                        <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>{c.name}</Text>
                        <DestBadge
                          theme="observatory"
                          label={c.joining_mode.toUpperCase()}
                          tone={c.joining_mode === 'open' ? 'success' : 'secondary'}
                        />
                      </View>
                      <Text style={{ color: t.textMuted, fontSize: 12 }}>
                        /{c.slug} · {c.category} · {c.member_count} members
                      </Text>
                      <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                        <DestButton
                          theme="observatory"
                          title="Open Governance"
                          variant="secondary"
                          onPress={() =>
                            router.push({
                              pathname: '/(manage)/manage-club/[clubId]',
                              params: { clubId: c.id },
                            })
                          }
                        />
                      </View>
                    </View>
                  ))
                )}
              </DestPanel>
            </>
          ) : null}

          {tab === 'Team & Faculty' ? (
            <>
              <DestPanel theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={[styles.heading, { color: t.accent, flex: 1 }]}>
                    College Administrator ({adminAppts.filter((a) => a.status === 'active').length})
                  </Text>
                  <DestBadge
                    theme="observatory"
                    label={isCallerPrimary ? 'PRIMARY ADMIN' : 'VIEW ONLY'}
                    tone={isCallerPrimary ? 'accent' : 'secondary'}
                  />
                </View>

                {adminAppts.length === 0 ? (
                  <Text style={{ color: t.textMuted, fontSize: 13 }}>No appointment records found.</Text>
                ) : (
                  adminAppts.map((a) => (
                    <View key={a.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                      <View style={styles.rowBetween}>
                        <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>{a.name}</Text>
                        <DestBadge
                          theme="observatory"
                          label={a.status.toUpperCase()}
                          tone={a.status === 'active' ? 'success' : a.status === 'pending' ? 'accent' : 'danger'}
                        />
                      </View>
                      <Text style={{ color: t.textMuted, fontSize: 12 }}>
                        {a.email} · {a.position.replace(/_/g, ' ')}
                      </Text>
                      {isCallerPrimary &&
                      a.position === 'additional_college_admin' &&
                      (a.status === 'active' || a.status === 'pending') ? (
                        <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                          <DestButton
                            theme="observatory"
                            title="Revoke"
                            variant="danger"
                            loading={busyActionId === a.id}
                            disabled={busyActionId === a.id}
                            onPress={async () => {
                              if (!accessToken) return;
                              setBusyActionId(a.id);
                              setError(null);
                              try {
                                await apiRequest(`/college-admin/admins/${a.id}`, {
                                  method: 'DELETE',
                                  token: accessToken,
                                });
                                setFeedback(`Revoked additional admin access for ${a.name}.`);
                                await load();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Revocation failed.');
                              } finally {
                                setBusyActionId(null);
                              }
                            }}
                          />
                        </View>
                      ) : null}
                    </View>
                  ))
                )}
              </DestPanel>

              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>
                  Faculty Directory & Deactivation ({facultyRows.length})
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 12, lineHeight: 17 }}>
                  Safeguards: self-deactivation and Primary College Admin deactivation are blocked.
                  Sole faculty coordinators must hand over clubs before leaving.
                </Text>
                <TextInput
                  value={deactivateReason}
                  onChangeText={setDeactivateReason}
                  placeholder="Deactivation reason (min 3 chars, required to deactivate)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                {facultyRows.length === 0 ? (
                  <Text style={{ color: t.textMuted, fontSize: 13 }}>No faculty members found in your college.</Text>
                ) : (
                  facultyRows.map((f) => {
                    const isSelf = f.id === user?.id;
                    const isPrimaryRow = adminAppts.some(
                      (a) =>
                        a.user_id === f.id &&
                        a.position === 'primary_college_admin' &&
                        a.status === 'active'
                    );
                    return (
                      <View key={f.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                        <View style={styles.rowBetween}>
                          <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>
                            {f.name}
                            {isSelf ? ' (You)' : ''}
                          </Text>
                          <DestBadge
                            theme="observatory"
                            label={f.status.toUpperCase()}
                            tone={f.status === 'active' ? 'success' : 'danger'}
                          />
                        </View>
                        <Text style={{ color: t.textMuted, fontSize: 12 }}>
                          {f.email} · {f.role}
                          {isPrimaryRow ? ' · Primary Admin' : ''}
                        </Text>
                        {f.disabled_reason ? (
                          <Text style={{ color: t.danger, fontSize: 12 }}>Reason: {f.disabled_reason}</Text>
                        ) : null}
                        <View style={styles.wrapRow}>
                          {isCallerPrimary && !isSelf && f.status === 'active' && f.role === 'faculty' ? (
                            <DestButton
                              theme="observatory"
                              title="Pick for Admin Invite"
                              variant="secondary"
                              onPress={() => setInviteFacId(f.id)}
                            />
                          ) : null}
                          {!isSelf && !isPrimaryRow && f.status === 'active' ? (
                            <DestButton
                              theme="observatory"
                              title="Deactivate"
                              variant="danger"
                              loading={busyActionId === f.id}
                              disabled={busyActionId === f.id}
                              onPress={async () => {
                                if (!accessToken) return;
                                if (deactivateReason.trim().length < 3) {
                                  setError('Enter a deactivation reason (at least 3 characters).');
                                  return;
                                }
                                setBusyActionId(f.id);
                                setError(null);
                                try {
                                  await apiRequest(`/college-admin/faculty/${f.id}/deactivate`, {
                                    method: 'POST',
                                    token: accessToken,
                                    body: JSON.stringify({ reason: deactivateReason.trim() }),
                                  });
                                  setDeactivateReason('');
                                  setFeedback(`Deactivated ${f.name}, revoked sessions & restricted forum access.`);
                                  await load();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Deactivation blocked.');
                                } finally {
                                  setBusyActionId(null);
                                }
                              }}
                            />
                          ) : null}
                        </View>
                      </View>
                    );
                  })
                )}
              </DestPanel>
            </>
          ) : null}

          {tab === 'Policy & Domains' ? (
            <>
              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>ID & Verification Policy</Text>
                <TextInput
                  value={policy.student_id_prefix || ''}
                  onChangeText={(v) => setPolicy((p) => ({ ...p, student_id_prefix: v }))}
                  placeholder="Student ID prefix (e.g., 24)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={policy.student_reg_regex || ''}
                  onChangeText={(v) => setPolicy((p) => ({ ...p, student_reg_regex: v }))}
                  placeholder="Student Reg No regex (e.g., ^24[0-9]{8}$)"
                  autoCapitalize="none"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={policy.faculty_id_prefix || ''}
                  onChangeText={(v) => setPolicy((p) => ({ ...p, faculty_id_prefix: v }))}
                  placeholder="Faculty Employee ID prefix (e.g., FAC-)"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <TextInput
                  value={policy.faculty_emp_regex || ''}
                  onChangeText={(v) => setPolicy((p) => ({ ...p, faculty_emp_regex: v }))}
                  placeholder="Faculty Emp ID regex (e.g., ^FAC-[0-9]{4}$)"
                  autoCapitalize="none"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={gradMin}
                    onChangeText={setGradMin}
                    keyboardType="number-pad"
                    placeholder="Min grad year"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                  <TextInput
                    value={gradMax}
                    onChangeText={setGradMax}
                    keyboardType="number-pad"
                    placeholder="Max grad year"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                </View>
                <View style={styles.rowBetween}>
                  <Text style={{ color: t.text, fontSize: 13, flex: 1 }}>
                    Require live ID check after student self-registration
                  </Text>
                  <Switch
                    value={policy.require_id_verification_self_reg}
                    onValueChange={(v) => setPolicy((p) => ({ ...p, require_id_verification_self_reg: v }))}
                  />
                </View>
                <View style={styles.rowBetween}>
                  <Text style={{ color: t.text, fontSize: 13, flex: 1 }}>
                    Require live ID check after bulk-provisioned activation
                  </Text>
                  <Switch
                    value={policy.require_id_verification_bulk}
                    onValueChange={(v) => setPolicy((p) => ({ ...p, require_id_verification_bulk: v }))}
                  />
                </View>
                <DestButton
                  theme="observatory"
                  title="Save Verification Policy"
                  onPress={async () => {
                    if (!accessToken) return;
                    setError(null);
                    try {
                      await apiRequest('/college-admin/policy', {
                        method: 'PUT',
                        token: accessToken,
                        body: JSON.stringify({
                          ...policy,
                          auto_approve_enabled: false,
                          eligible_grad_year_min: gradMin.trim() ? parseInt(gradMin, 10) : null,
                          eligible_grad_year_max: gradMax.trim() ? parseInt(gradMax, 10) : null,
                        }),
                      });
                      setFeedback('College verification policy saved.');
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Failed to save policy.');
                    }
                  }}
                />
              </DestPanel>

              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>College Email Domains ({domains.length})</Text>
                <DestChipRow
                  theme="observatory"
                  options={['both', 'student', 'faculty', 'college_admin']}
                  value={newDomainRole}
                  onSelect={(v) => setNewDomainRole(v as AllowedRole)}
                />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={newDomain}
                    onChangeText={setNewDomain}
                    placeholder="students.college.edu.in"
                    autoCapitalize="none"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                  <DestButton
                    theme="observatory"
                    title="Add"
                    onPress={async () => {
                      if (!accessToken || !newDomain.trim()) return;
                      setError(null);
                      try {
                        await apiRequest('/college-admin/domains', {
                          method: 'POST',
                          token: accessToken,
                          body: JSON.stringify({ domain: newDomain.trim(), allowed_role: newDomainRole }),
                        });
                        setNewDomain('');
                        setFeedback(`Domain added (${newDomainRole}).`);
                        await load();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Could not add domain.');
                      }
                    }}
                  />
                </View>
                {domains.map((d) => (
                  <View key={d.id} style={styles.rowBetween}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ color: t.text, fontWeight: '700' }}>@{d.domain}</Text>
                      <Text style={{ color: t.textMuted, fontSize: 11.5 }}>Scope: {d.allowed_role}</Text>
                    </View>
                    <DestButton
                      theme="observatory"
                      title={d.is_active ? 'Disable' : 'Enable'}
                      variant={d.is_active ? 'danger' : 'secondary'}
                      onPress={async () => {
                        if (!accessToken) return;
                        setError(null);
                        try {
                          await apiRequest(`/college-admin/domains/${d.id}`, {
                            method: 'PATCH',
                            token: accessToken,
                            body: JSON.stringify({ is_active: !d.is_active }),
                          });
                          setFeedback(`Domain @${d.domain} ${!d.is_active ? 'enabled' : 'disabled'}.`);
                          await load();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Could not update domain.');
                        }
                      }}
                    />
                  </View>
                ))}
              </DestPanel>
            </>
          ) : null}

          {tab === 'Bulk Import' ? (
            <>
              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>CSV / Excel Student Onboarding</Text>
                <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
                  Required columns: email, reg_number, name, batch, grad_year, stream. Optional:
                  specialization, class_section. No shared passwords — each valid student gets an
                  individual pending_activation account and single-use activation email.
                </Text>
                <DestButton
                  theme="observatory"
                  title="Upload CSV or Excel (.xlsx) to Preview"
                  loading={uploading}
                  disabled={uploading}
                  onPress={() => void pickAndPreviewFile()}
                />
              </DestPanel>

              {activeBatch ? (
                <DestPanel theme="observatory">
                  <View style={styles.rowBetween}>
                    <Text style={[styles.heading, { color: t.text, flex: 1 }]}>{activeBatch.filename}</Text>
                    <DestBadge theme="observatory" label={activeBatch.status.toUpperCase()} tone="accent" />
                  </View>
                  <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                    Total: {activeBatch.total_rows} · Valid: {activeBatch.valid_rows} · Invalid:{' '}
                    {activeBatch.invalid_rows} · Provisioned: {activeBatch.provisioned_rows}
                  </Text>
                  <View style={styles.wrapRow}>
                    {activeBatch.status === 'previewed' && activeBatch.valid_rows > 0 ? (
                      <DestButton
                        theme="observatory"
                        title={`Confirm & Provision ${activeBatch.valid_rows} Valid`}
                        loading={committing}
                        disabled={committing}
                        onPress={() => void commitBatch(activeBatch.id)}
                      />
                    ) : null}
                    {activeBatch.invalid_rows > 0 || activeBatch.status === 'committed' ? (
                      <>
                        <DestButton
                          theme="observatory"
                          title="Error Report (.csv)"
                          variant="secondary"
                          onPress={() => void downloadErrors(activeBatch.id, 'csv')}
                        />
                        <DestButton
                          theme="observatory"
                          title="Error Report (.xlsx)"
                          variant="secondary"
                          onPress={() => void downloadErrors(activeBatch.id, 'xlsx')}
                        />
                      </>
                    ) : null}
                  </View>
                  {(activeBatch.rows || []).slice(0, 50).map((row) => (
                    <View key={row.id} style={[styles.box, { borderColor: row.is_valid ? t.border : t.danger, backgroundColor: t.surfaceAlt }]}>
                      <View style={styles.rowBetween}>
                        <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>
                          Row {row.row_number}: {row.name || '(no name)'}
                        </Text>
                        <DestBadge
                          theme="observatory"
                          label={row.status.toUpperCase()}
                          tone={row.status === 'provisioned' || row.status === 'valid' ? 'success' : 'danger'}
                        />
                      </View>
                      <Text style={{ color: t.textMuted, fontSize: 12 }}>
                        {row.email} · {row.reg_number} · {row.stream} ({row.grad_year ?? '—'})
                      </Text>
                      {row.errors.length > 0 ? (
                        <Text style={{ color: t.danger, fontSize: 12 }}>{row.errors.join(' · ')}</Text>
                      ) : null}
                      {(row.status === 'provisioned' || row.status === 'email_failed') && row.provisioned_user_id ? (
                        <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                          <DestButton
                            theme="observatory"
                            title="Resend Activation"
                            variant="secondary"
                            onPress={() => void resendRow(activeBatch.id, row.id)}
                          />
                        </View>
                      ) : null}
                    </View>
                  ))}
                </DestPanel>
              ) : null}

              <DestPanel theme="observatory">
                <Text style={[styles.heading, { color: t.accent }]}>Import History ({batches.length})</Text>
                {batches.length === 0 ? (
                  <Text style={{ color: t.textMuted, fontSize: 13 }}>No student imports uploaded yet.</Text>
                ) : (
                  batches.map((b) => (
                    <View key={b.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                      <View style={styles.rowBetween}>
                        <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>{b.filename}</Text>
                        <DestBadge theme="observatory" label={b.status.toUpperCase()} tone="secondary" />
                      </View>
                      <Text style={{ color: t.textMuted, fontSize: 12 }}>
                        {b.total_rows} rows · {b.valid_rows} valid · {b.invalid_rows} invalid · {b.provisioned_rows} provisioned
                      </Text>
                      <View style={{ alignSelf: 'flex-start' }}>
                        <DestButton
                          theme="observatory"
                          title="Inspect Batch"
                          variant="secondary"
                          onPress={() => void openBatch(b.id)}
                        />
                      </View>
                    </View>
                  ))
                )}
              </DestPanel>
            </>
          ) : null}

          {tab === 'Students' ? (
            <DestPanel theme="observatory">
              <Text style={[styles.heading, { color: t.accent }]}>College Students ({students.length})</Text>
              <TextInput
                value={studentQuery}
                onChangeText={setStudentQuery}
                placeholder="Search by name, email, or reg number"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <DestChipRow
                theme="observatory"
                options={['all', 'pending_activation', 'pending_id', 'active', 'disabled']}
                value={studentStatusFilter}
                onSelect={setStudentStatusFilter}
              />
              <DestButton theme="observatory" title="Search Students" variant="secondary" onPress={() => void load()} />
              <TextInput
                value={suspendReason}
                onChangeText={setSuspendReason}
                placeholder="Suspension reason (required to suspend)"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              {students.map((s) => (
                <View key={s.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                  <View style={styles.rowBetween}>
                    <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>{s.name}</Text>
                    <DestBadge
                      theme="observatory"
                      label={s.status.toUpperCase()}
                      tone={s.status === 'active' ? 'success' : s.status === 'disabled' ? 'danger' : 'secondary'}
                    />
                  </View>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {s.email} · {s.reg_number || '—'} · {s.stream || '—'} · Class of {s.grad_year ?? '—'}
                  </Text>
                  {s.disabled_reason ? (
                    <Text style={{ color: t.danger, fontSize: 12 }}>Reason: {s.disabled_reason}</Text>
                  ) : null}
                  <View style={{ gap: 6, marginTop: 6 }}>
                    <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>
                      Correct Graduation Year
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TextInput
                        value={gradYearEdits[s.id] ?? (s.grad_year ? String(s.grad_year) : '')}
                        onChangeText={(v) => setGradYearEdits((prev) => ({ ...prev, [s.id]: v }))}
                        keyboardType="number-pad"
                        placeholder="e.g. 2027"
                        placeholderTextColor={t.textMuted}
                        style={[
                          styles.input,
                          { width: 96, backgroundColor: t.surface, borderColor: t.border, color: t.text },
                        ]}
                      />
                      <TextInput
                        value={gradReasonEdits[s.id] ?? ''}
                        onChangeText={(v) => setGradReasonEdits((prev) => ({ ...prev, [s.id]: v }))}
                        placeholder="Correction reason (optional)"
                        placeholderTextColor={t.textMuted}
                        style={[
                          styles.input,
                          { flex: 1, backgroundColor: t.surface, borderColor: t.border, color: t.text },
                        ]}
                      />
                    </View>
                    <View style={{ alignSelf: 'flex-start' }}>
                      <DestButton
                        theme="observatory"
                        title="Save Grad Year"
                        variant="secondary"
                        loading={savingGradId === s.id}
                        disabled={savingGradId === s.id}
                        onPress={async () => {
                          if (!accessToken) return;
                          const rawYear = (gradYearEdits[s.id] ?? '').trim();
                          const parsed = parseInt(rawYear, 10);
                          if (!rawYear || Number.isNaN(parsed) || parsed < 2020 || parsed > 2045) {
                            setError('Enter a valid graduation year between 2020 and 2045.');
                            return;
                          }
                          setSavingGradId(s.id);
                          setError(null);
                          try {
                            await apiRequest(`/college-admin/students/${s.id}/grad-year`, {
                              method: 'PATCH',
                              token: accessToken,
                              body: JSON.stringify({
                                grad_year: parsed,
                                reason: (gradReasonEdits[s.id] ?? '').trim(),
                              }),
                            });
                            setGradReasonEdits((prev) => ({ ...prev, [s.id]: '' }));
                            setFeedback(`Updated graduation year for ${s.name} to ${parsed}.`);
                            await load();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Could not update graduation year.');
                          } finally {
                            setSavingGradId(null);
                          }
                        }}
                      />
                    </View>
                  </View>
                  <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                    {s.status === 'disabled' ? (
                      <DestButton
                        theme="observatory"
                        title="Restore Student"
                        onPress={async () => {
                          if (!accessToken) return;
                          setError(null);
                          try {
                            await apiRequest(`/college-admin/students/${s.id}/restore`, {
                              method: 'POST',
                              token: accessToken,
                            });
                            setFeedback(`Restored ${s.email}.`);
                            await load();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Restore failed.');
                          }
                        }}
                      />
                    ) : (
                      <DestButton
                        theme="observatory"
                        title="Suspend Student"
                        variant="danger"
                        onPress={async () => {
                          if (!accessToken) return;
                          if (suspendReason.trim().length < 3) {
                            setError('Enter a suspension reason (at least 3 characters).');
                            return;
                          }
                          setError(null);
                          try {
                            await apiRequest(`/college-admin/students/${s.id}/suspend`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ reason: suspendReason.trim() }),
                            });
                            setSuspendReason('');
                            setFeedback(`Suspended ${s.email} and revoked active sessions.`);
                            await load();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Suspension failed.');
                          }
                        }}
                      />
                    )}
                  </View>
                </View>
              ))}
            </DestPanel>
          ) : null}

          {tab === 'ID Queue' ? (
            <DestPanel theme="observatory">
              <Text style={[styles.heading, { color: t.accent }]}>Pending ID Exceptions ({queue.length})</Text>
              {queue.length === 0 ? (
                <Text style={{ color: t.textMuted, fontSize: 13 }}>No pending verifications for your college.</Text>
              ) : (
                <>
                  <TextInput
                    value={decReason}
                    onChangeText={setDecReason}
                    placeholder="Reason (required for reject / retake)"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                  />
                  {queue.map((q) => (
                    <View key={q.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                      <View style={styles.rowBetween}>
                        <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>{q.user_name}</Text>
                        <DestBadge theme="observatory" label={q.user_role} tone="accent" />
                      </View>
                      <Text style={{ color: t.textMuted, fontSize: 12 }}>{q.user_email}</Text>
                      <View style={styles.wrapRow}>
                        {(['approve', 'retake', 'reject'] as const).map((dec) => (
                          <DestButton
                            key={dec}
                            theme="observatory"
                            title={dec.charAt(0).toUpperCase() + dec.slice(1)}
                            variant={dec === 'reject' ? 'danger' : dec === 'retake' ? 'secondary' : 'primary'}
                            onPress={async () => {
                              if (!accessToken) return;
                              try {
                                await apiRequest(`/college-admin/review-queue/${q.id}/decision`, {
                                  method: 'POST',
                                  token: accessToken,
                                  body: JSON.stringify({ decision: dec, reason: dec === 'approve' ? null : decReason.trim() }),
                                });
                                setDecReason('');
                                setFeedback(`Marked ${dec}.`);
                                await load();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Decision failed.');
                              }
                            }}
                          />
                        ))}
                      </View>
                    </View>
                  ))}
                </>
              )}
            </DestPanel>
          ) : null}
        </>
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  box: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 6 },
});
