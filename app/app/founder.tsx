import React, { useCallback, useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
import { Banner, Card, ChipRow, Field, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

type Tab = 'ID Queue' | 'Reports' | 'Domains' | 'Users' | 'Recovery' | 'Audit Log';

interface IDQueueItem {
  id: string;
  status: string;
  auto_decision: string;
  liveness_prompt: string;
  liveness_confirmed: boolean;
  checks: { flags?: string[]; id_blur_variance?: number; id_glare_ratio?: number };
  user: { id: string; name: string; email: string; role: string; college_name: string };
}

interface ReportItem {
  id: string;
  target_name: string | null;
  target_email: string | null;
  reporter_name: string | null;
  reason: string;
  details: string | null;
  reported_message_snapshot?: string | null;
  status: string;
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
  const { palette } = useTheme();
  const [tab, setTab] = useState<Tab>('ID Queue');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [queue, setQueue] = useState<IDQueueItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [domains, setDomains] = useState<DomainItem[]>([]);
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

  const loadTab = useCallback(async () => {
    if (!accessToken || user?.role !== 'founder') return;
    setError(null);
    try {
      if (tab === 'ID Queue') {
        setQueue(await apiRequest<IDQueueItem[]>(`/founder/id-queue?status_filter=${idFilter}`, { token: accessToken }));
      } else if (tab === 'Reports') {
        setReports(await apiRequest<ReportItem[]>(`/founder/reports?status_filter=${reportFilter}`, { token: accessToken }));
      } else if (tab === 'Domains') {
        setDomains(await apiRequest<DomainItem[]>('/founder/domains', { token: accessToken }));
      } else if (tab === 'Users') {
        setUsers(
          await apiRequest<UserRow[]>(
            `/founder/users?q=${encodeURIComponent(userSearch)}&role=${roleFilter}&status_filter=${userStatusFilter}`,
            { token: accessToken }
          )
        );
      } else if (tab === 'Audit Log') {
        setAudit(await apiRequest<AuditResp>('/founder/audit-logs?limit=100', { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
    }
  }, [accessToken, idFilter, reportFilter, roleFilter, tab, user?.role, userSearch, userStatusFilter]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  if (!user || user.role !== 'founder') {
    return (
      <Screen>
        <Banner text="Founder access only (enforced server-side)." tone="error" />
      </Screen>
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
    <Screen>
      <ChipRow
        options={['ID Queue', 'Reports', 'Domains', 'Users', 'Recovery', 'Audit Log']}
        value={tab}
        onSelect={(v) => setTab(v as Tab)}
      />
      {error ? <Banner text={error} tone="error" /> : null}
      {msg ? <Banner text={msg} tone="success" /> : null}

      {tab === 'ID Queue' ? (
        <>
          <ChipRow
            options={['pending', 'retake', 'approved', 'rejected', 'all']}
            value={idFilter}
            onSelect={(v) => setIdFilter(v as typeof idFilter)}
          />
          {queue.length === 0 ? (
            <Card><Text style={{ color: palette.textMuted }}>No {idFilter} ID verifications.</Text></Card>
          ) : (
            queue.map((item) => (
            <Card key={item.id}>
              <Text style={{ color: palette.text, fontWeight: '700', fontSize: 15 }}>
                {item.user.name} · {item.user.role}
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                {item.user.email} · {item.user.college_name} · Advisory: {item.auto_decision}
              </Text>
              {item.checks.flags?.length ? (
                <Text style={{ color: palette.warning, fontSize: 12 }}>
                  Flags: {item.checks.flags.join(', ')}
                </Text>
              ) : null}
              <View style={styles.btnRow}>
                <PrimaryButton title="View ID Card" variant="secondary" onPress={() => viewEncrypted(item.id, 'id_card')} />
                <PrimaryButton title="View Selfie" variant="secondary" onPress={() => viewEncrypted(item.id, 'selfie')} />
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
              <Field
                label="Reason (required for reject / retake)"
                value={decisionReason}
                onChangeText={setDecisionReason}
                placeholder="e.g., Card name illegible"
              />
              <View style={styles.btnRow}>
                <PrimaryButton title="Approve" onPress={() => decide(item.id, 'approve')} />
                <PrimaryButton title="Retake" variant="secondary" onPress={() => decide(item.id, 'retake')} />
                <PrimaryButton title="Reject" variant="danger" onPress={() => decide(item.id, 'reject')} />
              </View>
            </Card>
          ))
        )}
        </>
      ) : null}

      {tab === 'Reports' ? (
        <>
          <ChipRow
            options={['all', 'open', 'reviewed', 'actioned', 'dismissed']}
            value={reportFilter}
            onSelect={(v) => setReportFilter(v as typeof reportFilter)}
          />
          {reports.length === 0 ? (
            <Card><Text style={{ color: palette.textMuted }}>No account reports.</Text></Card>
          ) : (
            reports.map((r) => (
              <Card key={r.id}>
                <Text style={{ color: palette.text, fontWeight: '700' }}>
                  {r.target_name || r.target_email || 'Reported Target'} · [{r.status}]
                </Text>
                <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                  Reason: {r.reason}{r.details ? ` — ${r.details}` : ''}
                </Text>
                {r.reported_message_snapshot ? (
                  <Text style={{ color: palette.warning, fontSize: 12 }}>
                    Reported snapshot: &quot;{r.reported_message_snapshot}&quot;
                  </Text>
                ) : null}
                {r.status === 'open' ? (
                  <View style={styles.btnRow}>
                    {(['reviewed', 'actioned', 'dismissed'] as const).map((nextStatus) => (
                      <PrimaryButton
                        key={nextStatus}
                        title={nextStatus === 'reviewed' ? 'Mark Reviewed' : nextStatus === 'actioned' ? 'Mark Actioned' : 'Dismiss'}
                        variant={nextStatus === 'dismissed' ? 'secondary' : nextStatus === 'actioned' ? 'danger' : 'primary'}
                        onPress={async () => {
                          if (!accessToken) return;
                          await apiRequest(`/founder/reports/${r.id}/resolve`, {
                            method: 'POST',
                            token: accessToken,
                            body: JSON.stringify({ status: nextStatus, resolution_note: `Marked ${nextStatus} by founder` }),
                          });
                          setMsg(`Report marked ${nextStatus}.`);
                          await loadTab();
                        }}
                      />
                    ))}
                  </View>
                ) : null}
              </Card>
            ))
          )}
        </>
      ) : null}

      {tab === 'Domains' ? (
        <>
          <Card>
            <Text style={{ color: palette.text, fontWeight: '700' }}>Add Approved College Domain</Text>
            <Field label="College Name" value={newCollegeName} onChangeText={setNewCollegeName} />
            <Field label="Slug" value={newCollegeSlug} onChangeText={setNewCollegeSlug} autoCapitalize="none" />
            <Field label="Email Domain" value={newDomain} onChangeText={setNewDomain} autoCapitalize="none" placeholder="college.edu.in" />
            <PrimaryButton title="Add Domain" onPress={addDomain} />
          </Card>
          {domains.map((d) => (
            <Card key={d.id}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>@{d.domain}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                {d.college_name} · {d.college_timezone} · {d.is_active ? 'Active' : 'Disabled'}
              </Text>
              <PrimaryButton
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
            </Card>
          ))}
        </>
      ) : null}

      {tab === 'Users' ? (
        <>
          <Card>
            <Field label="Search all students & faculty" value={userSearch} onChangeText={setUserSearch} />
            <ChipRow
              options={['all', 'student', 'faculty_mgmt', 'founder']}
              value={roleFilter}
              onSelect={(v) => setRoleFilter(v as typeof roleFilter)}
            />
            <ChipRow
              options={['all', 'active', 'pending_id', 'disabled', 'graduated']}
              value={userStatusFilter}
              onSelect={(v) => setUserStatusFilter(v as typeof userStatusFilter)}
            />
            <PrimaryButton title="Search" variant="secondary" onPress={loadTab} />
          </Card>
          {users.map((u) => (
            <Card key={u.id}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>
                {u.name} · {u.role} [{u.status}]
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>{u.email}</Text>
              {u.role !== 'founder' ? (
                <PrimaryButton
                  title={u.status === 'disabled' ? 'Restore Account' : 'Disable Account'}
                  variant={u.status === 'disabled' ? 'primary' : 'danger'}
                  onPress={() => toggleUser(u)}
                />
              ) : null}
            </Card>
          ))}
        </>
      ) : null}

      {tab === 'Recovery' ? (
        <Card>
          <Text style={{ color: palette.text, fontWeight: '700', fontSize: 15 }}>
            Emergency Coordinator Recovery
          </Text>
          <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
            Uses scoped Stage 2B founder recovery RLS for a single club ID only. Does not grant
            access to private applications, handovers, or student chats.
          </Text>
          <Field label="Club UUID" value={recClubId} onChangeText={setRecClubId} autoCapitalize="none" placeholder="00000000-0000-..." />
          <Field label="Replacement Active Faculty User UUID" value={recNewFacId} onChangeText={setRecNewFacId} autoCapitalize="none" placeholder="00000000-0000-..." />
          <Field label="Existing Coordinator UUID to Remove (optional)" value={recRemoveFacId} onChangeText={setRecRemoveFacId} autoCapitalize="none" placeholder="Leave blank to add without removing" />
          <Field label="Audit Reason (required)" value={recReason} onChangeText={setRecReason} placeholder="e.g., Coordinator departed campus" />
          <PrimaryButton title="Reassign Faculty Coordinator" variant="danger" onPress={() => void reassignCoordinator()} />
        </Card>
      ) : null}

      {tab === 'Audit Log' && audit ? (
        <>
          <PrimaryButton title="Refresh Audit Logs" variant="secondary" onPress={() => void loadTab()} />
          <Card>
            <Text style={{ color: palette.text, fontWeight: '700' }}>
              ID File Access Logs ({audit.id_file_access_logs.length})
            </Text>
            {audit.id_file_access_logs.slice(0, 15).map((x) => (
              <Text key={x.id} style={{ color: palette.textMuted, fontSize: 12 }}>
                {x.created_at} · {x.reason}
              </Text>
            ))}
          </Card>
          <Card>
            <Text style={{ color: palette.text, fontWeight: '700' }}>
              System Audit Logs ({audit.audit_logs.length})
            </Text>
            {audit.audit_logs.slice(0, 25).map((a) => (
              <Text key={a.id} style={{ color: palette.textMuted, fontSize: 12 }}>
                {a.created_at} · {a.action} ({a.entity_type})
              </Text>
            ))}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  img: { width: 150, height: 110, borderRadius: 10, backgroundColor: '#111' },
});
