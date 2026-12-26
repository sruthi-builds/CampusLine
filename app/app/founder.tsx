import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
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
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

type Tab = 'ID Queue' | 'Reports' | 'Domains' | 'College Admins' | 'Users' | 'Recovery' | 'Audit Log';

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

interface IDQueueItem {
  id: string;
  status: string;
  auto_decision: string;
  liveness_prompt: string;
  liveness_confirmed: boolean;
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
  const { user, accessToken } = useAuth();
  const t = useDestination('observatory');
  const [tab, setTab] = useState<Tab>('ID Queue');
  const [loading, setLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [queue, setQueue] = useState<IDQueueItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [collegeAdminReqs, setCollegeAdminReqs] = useState<CollegeAdminReqItem[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [audit, setAudit] = useState<AuditResp | null>(null);

  const [previewMap, setPreviewMap] = useState<Record<string, { id?: string; selfie?: string }>>({});
  const [decisionReason, setDecisionReason] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [newCollegeName, setNewCollegeName] = useState('');
  const [newCollegeSlug, setNewCollegeSlug] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [idFilter, setIdFilter] = useState<'pending' | 'approved' | 'rejected' | 'retake' | 'all'>('pending');
  const [reportFilter, setReportFilter] = useState<'open' | 'reviewed' | 'dismissed' | 'actioned' | 'all'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'faculty_mgmt' | 'founder'>('all');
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
      } else if (tab === 'Reports') {
        const rows = await apiRequest<ReportItem[]>(`/founder/reports?status_filter=${reportFilter}`, { token: accessToken });
        setReports(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Domains') {
        const rows = await apiRequest<DomainItem[]>('/founder/domains', { token: accessToken });
        setDomains(Array.isArray(rows) ? rows : []);
      } else if (tab === 'College Admins') {
        const rows = await apiRequest<CollegeAdminReqItem[]>('/founder/college-admin-requests?status_filter=all', { token: accessToken });
        setCollegeAdminReqs(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Users') {
        const rows = await apiRequest<UserRow[]>(
          `/founder/users?q=${encodeURIComponent(userSearch)}&role=${roleFilter}&status_filter=${userStatusFilter}`,
          { token: accessToken }
        );
        setUsers(Array.isArray(rows) ? rows : []);
      } else if (tab === 'Audit Log') {
        setAudit(await apiRequest<AuditResp>('/founder/audit-logs?limit=100', { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }, [accessToken, idFilter, reportFilter, roleFilter, tab, user?.role, userSearch, userStatusFilter]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  useFocusEffect(
    useCallback(() => {
      void loadUnread();
    }, [loadUnread])
  );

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
        options={['ID Queue', 'Reports', 'Domains', 'College Admins', 'Users', 'Recovery', 'Audit Log']}
        value={tab}
        onSelect={(v) => setTab(v as Tab)}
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
          {queue.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted }}>No {idFilter} ID verifications.</Text>
            </DestPanel>
          ) : (
            queue.map((item) => (
              <DestPanel key={item.id} theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={{ color: t.text, fontWeight: '800', fontSize: 15, flex: 1 }}>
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
                  <DestButton theme="observatory" title="View Selfie" variant="secondary" onPress={() => viewEncrypted(item.id, 'selfie')} />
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
                  <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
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
              Approve authorized college representatives to configure their own college&apos;s ID
              rules, domains, and review queue. Founders retain emergency suspension oversight.
            </Text>
          </DestPanel>
          {collegeAdminReqs.length === 0 ? (
            <DestPanel theme="observatory">
              <Text style={{ color: t.textMuted }}>No college administrator requests yet.</Text>
            </DestPanel>
          ) : (
            collegeAdminReqs.map((req) => (
              <DestPanel key={req.id} theme="observatory">
                <View style={styles.rowBetween}>
                  <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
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
              options={['all', 'student', 'faculty_mgmt', 'founder']}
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
