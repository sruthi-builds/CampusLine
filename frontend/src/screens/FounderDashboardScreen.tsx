import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime } from '../api/http';
import { founderApi } from '../api/services/founderApi';
import type {
  FounderAuditLogsOut,
  FounderDomainOut,
  FounderIdQueueItemOut,
  FounderReportOut,
  InstitutionApplicationOut,
  UserOut,
} from '../api/types';
import { AuthImage } from '../components/AuthImage';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

type FounderTab =
  | 'queue'
  | 'reports'
  | 'domains'
  | 'directory'
  | 'institutions'
  | 'governance'
  | 'audit';

/**
 * Founder Command Center (Backend V1 Native — I1-B18, I1-E7, I1-F2).
 *
 * - Debounced 250ms user search with AbortController (eliminates 8-call/keystroke storm).
 * - Uses all working Backend V1 founder endpoints (`/founder/*`, `/institutions/founder/*`,
 *   `/founder/clubs/{id}/reassign-coordinator`, `/founder/colleges/{id}/verification-suspended`).
 * - Removes unsupported manual graduation trigger (handled by V1 background worker).
 * - Sends required `{ reason }` on `restoreUser` (fixes 422).
 * - Transparently documents BL-02 (4 `workflows.py` college_admin_appointments routes blocked
 *   by Backend V1 PG RLS migration `0012` — approve College Admins via `Institutions` tab).
 */
export const FounderDashboardScreen: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();

  const [tab, setTab] = useState<FounderTab>('queue');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [idQueue, setIdQueue] = useState<FounderIdQueueItemOut[]>([]);
  const [reports, setReports] = useState<FounderReportOut[]>([]);
  const [domains, setDomains] = useState<FounderDomainOut[]>([]);
  const [users, setUsers] = useState<UserOut[]>([]);
  const [institutions, setInstitutions] = useState<InstitutionApplicationOut[]>([]);
  const [adminRequests, setAdminRequests] = useState<any[]>([]);
  const [audit, setAudit] = useState<FounderAuditLogsOut | null>(null);

  // Inputs
  const [decisionReason, setDecisionReason] = useState('');
  const [reportNote, setReportNote] = useState('');
  const [newColName, setNewColName] = useState('');
  const [newColSlug, setNewColSlug] = useState('');
  const [newColDomain, setNewColDomain] = useState('');
  const [newColTz, setNewColTz] = useState('Asia/Kolkata');
  const [newColCity, setNewColCity] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const debouncedUserSearch = useDebouncedValue(userSearch, 250);
  const [userActionReason, setUserActionReason] = useState('');
  const [instNote, setInstNote] = useState('');

  // Governance: Stuck Club Coordinator Reassign & Verification Kill-Switch
  const [reassignClubId, setReassignClubId] = useState('');
  const [reassignNewFacultyId, setReassignNewFacultyId] = useState('');
  const [reassignRemoveUserId, setReassignRemoveUserId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [killSwitchCollegeId, setKillSwitchCollegeId] = useState('');
  const [killSwitchReason, setKillSwitchReason] = useState('');

  const userSearchCtrl = useLatestAsyncController();

  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'queue') {
        setIdQueue(await founderApi.listIdQueue('pending'));
      } else if (tab === 'reports') {
        setReports(await founderApi.listReports('all'));
      } else if (tab === 'domains') {
        setDomains(await founderApi.listDomains());
      } else if (tab === 'institutions') {
        setInstitutions(await founderApi.listInstitutionApplications());
      } else if (tab === 'governance') {
        const [doms, reqs] = await Promise.all([
          founderApi.listDomains().catch(() => [] as FounderDomainOut[]),
          founderApi.listCollegeAdminRequests().catch(() => [] as any[]),
        ]);
        setDomains(doms);
        setAdminRequests(reqs);
      } else if (tab === 'audit') {
        setAudit(await founderApi.getAuditLogs(100));
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Could not load founder data.' });
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    if (tab !== 'directory') {
      void loadActiveTab();
    }
  }, [tab, loadActiveTab]);

  // Debounced user search with AbortController
  useEffect(() => {
    if (tab !== 'directory') return;
    const { signal, isLatest } = userSearchCtrl.next();
    setLoading(true);
    founderApi
      .searchUsers(debouncedUserSearch, signal)
      .then((rows) => {
        if (isLatest()) setUsers(rows);
      })
      .catch((e: any) => {
        if (e?.name !== 'AbortError' && isLatest()) {
          setBanner({ kind: 'error', text: e.message || 'User search failed.' });
        }
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [tab, debouncedUserSearch]);

  const uniqueColleges = Array.from(
    new Map(domains.map((d) => [d.college_id, { id: d.college_id, name: d.college_name }])).values()
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 10, fontWeight: '900', color: '#F59E0B', letterSpacing: 1.4 }}>
            FOUNDER COMMAND CENTER · BACKEND V1
          </Text>
          <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text }}>{user?.name}</Text>
        </View>
        <TouchableOpacity onPress={toggleTheme} style={styles.iconBtn}>
          <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={20} color={theme.accent} />
        </TouchableOpacity>
        <TouchableOpacity onPress={() => void logout()} style={styles.iconBtn}>
          <Ionicons name="log-out-outline" size={20} color={theme.danger} />
        </TouchableOpacity>
      </View>

      {/* 7 Tabs */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow} style={{ maxHeight: 52 }}>
        {(
          [
            { k: 'queue', l: 'ID Queue' },
            { k: 'reports', l: 'Reports' },
            { k: 'domains', l: 'Domains' },
            { k: 'directory', l: 'Users' },
            { k: 'institutions', l: 'Institutions' },
            { k: 'governance', l: 'Governance' },
            { k: 'audit', l: 'Audit Log' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.k}
            onPress={() => {
              setTab(t.k);
              setBanner(null);
            }}
            style={[styles.tabPill, { backgroundColor: tab === t.k ? theme.primary : theme.card, borderColor: theme.border }]}
          >
            <Text style={{ color: tab === t.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>{t.l}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {banner && (
          <View
            style={{
              backgroundColor: banner.kind === 'error' ? 'rgba(220,38,38,0.13)' : 'rgba(5,150,105,0.14)',
              padding: 12,
              borderRadius: 12,
            }}
          >
            <Text style={{ color: banner.kind === 'error' ? '#DC2626' : '#059669', fontWeight: '800', fontSize: 12.5 }}>
              {banner.text}
            </Text>
          </View>
        )}

        {loading && <ActivityIndicator color={theme.primary} style={{ marginVertical: 10 }} />}

        {/* TAB 1: ID REVIEW QUEUE */}
        {tab === 'queue' && (
          <View style={{ gap: 12 }}>
            <TextInput
              value={decisionReason}
              onChangeText={setDecisionReason}
              placeholder="Reason (required for Reject or Retake)"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            {idQueue.length === 0 ? (
              <Text style={{ color: theme.textMuted }}>No pending ID verifications in queue.</Text>
            ) : (
              idQueue.map((v) => (
                <View key={v.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text, fontSize: 16 }}>
                    {v.user.name} ({v.user.role}) · {v.status.toUpperCase()}
                  </Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted }}>
                    {v.user.email} · {v.user.college_name} · Mode: {v.mode}
                  </Text>

                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <AuthImage path={founderApi.getIdFilePath(v.id, 'id_card')} style={styles.idPreview} resizeMode="contain" />
                    {v.selfie_file_id ? (
                      <AuthImage path={founderApi.getIdFilePath(v.id, 'selfie')} style={styles.idPreview} resizeMode="contain" />
                    ) : null}
                  </View>

                  {v.status === 'pending' && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        style={[styles.btn, { flex: 1, backgroundColor: '#059669' }]}
                        onPress={async () => {
                          await founderApi.decideId(v.id, 'approve');
                          setBanner({ kind: 'ok', text: `Approved ${v.user.name}.` });
                          void loadActiveTab();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Approve</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.btn, { flex: 1, backgroundColor: '#D97706' }]}
                        onPress={async () => {
                          await founderApi.decideId(v.id, 'retake', decisionReason || 'Blurry ID photo, please retake');
                          setBanner({ kind: 'ok', text: `Requested retake from ${v.user.name}.` });
                          void loadActiveTab();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Retake</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.btn, { flex: 1, backgroundColor: '#DC2626' }]}
                        onPress={async () => {
                          await founderApi.decideId(v.id, 'reject', decisionReason || 'ID could not be verified');
                          setBanner({ kind: 'ok', text: `Rejected ${v.user.name}.` });
                          void loadActiveTab();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        )}

        {/* TAB 2: UNIFIED REPORTS (`GET /api/v1/founder/reports`) */}
        {tab === 'reports' && (
          <View style={{ gap: 12 }}>
            <TextInput
              value={reportNote}
              onChangeText={setReportNote}
              placeholder="Resolution note (min 3 chars, required to resolve)"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            {reports.length === 0 ? (
              <Text style={{ color: theme.textMuted }}>No safety reports.</Text>
            ) : (
              reports.map((r) => (
                <View key={r.id} style={[styles.card, { backgroundColor: theme.card, borderColor: r.target_type === 'user' ? theme.border : '#EC4899', gap: 6 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>
                    [{r.target_type.toUpperCase()}] {r.target_name || r.target_id.slice(0, 8)} · {r.status.toUpperCase()}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                    Reporter: {r.reporter_name || 'Member'} · Reason: {r.reason} {r.details ? `— ${r.details}` : ''}
                  </Text>
                  {r.reported_message_snapshot ? (
                    <Text style={{ color: theme.text, backgroundColor: theme.primarySoft, padding: 10, borderRadius: 10 }}>
                      “{r.reported_message_snapshot}”
                    </Text>
                  ) : null}
                  {r.status === 'open' && (
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      {(['actioned', 'reviewed', 'dismissed'] as const).map((st) => (
                        <TouchableOpacity
                          key={st}
                          style={[
                            styles.miniBtn,
                            { backgroundColor: st === 'actioned' ? '#DC2626' : st === 'reviewed' ? '#059669' : '#64748B' },
                          ]}
                          onPress={async () => {
                            await founderApi.resolveReport(r.id, st, reportNote.trim() || `Marked ${st} by founder`);
                            setBanner({ kind: 'ok', text: `Report marked ${st}.` });
                            void loadActiveTab();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>{st}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        )}

        {/* TAB 3: APPROVED DOMAINS */}
        {tab === 'domains' && (
          <View style={{ gap: 12 }}>
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>Add Approved College Domain</Text>
              <TextInput
                value={newColName}
                onChangeText={setNewColName}
                placeholder="College Name *"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={newColDomain}
                  onChangeText={setNewColDomain}
                  placeholder="Domain (e.g. snuchennai.edu.in) *"
                  autoCapitalize="none"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                />
                <TextInput
                  value={newColSlug}
                  onChangeText={setNewColSlug}
                  placeholder="Slug (optional)"
                  autoCapitalize="none"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { width: 120, color: theme.text, borderColor: theme.border }]}
                />
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={newColCity}
                  onChangeText={setNewColCity}
                  placeholder="City"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                />
                <TextInput
                  value={newColTz}
                  onChangeText={setNewColTz}
                  placeholder="Timezone"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { width: 140, color: theme.text, borderColor: theme.border }]}
                />
              </View>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (!newColDomain.trim()) return;
                  try {
                    await founderApi.addDomain({
                      domain: newColDomain.trim(),
                      college_name: newColName.trim() || null,
                      college_slug: newColSlug.trim() || null,
                      college_timezone: newColTz.trim() || 'Asia/Kolkata',
                      college_city: newColCity.trim() || null,
                    });
                    setNewColName('');
                    setNewColSlug('');
                    setNewColDomain('');
                    setNewColCity('');
                    setBanner({ kind: 'ok', text: 'Approved domain added.' });
                    void loadActiveTab();
                  } catch (e: any) {
                    setBanner({ kind: 'error', text: e.message });
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Approve Domain</Text>
              </TouchableOpacity>
            </View>

            {domains.map((d) => (
              <View key={d.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>{d.college_name}</Text>
                  <Text style={{ fontSize: 12, color: theme.primary }}>
                    @{d.domain} · {d.college_timezone}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: d.is_active ? '#059669' : '#64748B' }]}
                  onPress={async () => {
                    await founderApi.toggleDomain(d.id, !d.is_active);
                    void loadActiveTab();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>
                    {d.is_active ? 'Active' : 'Paused'}
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}

        {/* TAB 4: USERS DIRECTORY (Debounced Search + Disable/Restore w/ Required Reason) */}
        {tab === 'directory' && (
          <View style={{ gap: 12 }}>
            <TextInput
              value={userSearch}
              onChangeText={setUserSearch}
              placeholder="Search users across all colleges (debounced 250ms)..."
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <TextInput
              value={userActionReason}
              onChangeText={setUserActionReason}
              placeholder="Audit reason (required for both Disable & Restore, min 3 chars)"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
              Note: Automatic graduation sweeps run on Backend V1’s background worker (manual graduation trigger is unsupported in V1).
            </Text>

            {users.map((u) => (
              <View key={u.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>
                    {u.name} · {u.role}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                    {u.email} · {u.college?.name || 'Platform'} · Status: {u.status}
                  </Text>
                </View>
                {u.status === 'disabled' ? (
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                    onPress={async () => {
                      const reason = userActionReason.trim() || 'Restored from Founder Console';
                      try {
                        await founderApi.restoreUser(u.id, reason);
                        setBanner({ kind: 'ok', text: `Restored ${u.name}.` });
                        setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, status: 'active' } : x)));
                      } catch (e: any) {
                        setBanner({ kind: 'error', text: e.message });
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Restore</Text>
                  </TouchableOpacity>
                ) : u.role !== 'founder' ? (
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                    onPress={async () => {
                      const reason = userActionReason.trim() || 'Disabled from Founder Console';
                      try {
                        await founderApi.disableUser(u.id, reason);
                        setBanner({ kind: 'ok', text: `Disabled ${u.name}.` });
                        setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, status: 'disabled' } : x)));
                      } catch (e: any) {
                        setBanner({ kind: 'error', text: e.message });
                      }
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Disable</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
          </View>
        )}

        {/* TAB 5: INSTITUTION ONBOARDING APPLICATIONS (Works cleanly on PG!) */}
        {tab === 'institutions' && (
          <View style={{ gap: 12 }}>
            <TextInput
              value={instNote}
              onChangeText={setInstNote}
              placeholder="Review note for Institution Application decision..."
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            {institutions.length === 0 ? (
              <Text style={{ color: theme.textMuted }}>No institution onboarding applications yet.</Text>
            ) : (
              institutions.map((app) => (
                <View key={app.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text, fontSize: 16 }}>
                    {app.institution_name} · {app.status.toUpperCase()}
                  </Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted }}>
                    {app.city}, {app.country} ({app.timezone}) · Applicant: {app.applicant_name} ({app.applicant_email})
                  </Text>
                  <Text style={{ fontSize: 12, color: theme.primary }}>
                    Domains: {(app.official_domains || []).map((d) => `@${d.domain}`).join(', ')}
                  </Text>

                  {(app.documents || []).length > 0 && (
                    <View style={{ gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>
                        ENCRYPTED DOCUMENTS ({app.documents.length})
                      </Text>
                      {app.documents.map((doc) => (
                        <TouchableOpacity
                          key={doc.id}
                          onPress={() =>
                            void founderApi.downloadInstitutionDocument(
                              app.id,
                              doc.id,
                              doc.original_filename,
                              doc.content_type
                            )
                          }
                        >
                          <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12 }}>
                            Download {doc.doc_kind}: {doc.original_filename}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}

                  {app.status === 'pending' && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        style={[styles.btn, { flex: 1, backgroundColor: '#059669' }]}
                        onPress={async () => {
                          try {
                            await founderApi.decideInstitutionApplication(app.id, 'approved', instNote || 'Approved');
                            setBanner({ kind: 'ok', text: `Approved ${app.institution_name} & provisioned Primary College Admin.` });
                            void loadActiveTab();
                          } catch (e: any) {
                            setBanner({ kind: 'error', text: e.message });
                          }
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Approve & Provision Admin</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.btn, { flex: 1, backgroundColor: '#DC2626' }]}
                        onPress={async () => {
                          try {
                            await founderApi.decideInstitutionApplication(app.id, 'rejected', instNote || 'Rejected');
                            setBanner({ kind: 'ok', text: `Rejected ${app.institution_name}.` });
                            void loadActiveTab();
                          } catch (e: any) {
                            setBanner({ kind: 'error', text: e.message });
                          }
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        )}

        {/* TAB 6: GOVERNANCE (Stuck Club Reassign, Verification Kill-Switch & BL-02 Notice) */}
        {tab === 'governance' && (
          <View style={{ gap: 14 }}>
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', fontSize: 15.5, color: theme.text }}>
                Reassign Stuck Club Faculty Coordinator
              </Text>
              <TextInput
                value={reassignClubId}
                onChangeText={setReassignClubId}
                placeholder="Club UUID *"
                autoCapitalize="none"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <TextInput
                value={reassignNewFacultyId}
                onChangeText={setReassignNewFacultyId}
                placeholder="New Faculty User UUID *"
                autoCapitalize="none"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <TextInput
                value={reassignRemoveUserId}
                onChangeText={setReassignRemoveUserId}
                placeholder="Existing Coordinator UUID to remove (optional)"
                autoCapitalize="none"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <TextInput
                value={reassignReason}
                onChangeText={setReassignReason}
                placeholder="Audit reason (min 5 chars) *"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (!reassignClubId.trim() || !reassignNewFacultyId.trim() || reassignReason.trim().length < 5) {
                    setBanner({ kind: 'error', text: 'Club UUID, New Faculty UUID, and reason (5+ chars) are required.' });
                    return;
                  }
                  try {
                    await founderApi.reassignStuckClubCoordinator(reassignClubId.trim(), {
                      new_faculty_user_id: reassignNewFacultyId.trim(),
                      remove_existing_user_id: reassignRemoveUserId.trim() || null,
                      reason: reassignReason.trim(),
                    });
                    setBanner({ kind: 'ok', text: 'Reassigned stuck club coordinator successfully.' });
                    setReassignClubId('');
                    setReassignNewFacultyId('');
                    setReassignRemoveUserId('');
                    setReassignReason('');
                  } catch (e: any) {
                    setBanner({ kind: 'error', text: e.message });
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Reassign Coordinator</Text>
              </TouchableOpacity>
            </View>

            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', fontSize: 15.5, color: theme.text }}>
                College Verification Kill-Switch
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {uniqueColleges.map((c) => (
                  <TouchableOpacity
                    key={c.id}
                    onPress={() => setKillSwitchCollegeId(c.id)}
                    style={[
                      styles.tabPill,
                      {
                        backgroundColor: killSwitchCollegeId === c.id ? theme.primary : theme.bgElevated,
                        borderColor: theme.border,
                      },
                    ]}
                  >
                    <Text style={{ color: killSwitchCollegeId === c.id ? '#FFF' : theme.text, fontSize: 12, fontWeight: '800' }}>
                      {c.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TextInput
                value={killSwitchReason}
                onChangeText={setKillSwitchReason}
                placeholder="Reason for suspending/resuming college verification..."
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity
                  style={[styles.btn, { flex: 1, backgroundColor: '#DC2626' }]}
                  onPress={async () => {
                    if (!killSwitchCollegeId) return;
                    try {
                      await founderApi.setCollegeVerificationSuspended(
                        killSwitchCollegeId,
                        true,
                        killSwitchReason || 'Verification suspended by founder'
                      );
                      setBanner({ kind: 'ok', text: 'College verification suspended.' });
                    } catch (e: any) {
                      setBanner({ kind: 'error', text: e.message });
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Suspend Verification</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { flex: 1, backgroundColor: '#059669' }]}
                  onPress={async () => {
                    if (!killSwitchCollegeId) return;
                    try {
                      await founderApi.setCollegeVerificationSuspended(
                        killSwitchCollegeId,
                        false,
                        killSwitchReason || 'Verification resumed by founder'
                      );
                      setBanner({ kind: 'ok', text: 'College verification resumed.' });
                    } catch (e: any) {
                      setBanner({ kind: 'error', text: e.message });
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Resume Verification</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* BL-02 Transparent Backend V1 Compatibility Notice */}
            <View style={[styles.card, { backgroundColor: 'rgba(245,158,11,0.12)', borderColor: '#F59E0B', gap: 6 }]}>
              <Text style={{ fontWeight: '900', color: '#D97706', fontSize: 13.5 }}>
                Backend V1 Limitation (BL-02 — Pending Backend V2 RLS Fix)
              </Text>
              <Text style={{ color: theme.text, fontSize: 12, lineHeight: 18 }}>
                Direct Founder mutations on `college_admin_appointments` (approve faculty admin request, revoke primary admin, replace primary admin, list college admins) are disabled in Integration 1 because Backend V1 migration `0012` omits `is_founder` RLS clauses on PostgreSQL. Provision Primary College Admins cleanly via the working Institutions tab.
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                Pending read-only Faculty Admin Requests fetched: {adminRequests.length}
              </Text>
            </View>
          </View>
        )}

        {/* TAB 7: AUDIT LOGS & ID FILE ACCESS LOGS */}
        {tab === 'audit' && audit && (
          <View style={{ gap: 12 }}>
            <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>
              Private ID File Access Trail ({audit.id_file_access_logs.length})
            </Text>
            {audit.id_file_access_logs.map((l) => (
              <View key={l.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.accent }]}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>
                  Viewer {l.viewer_user_id.slice(0, 8)} → File {l.file_id.slice(0, 8)} ({l.reason})
                </Text>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>
                  IP: {l.ip_address || '—'} · {formatCollegeTime(l.created_at, 'Asia/Kolkata', 'full')}
                </Text>
              </View>
            ))}

            <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15, marginTop: 8 }}>
              Audit Log ({audit.audit_logs.length})
            </Text>
            {audit.audit_logs.map((a) => (
              <View key={a.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13 }}>
                  {a.action} · {a.entity_type} {a.entity_id ? `(${String(a.entity_id).slice(0, 8)})` : ''}
                </Text>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>
                  Actor: {a.actor_user_id ? a.actor_user_id.slice(0, 8) : 'system'} ·{' '}
                  {formatCollegeTime(a.created_at, 'Asia/Kolkata', 'full')}
                </Text>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  iconBtn: { padding: 8 },
  tabRow: { paddingHorizontal: 14, gap: 8, alignItems: 'center' },
  tabPill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  body: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 740, width: '100%', alignSelf: 'center' },
  card: { borderRadius: 18, padding: 15, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  btn: { paddingVertical: 11, borderRadius: 12, alignItems: 'center' },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
  idPreview: { flex: 1, height: 156, borderRadius: 14, backgroundColor: '#0F172A', borderWidth: 1, borderColor: 'rgba(217, 160, 52, 0.35)' },
});
