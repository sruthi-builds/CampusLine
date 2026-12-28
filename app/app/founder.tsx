import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useLocalSearchParams } from 'expo-router';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { apiRequest, API_BASE_URL, fetchAuthorizedImageDataUrl } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestInput,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import {
  type FounderTab,
  type NotificationItem,
  resolveNotificationTarget,
} from '@/utils/notificationNavigation';

type Tab = FounderTab;

const FOUNDER_TABS: Tab[] = [
  'ID Queue',
  'Institutions',
  'Reports',
  'Domains',
  'College Admins',
  'Users',
  'Notifications',
  'Recovery',
  'Audit Log',
];

interface InstitutionDocItem {
  id: string;
  doc_kind: string;
  original_filename: string;
  content_type: string;
  byte_size: number;
  created_at: string;
}

interface InstitutionAppItem {
  id: string;
  institution_name: string;
  college_slug: string;
  city: string;
  state_region: string | null;
  country: string;
  timezone: string;
  website_url: string | null;
  official_domains: { domain: string; allowed_role: string }[];
  student_email_format: string | null;
  faculty_email_format: string | null;
  student_reg_regex: string | null;
  student_id_prefix: string | null;
  faculty_emp_regex: string | null;
  faculty_id_prefix: string | null;
  departments: string[];
  designations: string[];
  applicant_title: string | null;
  applicant_name: string;
  applicant_email: string;
  applicant_employee_id: string;
  applicant_department: string;
  applicant_designation: string;
  applicant_designation_other_text: string | null;
  applicant_phone: string | null;
  applicant_note: string | null;
  existing_college_id: string | null;
  approved_college_id: string | null;
  approved_admin_user_id: string | null;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string | null;
  documents: InstitutionDocItem[];
  created_at: string;
  reviewed_at: string | null;
}

interface CollegeAdminReqItem {
  id: string;
  college_id: string;
  college_name: string;
  user_id: string;
  user_name: string;
  user_email: string;
  reason: string;
  status: string;
  verification_suspended: boolean;
}

interface CollegePrimaryAdminRow {
  college_id: string;
  college_name: string;
  college_slug: string;
  is_active: boolean;
  verification_suspended: boolean;
  primary_admin: {
    appointment_id: string;
    user_id: string;
    name: string;
    email: string;
    user_status: string;
    reason: string | null;
    since: string;
  } | null;
  additional_admins: {
    appointment_id: string;
    user_id: string;
    name: string;
    email: string;
    user_status: string;
  }[];
}

interface IDQueueItem {
  id: string;
  mode?: string;
  status: string;
  auto_decision: string;
  liveness_prompt: string;
  liveness_confirmed: boolean;
  selfie_file_id?: string | null;
  checks: { flags?: string[]; id_blur_variance?: number; id_glare_ratio?: number };
  user: { id: string; name: string; email: string; role: string; college_name: string };
}

interface MessageSnapshot {
  message_id?: string;
  sender_user_id?: string;
  sender_name?: string;
  body?: string;
  forum_id?: string | null;
  dm_thread_id?: string | null;
  created_at?: string;
}

interface ReportItem {
  id: string;
  target_type?: string | null;
  target_name: string | null;
  target_email: string | null;
  reporter_name: string | null;
  reason: string;
  details: string | null;
  reported_message_snapshot?: MessageSnapshot | string | null;
  status: string;
  resolution_note?: string | null;
}

function formatMessageSnapshot(snap: unknown): { sender?: string; body: string; createdAt?: string } | null {
  if (!snap) return null;
  if (typeof snap === 'string') return { body: snap };
  if (typeof snap === 'object') {
    const obj = snap as Record<string, unknown>;
    const body = typeof obj.body === 'string' ? obj.body : JSON.stringify(obj);
    const sender = typeof obj.sender_name === 'string' ? obj.sender_name : undefined;
    const createdAt = typeof obj.created_at === 'string' ? obj.created_at : undefined;
    return { sender, body, createdAt };
  }
  return { body: String(snap) };
}

interface DomainItem {
  id: string;
  domain: string;
  college_name: string;
  college_timezone: string;
  is_active: boolean;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  disabled_reason: string | null;
}

interface AuditResp {
  audit_logs: { id: string; action: string; entity_type: string; created_at: string }[];
  id_file_access_logs: { id: string; file_id: string; reason: string; created_at: string }[];
}

export default function FounderDashboardScreen() {
  const params = useLocalSearchParams<{ tab?: string; id?: string; reportId?: string; requestId?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('observatory');
  const [tab, setTab] = useState<Tab>('ID Queue');
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [queue, setQueue] = useState<IDQueueItem[]>([]);
  const [instApps, setInstApps] = useState<InstitutionAppItem[]>([]);
  const [instFilter, setInstFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [instDocPreviews, setInstDocPreviews] = useState<Record<string, string>>({});
  const [instReviewNote, setInstReviewNote] = useState('');
  const [instBusyId, setInstBusyId] = useState<string | null>(null);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [collegeAdminReqs, setCollegeAdminReqs] = useState<CollegeAdminReqItem[]>([]);
  const [collegePrimaries, setCollegePrimaries] = useState<CollegePrimaryAdminRow[]>([]);
  const [replaceCollegeId, setReplaceCollegeId] = useState<string | null>(null);
  const [replaceTargetUserId, setReplaceTargetUserId] = useState('');
  const [replaceReason, setReplaceReason] = useState('');
  const [replaceCandidateQuery, setReplaceCandidateQuery] = useState('');
  const [replaceCandidates, setReplaceCandidates] = useState<UserRow[]>([]);
  const [appointingPrimary, setAppointingPrimary] = useState(false);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [readingIds, setReadingIds] = useState<Record<string, boolean>>({});
  const readingIdsRef = useRef<Set<string>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);
  const [audit, setAudit] = useState<AuditResp | null>(null);

  const [previewMap, setPreviewMap] = useState<Record<string, { id?: string; selfie?: string }>>({});
  const [decisionReason, setDecisionReason] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [newCollegeName, setNewCollegeName] = useState('');
  const [newCollegeSlug, setNewCollegeSlug] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [idFilter, setIdFilter] = useState<'pending' | 'approved' | 'rejected' | 'retake' | 'all'>('pending');
  const [reportFilter, setReportFilter] = useState<'open' | 'reviewed' | 'dismissed' | 'actioned' | 'all'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'faculty' | 'college_admin' | 'founder'>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'pending_id' | 'disabled' | 'graduated'>('all');
  const [recClubId, setRecClubId] = useState('');
  const [recNewFacId, setRecNewFacId] = useState('');
  const [recRemoveFacId, setRecRemoveFacId] = useState('');
  const [recReason, setRecReason] = useState('');

  const loadUnread = useCallback(async () => {
    if (!accessToken || user?.role !== 'founder') return;
    try {
      const resp = await apiRequest<{ unread_count: number }>('/notifications/unread-count', { token: accessToken });
      setUnreadCount(resp.unread_count);
    } catch {
      // keep existing count
    }
  }, [accessToken, user?.role]);

  const loadTab = useCallback(async () => {
    if (!accessToken || user?.role !== 'founder') return;
    setLoading(true);
    setError(null);
    try {
      if (tab === 'ID Queue') {
        const rows = await apiRequest<IDQueueItem[]>(`/founder/id-queue?status_filter=${idFilter}`, { token: accessToken });
        setQueue(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Institutions') {
        const rows = await apiRequest<InstitutionAppItem[]>(
          `/institutions/founder/applications?status_filter=${instFilter}`,
          { token: accessToken }
        );
        setInstApps(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Reports') {
        const rows = await apiRequest<ReportItem[]>(`/founder/reports?status_filter=${reportFilter}`, { token: accessToken });
        setReports(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Domains') {
        const rows = await apiRequest<DomainItem[]>('/founder/domains', { token: accessToken });
        setDomains(Array.isArray(rows) ? rows : []);
      } else if (tab === 'College Admins') {
        const [reqs, primaries] = await Promise.all([
          apiRequest<CollegeAdminReqItem[]>('/founder/college-admin-requests?status_filter=all', { token: accessToken }),
          apiRequest<CollegePrimaryAdminRow[]>('/founder/colleges/admins', { token: accessToken }),
        ]);
        setCollegeAdminReqs(Array.isArray(reqs) ? reqs : []);
        setCollegePrimaries(Array.isArray(primaries) ? primaries : []);
      } else if (tab === 'Users') {
        const rows = await apiRequest<UserRow[]>(
          `/founder/users?q=${encodeURIComponent(userSearch)}&role=${roleFilter}&status_filter=${userStatusFilter}`,
          { token: accessToken }
        );
        setUsers(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Notifications') {
        const [rows, uc] = await Promise.all([
          apiRequest<NotificationItem[]>('/notifications?limit=100', { token: accessToken }),
          apiRequest<{ unread_count: number }>('/notifications/unread-count', { token: accessToken }),
        ]);
        setNotifications(Array.isArray(rows) ? rows : []);
        setUnreadCount(uc.unread_count);
      } else if (tab === 'Audit Log') {
        setAudit(await apiRequest<AuditResp>('/founder/audit-logs?limit=100', { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }, [accessToken, idFilter, instFilter, reportFilter, roleFilter, tab, user?.role, userSearch, userStatusFilter]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  // Deep-link support when navigating from a founder notification
  useEffect(() => {
    const requestedTab = typeof params.tab === 'string' ? (params.tab as Tab) : null;
    if (requestedTab && FOUNDER_TABS.includes(requestedTab)) {
      setTab(requestedTab);
    }
    const targetId =
      (typeof params.id === 'string' && params.id) ||
      (typeof params.reportId === 'string' && params.reportId) ||
      (typeof params.requestId === 'string' && params.requestId) ||
      null;
    if (targetId) {
      setHighlightId(targetId);
      if (requestedTab === 'ID Queue') setIdFilter('all');
      if (requestedTab === 'Institutions') setInstFilter('all');
      if (requestedTab === 'Reports') setReportFilter('all');
    }
  }, [params.tab, params.id, params.reportId, params.requestId]);

  useFocusEffect(
    useCallback(() => {
      void loadUnread();
    }, [loadUnread])
  );

  const markFounderNoteRead = async (id: string) => {
    if (!accessToken || readingIdsRef.current.has(id)) return;
    const targetItem = notifications.find((n) => n.id === id);
    if (targetItem?.read_at) return;

    const prevNotes = notifications;
    const prevUnread = unreadCount;
    readingIdsRef.current.add(id);
    setReadingIds((prev) => ({ ...prev, [id]: true }));
    setError(null);

    const optimisticIso = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: optimisticIso } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));

    try {
      const res = await apiRequest<{ id: string; read_at: string; unread_count: number }>(
        `/notifications/${id}/read`,
        { method: 'POST', token: accessToken }
      );
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: res.read_at } : n)));
      setUnreadCount(res.unread_count);
    } catch (err) {
      setNotifications(prevNotes);
      setUnreadCount(prevUnread);
      setError(err instanceof Error ? err.message : 'Could not mark notification as read.');
    } finally {
      readingIdsRef.current.delete(id);
      setReadingIds((prev) => ({ ...prev, [id]: false }));
    }
  };

  const markAllFounderNotesRead = async () => {
    if (!accessToken || markingAll) return;
    setMarkingAll(true);
    setError(null);
    try {
      const res = await apiRequest<{ marked_read: number; unread_count: number }>('/notifications/read-all', {
        method: 'POST',
        token: accessToken,
      });
      const nowIso = new Date().toISOString();
      setNotifications((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: nowIso })));
      setUnreadCount(res.unread_count ?? 0);
      setMsg(`Marked ${res.marked_read} founder alert(s) read.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mark all read.');
    } finally {
      setMarkingAll(false);
    }
  };

  const openFounderNote = (n: NotificationItem) => {
    if (!n.read_at) void markFounderNoteRead(n.id);
    const target = resolveNotificationTarget(n, user?.role);
    if (target?.founderTab) {
      setTab(target.founderTab);
      setHighlightId(target.highlightId || null);
      if (target.founderTab === 'ID Queue') setIdFilter('all');
      if (target.founderTab === 'Reports') setReportFilter('all');
    }
  };

  if (!user || user.role !== 'founder') {
    return (
      <DestinationScreen theme="observatory" kicker="Campus Observatory" title="Command Desk">
        <DestPanel theme="observatory">
          <DestBanner theme="observatory" text="Founder access only (enforced server-side)." tone="error" />
        </DestPanel>
      </DestinationScreen>
    );
  }

  const viewEncrypted = async (idvId: string, kind: 'id_card' | 'selfie') => {
    if (!accessToken) return;
    try {
      const dataUrl = await fetchAuthorizedImageDataUrl(
        `/founder/id-queue/${idvId}/files/${kind}`,
        accessToken
      );
      setPreviewMap((prev) => ({
        ...prev,
        [idvId]: { ...prev[idvId], [kind === 'id_card' ? 'id' : 'selfie']: dataUrl },
      }));
      setMsg(`Opened private ${kind} (access logged to id_file_access_logs).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decrypt image');
    }
  };

  const decide = async (idvId: string, decision: 'approve' | 'reject' | 'retake') => {
    if (!accessToken) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/founder/id-queue/${idvId}/decision`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          decision,
          reason: decision === 'approve' ? null : decisionReason.trim(),
        }),
      });
      setDecisionReason('');
      setMsg(`Submission marked ${decision}.`);
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  };

  const addDomain = async () => {
    if (!accessToken) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/founder/domains', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          college_name: newCollegeName,
          college_slug: newCollegeSlug,
          domain: newDomain,
        }),
      });
      setNewCollegeName('');
      setNewCollegeSlug('');
      setNewDomain('');
      setMsg('Approved domain added.');
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add domain');
    }
  };

  const toggleUser = async (u: UserRow) => {
    if (!accessToken) return;
    const action = u.status === 'disabled' ? 'restore' : 'disable';
    await apiRequest(`/founder/users/${u.id}/${action}`, {
      method: 'POST',
      token: accessToken,
      body: JSON.stringify({ reason: `Founder dashboard ${action}` }),
    });
    setMsg(`User ${u.email} ${action}d.`);
    await loadTab();
  };

  const reassignCoordinator = async () => {
    if (!accessToken || !recClubId.trim() || !recNewFacId.trim() || !recReason.trim()) {
      setError('Club ID, replacement faculty user ID, and reason are required.');
      return;
    }
    setError(null);
    setMsg(null);
    try {
      const payload: Record<string, string> = {
        new_faculty_user_id: recNewFacId.trim(),
        reason: recReason.trim(),
      };
      if (recRemoveFacId.trim()) payload.remove_existing_user_id = recRemoveFacId.trim();
      const res = await apiRequest<{ club_id: string; appointed_role_id: string }>(
        `/founder/clubs/${encodeURIComponent(recClubId.trim())}/reassign-coordinator`,
        { method: 'POST', token: accessToken, body: JSON.stringify(payload) }
      );
      setMsg(`Coordinator recovery applied for club ${res.club_id} (role ${res.appointed_role_id}).`);
      setRecClubId('');
      setRecNewFacId('');
      setRecRemoveFacId('');
      setRecReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery reassignment failed.');
    }
  };

  return (
    <DestinationScreen
      theme="observatory"
      kicker="Campus Observatory"
      title="Founder Command Desk"
      subtitle={`Platform oversight, encrypted ID verification, safety reports, domains, recovery & audit logs.${unreadCount > 0 ? ` (${unreadCount} unread alerts)` : ''}`}
      onRefresh={() => {
        void loadTab();
        void loadUnread();
      }}
    >
      <DestChipRow
        theme="observatory"
        options={FOUNDER_TABS}
        value={tab}
        onSelect={(v) => {
          setTab(v as Tab);
          setHighlightId(null);
        }}
      />
      {error ? <DestBanner theme="observatory" text={error} tone="error" /> : null}
      {msg ? <DestBanner theme="observatory" text={msg} tone="success" /> : null}
      {loading ? <ActivityIndicator size="small" color={t.accent} style={{ marginVertical: 10 }} /> : null}

      {tab === 'ID Queue' ? (
        <>
          <DestChipRow
            theme="observatory"
            options={['pending', 'retake', 'approved', 'rejected', 'all']}
            value={idFilter}
            onSelect={(v) => setIdFilter(v as typeof idFilter)}
          />
          {highlightId && !loading && queue.length > 0 && !queue.some((item) => item.id === highlightId) ? (
            <DestBanner theme="observatory" tone="error" text="The linked ID verification item could not be found." />
          ) : null}
          {queue.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted }}>No {idFilter} ID verifications.</Text>
            </DestPanel>
          ) : (
            queue.map((item) => (
              <DestPanel key={item.id} theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={{ color: item.id === highlightId ? t.accent : t.text, fontWeight: '800', fontSize: 15, flex: 1 }}>
                    {item.id === highlightId ? '★ ' : ''}
                    {item.user.name}
                  </Text>
                  <View style={styles.btnRow}>
                    <DestBadge
                      theme="observatory"
                      label={item.status.toUpperCase()}
                      tone={item.status === 'approved' ? 'success' : item.status === 'rejected' ? 'danger' : 'secondary'}
                    />
                    <DestBadge theme="observatory" label={item.user.role} tone="accent" />
                  </View>
                </View>
                <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                  {item.user.email} · {item.user.college_name} · Advisory: {item.auto_decision}
                </Text>
                {item.checks?.flags?.length ? (
                  <Text style={{ color: t.accent, fontSize: 12, fontWeight: '700' }}>
                    Flags: {item.checks.flags.join(', ')}
                  </Text>
                ) : null}
                {(item as IDQueueItem & { review_reason?: string | null }).review_reason ? (
                  <Text style={{ color: item.status === 'rejected' ? t.danger : t.textMuted, fontSize: 12 }}>
                    Review note: {(item as IDQueueItem & { review_reason?: string | null }).review_reason}
                  </Text>
                ) : null}
                {(item as IDQueueItem & { reviewed_at?: string | null }).reviewed_at ? (
                  <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                    Reviewed at: {(item as IDQueueItem & { reviewed_at?: string | null }).reviewed_at}
                  </Text>
                ) : null}
                <View style={styles.btnRow}>
                  <DestButton theme="observatory" title="View ID Card" variant="secondary" onPress={() => viewEncrypted(item.id, 'id_card')} />
                  {item.selfie_file_id !== null && item.mode !== 'student_id_only' ? (
                    <DestButton theme="observatory" title="View Selfie" variant="secondary" onPress={() => viewEncrypted(item.id, 'selfie')} />
                  ) : null}
                </View>
                {previewMap[item.id]?.id || previewMap[item.id]?.selfie ? (
                  <View style={styles.btnRow}>
                    {previewMap[item.id]?.id ? (
                      <Image source={{ uri: previewMap[item.id].id }} style={styles.img} />
                    ) : null}
                    {previewMap[item.id]?.selfie ? (
                      <Image source={{ uri: previewMap[item.id].selfie }} style={styles.img} />
                    ) : null}
                  </View>
                ) : null}
                {item.status === 'approved' ? (
                  <DestBanner theme="observatory" text="Approved — this account is active. No approval action needed." tone="success" />
                ) : item.status === 'rejected' ? (
                  <>
                    <DestInput
                      theme="observatory"
                      label="Reason (required to re-open for retake)"
                      value={decisionReason}
                      onChangeText={setDecisionReason}
                      placeholder="e.g., Allow user to resubmit clearer ID"
                    />
                    <View style={styles.btnRow}>
                      <DestButton theme="observatory" title="Allow Retake" variant="secondary" onPress={() => decide(item.id, 'retake')} />
                    </View>
                  </>
                ) : (
                  <>
                    <DestInput
                      theme="observatory"
                      label="Reason (required for reject / retake)"
                      value={decisionReason}
                      onChangeText={setDecisionReason}
                      placeholder="e.g., Card name illegible"
                    />
                    <View style={styles.btnRow}>
                      <DestButton theme="observatory" title="Approve" onPress={() => decide(item.id, 'approve')} />
                      <DestButton theme="observatory" title="Retake" variant="secondary" onPress={() => decide(item.id, 'retake')} />
                      <DestButton theme="observatory" title="Reject" variant="danger" onPress={() => decide(item.id, 'reject')} />
                    </View>
                  </>
                )}
              </DestPanel>
            ))
          )}
        </>
      ) : null}

      {tab === 'Reports' ? (
        <>
          <DestChipRow
            theme="observatory"
            options={['all', 'open', 'reviewed', 'actioned', 'dismissed']}
            value={reportFilter}
            onSelect={(v) => setReportFilter(v as typeof reportFilter)}
          />
          {highlightId && !loading && reports.length > 0 && !reports.some((r) => r.id === highlightId) ? (
            <DestBanner theme="observatory" tone="error" text="The linked report could not be found." />
          ) : null}
          {reports.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted }}>No account reports.</Text>
            </DestPanel>
          ) : (
            reports.map((r) => {
              const snap = formatMessageSnapshot(r.reported_message_snapshot);
              return (
              <DestPanel key={r.id} theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={{ color: r.id === highlightId ? t.accent : t.text, fontWeight: '800', flex: 1 }}>
                    {r.id === highlightId ? '★ ' : ''}
                    {r.target_name || r.target_email || (r.target_type ? `Reported ${r.target_type.replace('_', ' ')}` : 'Reported Target')}
                  </Text>
                  <DestBadge theme="observatory" label={r.status} tone={r.status === 'actioned' ? 'danger' : 'secondary'} />
                </View>
                {r.reporter_name ? (
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>Reported by: {r.reporter_name}</Text>
                ) : null}
                <Text style={{ color: t.textMuted, fontSize: 13 }}>
                  Reason: {String(r.reason || 'Unspecified')}
                  {r.details ? ` — ${String(r.details)}` : ''}
                </Text>
                {snap ? (
                  <View style={[styles.snapBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                    <Text style={{ color: t.accent, fontSize: 11.5, fontWeight: '800' }}>
                      Reported Message Snapshot{snap.sender ? ` — ${snap.sender}` : ''}
                    </Text>
                    <Text style={{ color: t.text, fontSize: 13 }}>&quot;{snap.body}&quot;</Text>
                    {snap.createdAt ? (
                      <Text style={{ color: t.textMuted, fontSize: 11 }}>{snap.createdAt}</Text>
                    ) : null}
                  </View>
                ) : null}
                {r.resolution_note ? (
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>Resolution: {r.resolution_note}</Text>
                ) : null}
                {r.status === 'open' ? (
                  <View style={styles.btnRow}>
                    {(['reviewed', 'actioned', 'dismissed'] as const).map((nextStatus) => (
                      <DestButton
                        key={nextStatus}
                        theme="observatory"
                        title={nextStatus === 'reviewed' ? 'Mark Reviewed' : nextStatus === 'actioned' ? 'Mark Actioned' : 'Dismiss'}
                        variant={nextStatus === 'dismissed' ? 'secondary' : nextStatus === 'actioned' ? 'danger' : 'primary'}
                        onPress={async () => {
                          if (!accessToken) return;
                          try {
                            await apiRequest(`/founder/reports/${r.id}/resolve`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ status: nextStatus, resolution_note: `Marked ${nextStatus} by founder` }),
                            });
                            setMsg(`Report marked ${nextStatus}.`);
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Failed to resolve report');
                          }
                        }}
                      />
                    ))}
                  </View>
                ) : null}
              </DestPanel>
              );
            })
          )}
        </>
      ) : null}

      {tab === 'Institutions' ? (
        <>
          <DestChipRow
            theme="observatory"
            options={['pending', 'approved', 'rejected', 'all'] as const}
            value={instFilter}
            onSelect={(v) => setInstFilter(v as 'pending' | 'approved' | 'rejected' | 'all')}
          />
          <DestInput
            theme="observatory"
            label="Review Note (for approve / reject)"
            value={instReviewNote}
            onChangeText={setInstReviewNote}
            placeholder="Optional note stored with decision & audit trail"
          />
          {instApps.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted, fontSize: 13.5 }}>
                No institution onboarding applications in this filter.
              </Text>
            </DestPanel>
          ) : (
            instApps.map((a) => {
              const highlighted = highlightId === a.id;
              return (
                <DestPanel
                  key={a.id}
                  theme="observatory"
                  style={highlighted ? { borderColor: t.accent, borderWidth: 2 } : undefined}
                >
                  <View style={styles.rowBetween}>
                    <Text style={{ color: t.text, fontWeight: '800', fontSize: 15.5, flex: 1 }}>
                      {a.institution_name} ({a.college_slug})
                    </Text>
                    <DestBadge
                      theme="observatory"
                      label={a.status.toUpperCase()}
                      tone={a.status === 'approved' ? 'success' : a.status === 'rejected' ? 'danger' : 'accent'}
                    />
                  </View>
                  <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                    {a.city}
                    {a.state_region ? `, ${a.state_region}` : ''}, {a.country} · {a.timezone}
                    {a.website_url ? ` · ${a.website_url}` : ''}
                  </Text>
                  {a.existing_college_id ? (
                    <DestBadge theme="observatory" label="Matches existing college record" tone="accent" />
                  ) : null}
                  <Text style={{ color: t.text, fontSize: 12.5 }}>
                    Domains: {a.official_domains.map((d) => `@${d.domain} (${d.allowed_role})`).join(', ')}
                  </Text>
                  <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                    Applicant: {a.applicant_title ? `${a.applicant_title} ` : ''}
                    {a.applicant_name} ({a.applicant_email}) · {a.applicant_designation}
                    {a.applicant_designation_other_text ? ` (${a.applicant_designation_other_text})` : ''} ·{' '}
                    {a.applicant_department} · Emp ID: {a.applicant_employee_id}
                    {a.applicant_phone ? ` · ${a.applicant_phone}` : ''}
                  </Text>
                  {a.student_email_format || a.faculty_email_format || a.student_reg_regex || a.faculty_emp_regex ? (
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      {a.student_email_format ? `Student email: ${a.student_email_format}\n` : ''}
                      {a.faculty_email_format ? `Faculty email: ${a.faculty_email_format}\n` : ''}
                      {a.student_reg_regex ? `Student Reg Regex: ${a.student_reg_regex}\n` : ''}
                      {a.faculty_emp_regex ? `Faculty Emp Regex: ${a.faculty_emp_regex}` : ''}
                    </Text>
                  ) : null}
                  {a.departments.length > 0 || a.designations.length > 0 ? (
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      {a.departments.length > 0 ? `Departments: ${a.departments.join(', ')}\n` : ''}
                      {a.designations.length > 0 ? `Designations: ${a.designations.join(', ')}` : ''}
                    </Text>
                  ) : null}
                  {a.applicant_note ? (
                    <Text style={{ color: t.text, fontSize: 12.5 }}>Applicant note: {a.applicant_note}</Text>
                  ) : null}
                  <Text style={{ color: t.accent, fontWeight: '700', fontSize: 12.5 }}>
                    Supporting Documents ({a.documents.length})
                  </Text>
                  {a.documents.map((doc) => {
                    const previewUri = instDocPreviews[doc.id];
                    return (
                      <View
                        key={doc.id}
                        style={[styles.snapBox, { borderColor: t.border, backgroundColor: t.surfaceAlt, gap: 6 }]}
                      >
                        <Text style={{ color: t.text, fontSize: 12.5, fontWeight: '700' }}>
                          {doc.original_filename} · {doc.doc_kind} · {Math.ceil(doc.byte_size / 1024)} KB
                        </Text>
                        <DestButton
                          theme="observatory"
                          title={doc.content_type.startsWith('image/') ? 'View Image (Audited)' : 'Open PDF (Audited)'}
                          variant="secondary"
                          onPress={async () => {
                            if (!accessToken) return;
                            setError(null);
                            try {
                              const docPath = `/institutions/founder/applications/${a.id}/documents/${doc.id}`;
                              if (doc.content_type.startsWith('image/')) {
                                const dataUrl = await fetchAuthorizedImageDataUrl(docPath, accessToken);
                                setInstDocPreviews((prev) => ({ ...prev, [doc.id]: dataUrl }));
                              } else {
                                const safeName = doc.original_filename.replace(/[^A-Za-z0-9._-]/g, '_');
                                const dest = `${FileSystem.cacheDirectory || ''}${doc.id}_${safeName}`;
                                const dl = await FileSystem.downloadAsync(`${API_BASE_URL}${docPath}`, dest, {
                                  headers: { Authorization: `Bearer ${accessToken}` },
                                });
                                if (dl.status !== 200) throw new Error(`Download failed (${dl.status})`);
                                if (await Sharing.isAvailableAsync()) {
                                  await Sharing.shareAsync(dl.uri, { mimeType: doc.content_type });
                                } else {
                                  setMsg(`Downloaded ${doc.original_filename}.`);
                                }
                              }
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to view document');
                            }
                          }}
                        />
                        {previewUri ? (
                          <Image
                            source={{ uri: previewUri }}
                            style={{ width: '100%', height: 220, borderRadius: 10, backgroundColor: '#111' }}
                            resizeMode="contain"
                          />
                        ) : null}
                      </View>
                    );
                  })}
                  {a.review_note ? (
                    <Text style={{ color: t.textMuted, fontSize: 12.5 }}>Review note: {a.review_note}</Text>
                  ) : null}
                  {a.status === 'pending' ? (
                    <View style={{ gap: 8 }}>
                      <DestButton
                        theme="observatory"
                        title="Approve Institution & Appoint Primary Admin"
                        loading={instBusyId === a.id}
                        onPress={async () => {
                          if (!accessToken) return;
                          setInstBusyId(a.id);
                          setError(null);
                          setMsg(null);
                          try {
                            await apiRequest(`/institutions/founder/applications/${a.id}/decision`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ decision: 'approved', review_note: instReviewNote.trim() || null }),
                            });
                            setMsg(`Approved ${a.institution_name} and appointed ${a.applicant_email} as Primary College Admin.`);
                            setInstReviewNote('');
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Approval failed');
                          } finally {
                            setInstBusyId(null);
                          }
                        }}
                      />
                      <DestButton
                        theme="observatory"
                        title="Reject Application"
                        variant="danger"
                        loading={instBusyId === a.id}
                        onPress={async () => {
                          if (!accessToken) return;
                          setInstBusyId(a.id);
                          setError(null);
                          setMsg(null);
                          try {
                            await apiRequest(`/institutions/founder/applications/${a.id}/decision`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ decision: 'rejected', review_note: instReviewNote.trim() || null }),
                            });
                            setMsg(`Rejected application for ${a.institution_name}. Audit history preserved.`);
                            setInstReviewNote('');
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Rejection failed');
                          } finally {
                            setInstBusyId(null);
                          }
                        }}
                      />
                    </View>
                  ) : null}
                </DestPanel>
              );
            })
          )}
        </>
      ) : null}

      {tab === 'Domains' ? (
        <>
          <DestPanel theme="observatory">
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT, fontSize: 16 }}>
              Add Approved College Domain
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
              Controls which official college email domains are allowed to register on CampusLine.
              Personal domains (e.g. gmail.com) are blocked. Disabling a domain stops new signups
              for that domain immediately.
            </Text>
            <DestInput theme="observatory" label="College Name" value={newCollegeName} onChangeText={setNewCollegeName} />
            <DestInput theme="observatory" label="Slug" value={newCollegeSlug} onChangeText={setNewCollegeSlug} autoCapitalize="none" />
            <DestInput theme="observatory" label="Email Domain" value={newDomain} onChangeText={setNewDomain} autoCapitalize="none" placeholder="college.edu.in" />
            <DestButton theme="observatory" title="Add Domain" onPress={addDomain} />
          </DestPanel>
          {domains.map((d) => (
            <DestPanel key={d.id} theme="observatory">
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '800', fontSize: 15 }}>@{d.domain}</Text>
                <DestBadge theme="observatory" label={d.is_active ? 'Active' : 'Disabled'} tone={d.is_active ? 'success' : 'danger'} />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                {d.college_name} · {d.college_timezone}
              </Text>
              <DestButton
                theme="observatory"
                title={d.is_active ? 'Disable Domain' : 'Enable Domain'}
                variant={d.is_active ? 'danger' : 'secondary'}
                onPress={async () => {
                  if (!accessToken) return;
                  try {
                    await apiRequest(`/founder/domains/${d.id}`, {
                      method: 'PATCH',
                      token: accessToken,
                      body: JSON.stringify({ is_active: !d.is_active }),
                    });
                    setMsg(`Domain @${d.domain} ${!d.is_active ? 'enabled' : 'disabled'}.`);
                    await loadTab();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Domain update failed');
                  }
                }}
              />
            </DestPanel>
          ))}
        </>
      ) : null}

      {tab === 'College Admins' ? (
        <>
          <DestPanel theme="observatory">
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT, fontSize: 16 }}>
              College Verification Administrators
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
              Only platform founders may appoint or replace a college&apos;s Primary College
              Administrator. Replacing a primary admin automatically transitions the prior primary
              back to a regular faculty account.
            </Text>
          </DestPanel>

          {/* Primary College Administrator Appointment & Replacement */}
          <DestPanel theme="observatory">
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT, fontSize: 15.5 }}>
              Primary College Administrators ({collegePrimaries.length})
            </Text>
            {collegePrimaries.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No colleges registered yet.</Text>
            ) : (
              collegePrimaries.map((col) => {
                const selected = replaceCollegeId === col.college_id;
                return (
                  <View
                    key={col.college_id}
                    style={[
                      styles.snapBox,
                      {
                        borderColor: selected ? t.accent : t.border,
                        backgroundColor: t.surfaceAlt,
                        gap: 6,
                      },
                    ]}
                  >
                    <View style={styles.rowBetween}>
                      <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
                        {col.college_name} ({col.college_slug})
                      </Text>
                      <DestBadge
                        theme="observatory"
                        label={
                          col.verification_suspended
                            ? 'SUSPENDED'
                            : col.is_active
                            ? 'ACTIVE'
                            : 'INACTIVE'
                        }
                        tone={col.verification_suspended || !col.is_active ? 'danger' : 'success'}
                      />
                    </View>
                    {col.primary_admin ? (
                      <Text style={{ color: t.text, fontSize: 12.5 }}>
                        Primary: <Text style={{ fontWeight: '800' }}>{col.primary_admin.name}</Text> (
                        {col.primary_admin.email}) · since{' '}
                        {formatTimestampInCollegeTz(col.primary_admin.since, null)}
                      </Text>
                    ) : (
                      <Text style={{ color: t.danger, fontSize: 12.5, fontWeight: '700' }}>
                        No Primary College Administrator appointed yet.
                      </Text>
                    )}
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>
                      Active additional admins: {col.additional_admins.length}
                      {col.additional_admins.length > 0
                        ? ` (${col.additional_admins.map((a) => a.name).join(', ')})`
                        : ''}
                    </Text>
                    <View style={styles.btnRow}>
                      <DestButton
                        theme="observatory"
                        title={
                          selected
                            ? 'Cancel Selection'
                            : col.primary_admin
                            ? 'Replace Primary Admin'
                            : 'Appoint Primary Admin'
                        }
                        variant={selected ? 'secondary' : 'primary'}
                        onPress={() => {
                          if (selected) {
                            setReplaceCollegeId(null);
                            setReplaceTargetUserId('');
                            setReplaceReason('');
                            setReplaceCandidates([]);
                          } else {
                            setReplaceCollegeId(col.college_id);
                            setReplaceTargetUserId('');
                            setReplaceReason('');
                            setReplaceCandidates([]);
                          }
                        }}
                      />
                      <DestButton
                        theme="observatory"
                        title={col.verification_suspended ? 'Resume Verification' : 'Suspend Verification'}
                        variant={col.verification_suspended ? 'secondary' : 'danger'}
                        onPress={async () => {
                          if (!accessToken) return;
                          try {
                            await apiRequest(`/founder/colleges/${col.college_id}/verification-suspended`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({
                                suspended: !col.verification_suspended,
                                reason: 'Founder oversight toggle',
                              }),
                            });
                            setMsg(`College verification ${!col.verification_suspended ? 'suspended' : 'resumed'}.`);
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Toggle failed');
                          }
                        }}
                      />
                    </View>

                    {selected ? (
                      <View style={{ gap: 8, marginTop: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.border }}>
                        <Text style={{ color: t.accent, fontSize: 12.5, fontWeight: '700' }}>
                          {col.primary_admin
                            ? `Replacing ${col.primary_admin.name} — old primary returns to faculty role.`
                            : `Appointing initial Primary College Administrator for ${col.college_name}.`}
                        </Text>
                        <View style={styles.btnRow}>
                          <View style={{ flex: 1 }}>
                            <DestInput
                              theme="observatory"
                              label="Search Active Faculty"
                              value={replaceCandidateQuery}
                              onChangeText={setReplaceCandidateQuery}
                              placeholder="Name or email"
                            />
                          </View>
                        </View>
                        <DestButton
                          theme="observatory"
                          title="Find Faculty Candidates"
                          variant="secondary"
                          onPress={async () => {
                            if (!accessToken) return;
                            try {
                              const [facs, adms] = await Promise.all([
                                apiRequest<UserRow[]>(
                                  `/founder/users?q=${encodeURIComponent(replaceCandidateQuery)}&role=faculty&status_filter=active`,
                                  { token: accessToken }
                                ),
                                apiRequest<UserRow[]>(
                                  `/founder/users?q=${encodeURIComponent(replaceCandidateQuery)}&role=college_admin&status_filter=active`,
                                  { token: accessToken }
                                ),
                              ]);
                              const merged = [...facs, ...adms].filter(
                                (u) => u.id !== col.primary_admin?.user_id
                              );
                              setReplaceCandidates(merged);
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Could not search faculty.');
                            }
                          }}
                        />
                        {replaceCandidates.map((cand) => (
                          <Pressable
                            key={cand.id}
                            onPress={() => setReplaceTargetUserId(cand.id)}
                            style={[
                              styles.snapBox,
                              {
                                borderColor: replaceTargetUserId === cand.id ? t.accent : t.border,
                                backgroundColor: t.surface,
                              },
                            ]}
                          >
                            <Text style={{ color: t.text, fontWeight: '700' }}>
                              {cand.name} ({cand.role})
                            </Text>
                            <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{cand.email}</Text>
                          </Pressable>
                        ))}
                        <DestInput
                          theme="observatory"
                          label="Selected Faculty User UUID"
                          value={replaceTargetUserId}
                          onChangeText={setReplaceTargetUserId}
                          autoCapitalize="none"
                          placeholder="00000000-0000-..."
                        />
                        <DestInput
                          theme="observatory"
                          label="Audit Reason (optional)"
                          value={replaceReason}
                          onChangeText={setReplaceReason}
                          placeholder="e.g., Leadership rotation"
                        />
                        <DestButton
                          theme="observatory"
                          title={
                            col.primary_admin
                              ? 'Confirm Primary Admin Replacement'
                              : 'Confirm Primary Admin Appointment'
                          }
                          variant="danger"
                          loading={appointingPrimary}
                          disabled={appointingPrimary}
                          onPress={async () => {
                            if (!accessToken || !replaceTargetUserId.trim()) {
                              setError('Select or enter an active faculty user UUID.');
                              return;
                            }
                            setAppointingPrimary(true);
                            setError(null);
                            setMsg(null);
                            try {
                              await apiRequest(`/founder/colleges/${col.college_id}/primary-admin`, {
                                method: 'POST',
                                token: accessToken,
                                body: JSON.stringify({
                                  user_id: replaceTargetUserId.trim(),
                                  reason: replaceReason.trim() || 'Appointed by platform founder',
                                }),
                              });
                              setMsg(`Updated Primary College Administrator for ${col.college_name}.`);
                              setReplaceCollegeId(null);
                              setReplaceTargetUserId('');
                              setReplaceReason('');
                              setReplaceCandidates([]);
                              await loadTab();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Primary admin update failed.');
                            } finally {
                              setAppointingPrimary(false);
                            }
                          }}
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </DestPanel>
          {highlightId && !loading && collegeAdminReqs.length > 0 && !collegeAdminReqs.some((req) => req.id === highlightId) ? (
            <DestBanner theme="observatory" tone="error" text="The linked college admin request could not be found." />
          ) : null}
          {collegeAdminReqs.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted }}>No college administrator requests yet.</Text>
            </DestPanel>
          ) : (
            collegeAdminReqs.map((req) => (
              <DestPanel key={req.id} theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={{ color: req.id === highlightId ? t.accent : t.text, fontWeight: '800', flex: 1 }}>
                    {req.id === highlightId ? '★ ' : ''}
                    {req.user_name} ({req.college_name})
                  </Text>
                  <DestBadge
                    theme="observatory"
                    label={req.status.toUpperCase()}
                    tone={req.status === 'approved' ? 'success' : req.status === 'rejected' ? 'danger' : 'secondary'}
                  />
                </View>
                <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{req.user_email}</Text>
                {req.reason ? <Text style={{ color: t.text, fontSize: 13 }}>{req.reason}</Text> : null}
                <View style={styles.btnRow}>
                  {req.status === 'pending' ? (
                    <>
                      <DestButton
                        theme="observatory"
                        title="Approve"
                        onPress={async () => {
                          if (!accessToken) return;
                          try {
                            await apiRequest(`/founder/college-admin-requests/${req.id}/decision`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ decision: 'approved', review_note: 'Approved by founder' }),
                            });
                            setMsg(`Approved ${req.user_name} as college admin.`);
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Approval failed');
                          }
                        }}
                      />
                      <DestButton
                        theme="observatory"
                        title="Reject"
                        variant="danger"
                        onPress={async () => {
                          if (!accessToken) return;
                          try {
                            await apiRequest(`/founder/college-admin-requests/${req.id}/decision`, {
                              method: 'POST',
                              token: accessToken,
                              body: JSON.stringify({ decision: 'rejected', review_note: 'Rejected by founder' }),
                            });
                            setMsg(`Rejected ${req.user_name}'s request.`);
                            await loadTab();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Rejection failed');
                          }
                        }}
                      />
                    </>
                  ) : req.status === 'approved' ? (
                    <DestButton
                      theme="observatory"
                      title="Revoke Admin"
                      variant="danger"
                      onPress={async () => {
                        if (!accessToken) return;
                        try {
                          await apiRequest(`/founder/college-admins/${req.user_id}/revoke`, {
                            method: 'POST',
                            token: accessToken,
                            body: JSON.stringify({ suspended: false, reason: 'Revoked by founder' }),
                          });
                          setMsg(`Revoked college admin access for ${req.user_name}.`);
                          await loadTab();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Revocation failed');
                        }
                      }}
                    />
                  ) : null}
                  <DestButton
                    theme="observatory"
                    title={req.verification_suspended ? 'Resume Verification' : 'Suspend Verification'}
                    variant={req.verification_suspended ? 'secondary' : 'danger'}
                    onPress={async () => {
                      if (!accessToken) return;
                      try {
                        await apiRequest(`/founder/colleges/${req.college_id}/verification-suspended`, {
                          method: 'POST',
                          token: accessToken,
                          body: JSON.stringify({ suspended: !req.verification_suspended, reason: 'Founder oversight toggle' }),
                        });
                        setMsg(`College verification ${!req.verification_suspended ? 'suspended' : 'resumed'}.`);
                        await loadTab();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Toggle failed');
                      }
                    }}
                  />
                </View>
              </DestPanel>
            ))
          )}
        </>
      ) : null}

      {tab === 'Users' ? (
        <>
          <DestPanel theme="observatory">
            <DestInput theme="observatory" label="Search all students & faculty" value={userSearch} onChangeText={setUserSearch} />
            <DestChipRow
              theme="observatory"
              options={['all', 'student', 'faculty', 'college_admin', 'founder']}
              value={roleFilter}
              onSelect={(v) => setRoleFilter(v as typeof roleFilter)}
            />
            <DestChipRow
              theme="observatory"
              options={['all', 'active', 'pending_id', 'disabled', 'graduated']}
              value={userStatusFilter}
              onSelect={(v) => setUserStatusFilter(v as typeof userStatusFilter)}
            />
            <DestButton theme="observatory" title="Search" variant="secondary" onPress={loadTab} />
          </DestPanel>
          {users.map((u) => (
            <DestPanel key={u.id} theme="observatory">
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
                  {u.name} · {u.role}
                </Text>
                <DestBadge theme="observatory" label={u.status} tone={u.status === 'active' ? 'success' : 'danger'} />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{u.email}</Text>
              {u.role !== 'founder' ? (
                <DestButton
                  theme="observatory"
                  title={u.status === 'disabled' ? 'Restore Account' : 'Disable Account'}
                  variant={u.status === 'disabled' ? 'primary' : 'danger'}
                  onPress={() => toggleUser(u)}
                />
              ) : null}
            </DestPanel>
          ))}
        </>
      ) : null}

      {tab === 'Notifications' ? (
        <DestPanel theme="observatory">
          <View style={styles.rowBetween}>
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT, fontSize: 16, flex: 1 }}>
              Founder Alerts ({notifications.length}{unreadCount > 0 ? ` · ${unreadCount} unread` : ''})
            </Text>
            {unreadCount > 0 ? (
              <DestButton
                theme="observatory"
                title="Mark All Read"
                variant="secondary"
                loading={markingAll}
                disabled={markingAll}
                onPress={() => void markAllFounderNotesRead()}
              />
            ) : null}
          </View>
          {notifications.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 13 }}>No founder alerts yet.</Text>
          ) : (
            notifications.map((n) => {
              const target = resolveNotificationTarget(n, user?.role);
              return (
                <View
                  key={n.id}
                  style={[
                    styles.snapBox,
                    {
                      borderColor: n.read_at ? t.border : t.accent,
                      backgroundColor: n.read_at ? t.surfaceAlt : 'rgba(217, 178, 95, 0.12)',
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => openFounderNote(n)}
                    accessibilityRole="button"
                    accessibilityLabel={target ? `${n.title}. ${target.label}` : n.title}
                    style={{ gap: 4 }}
                  >
                    <View style={styles.rowBetween}>
                      <Text style={{ color: t.text, fontWeight: n.read_at ? '600' : '800', fontSize: 14, flex: 1 }}>
                        {!n.read_at ? '● ' : ''}
                        {n.title}
                      </Text>
                      {!n.read_at ? <DestBadge theme="observatory" label="Unread" tone="accent" /> : null}
                    </View>
                    <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{n.body}</Text>
                    <Text style={{ color: t.textMuted, fontSize: 11 }}>
                      {n.category} · {formatTimestampInCollegeTz(n.created_at, user?.college?.timezone)}
                      {n.read_at ? ' · Read' : ''}
                      {target ? ` · Tap to ${target.label.toLowerCase()}` : ''}
                    </Text>
                  </Pressable>
                  {!n.read_at ? (
                    <View style={{ marginTop: 6, alignSelf: 'flex-start' }}>
                      <DestButton
                        theme="observatory"
                        title="Mark as Read"
                        variant="secondary"
                        loading={Boolean(readingIds[n.id])}
                        disabled={Boolean(readingIds[n.id])}
                        onPress={() => void markFounderNoteRead(n.id)}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </DestPanel>
      ) : null}

      {tab === 'Recovery' ? (
        <DestPanel theme="observatory">
          <Text style={{ color: t.accent, fontWeight: '800', fontSize: 16.5, fontFamily: SERIF_FONT }}>
            Emergency Coordinator Recovery
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 19 }}>
            Uses scoped Stage 2B founder recovery RLS for a single club ID only — for emergencies
            when a club&apos;s sole faculty coordinator leaves or is unavailable. Requires an audit
            reason, never permits arbitrary account takeover, and does not grant access to private
            applications, handovers, or student chats.
          </Text>
          <DestInput theme="observatory" label="Club UUID" value={recClubId} onChangeText={setRecClubId} autoCapitalize="none" placeholder="00000000-0000-..." />
          <DestInput theme="observatory" label="Replacement Active Faculty User UUID" value={recNewFacId} onChangeText={setRecNewFacId} autoCapitalize="none" placeholder="00000000-0000-..." />
          <DestInput theme="observatory" label="Existing Coordinator UUID to Remove (optional)" value={recRemoveFacId} onChangeText={setRecRemoveFacId} autoCapitalize="none" placeholder="Leave blank to add without removing" />
          <DestInput theme="observatory" label="Audit Reason (required)" value={recReason} onChangeText={setRecReason} placeholder="e.g., Coordinator departed campus" />
          <DestButton theme="observatory" title="Reassign Faculty Coordinator" variant="danger" onPress={() => void reassignCoordinator()} />
        </DestPanel>
      ) : null}

      {tab === 'Audit Log' && audit ? (
        <>
          <DestButton theme="observatory" title="Refresh Audit Logs" variant="secondary" onPress={() => void loadTab()} />
          <DestPanel theme="observatory">
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT }}>
              ID File Access Logs ({audit.id_file_access_logs.length})
            </Text>
            {audit.id_file_access_logs.slice(0, 15).map((x) => (
              <Text key={x.id} style={{ color: t.textMuted, fontSize: 12 }}>
                {x.created_at} · {x.reason}
              </Text>
            ))}
          </DestPanel>
          <DestPanel theme="observatory">
            <Text style={{ color: t.accent, fontWeight: '800', fontFamily: SERIF_FONT }}>
              System Audit Logs ({audit.audit_logs.length})
            </Text>
            {audit.audit_logs.slice(0, 25).map((a) => (
              <Text key={a.id} style={{ color: t.textMuted, fontSize: 12 }}>
                {a.created_at} · {a.action} ({a.entity_type})
              </Text>
            ))}
          </DestPanel>
        </>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  img: { width: 150, height: 110, borderRadius: 10, backgroundColor: '#111', borderWidth: 1, borderColor: '#D9B25F' },
  snapBox: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 },
});
