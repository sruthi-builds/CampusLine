import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, getUserTimezone } from '../api/http';
import { collegeAdminApi } from '../api/services/collegeAdminApi';
import { eventsApi } from '../api/services/eventsApi';
import type {
  AdminEventOverviewOut,
  AllowedDomainRole,
  CollegeAdminDomainOut,
  CollegeAdminFacultyOut,
  CollegeAdminStudentOut,
  CollegePolicyOut,
  CollegeReviewQueueItemOut,
} from '../api/types';
import { BulkImportPanel } from '../components/BulkImportPanel';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

type AdminTab = 'overview' | 'import' | 'people' | 'policy' | 'domains';

/**
 * Dedicated 2D Liquid Glass College Admin Workspace (I1-C2).
 * Replaces Student-only Wallet tab for `user.role === "college_admin"`.
 * Pure 2D UI (zero 3D overhead per product design decision §9).
 */
interface Props {
  onOpenEvent?: (eventId: string) => void;
}

export const CollegeAdminDashboardScreen: React.FC<Props> = ({ onOpenEvent }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = getUserTimezone(user);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Tab 1: Overview
  const [overview, setOverview] = useState<AdminEventOverviewOut[]>([]);

  // Tab 3: People (Students & Faculty)
  const [peopleKind, setPeopleKind] = useState<'students' | 'faculty'>('students');
  const [peopleSearch, setPeopleSearch] = useState('');
  const debouncedPeopleSearch = useDebouncedValue(peopleSearch, 250);
  const [studentStatusFilter, setStudentStatusFilter] = useState('all');
  const [students, setStudents] = useState<CollegeAdminStudentOut[]>([]);
  const [faculty, setFaculty] = useState<CollegeAdminFacultyOut[]>([]);
  const [actionReason, setActionReason] = useState('');
  const [gradYearTargetId, setGradYearTargetId] = useState<string | null>(null);
  const [gradYearDraft, setGradYearDraft] = useState('');
  const searchCtrl = useLatestAsyncController();

  // Tab 4: Policies & College ID Review Queue
  const [policy, setPolicy] = useState<CollegePolicyOut | null>(null);
  const [reviewQueue, setReviewQueue] = useState<CollegeReviewQueueItemOut[]>([]);
  const [reviewReason, setReviewReason] = useState('');

  // Tab 5: Domains
  const [domains, setDomains] = useState<CollegeAdminDomainOut[]>([]);
  const [newDomain, setNewDomain] = useState('');
  const [newDomainRole, setNewDomainRole] = useState<AllowedDomainRole>('both');

  const loadTab = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'overview') {
        const rows = await eventsApi.getAdminOverview();
        setOverview(rows);
      } else if (tab === 'policy') {
        const [pol, q] = await Promise.all([
          collegeAdminApi.getPolicy(),
          collegeAdminApi.listReviewQueue('pending'),
        ]);
        setPolicy(pol);
        setReviewQueue(q);
      } else if (tab === 'domains') {
        const d = await collegeAdminApi.listDomains();
        setDomains(d);
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Could not load admin workspace data.' });
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    if (tab !== 'people' && tab !== 'import') {
      void loadTab();
    }
  }, [tab, loadTab]);

  // Zero-lag debounced search for People tab
  useEffect(() => {
    if (tab !== 'people') return;
    const { signal, isLatest } = searchCtrl.next();
    setLoading(true);
    const task =
      peopleKind === 'students'
        ? collegeAdminApi
            .listStudents({ q: debouncedPeopleSearch, status_filter: studentStatusFilter }, signal)
            .then((rows) => {
              if (isLatest()) setStudents(rows);
            })
        : collegeAdminApi.listFaculty(debouncedPeopleSearch, signal).then((rows) => {
            if (isLatest()) setFaculty(rows);
          });

    task
      .catch((e: any) => {
        if (e?.name !== 'AbortError' && isLatest()) {
          setBanner({ kind: 'error', text: e.message || 'Search failed.' });
        }
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [tab, peopleKind, debouncedPeopleSearch, studentStatusFilter]);

  const totalConfirmed = overview.reduce((s, e) => s + e.confirmed_registrations, 0);
  const totalAttended = overview.reduce((s, e) => s + e.attended_count, 0);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
        <Text style={{ fontSize: 10.5, fontWeight: '900', color: theme.accent, letterSpacing: 1.3 }}>
          COLLEGE ADMIN WORKSPACE · {user?.college?.name?.toUpperCase() || 'INSTITUTION'}
        </Text>
        <Text style={{ fontSize: 24, fontWeight: '900', color: theme.text }}>Admin Console</Text>
      </View>

      {/* 5 Liquid Glass Workspace Tabs */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ maxHeight: 52 }}
        contentContainerStyle={styles.tabStrip}
      >
        {(
          [
            { k: 'overview', l: 'Overview' },
            { k: 'import', l: 'Bulk Import' },
            { k: 'people', l: 'People' },
            { k: 'policy', l: 'Policies & IDs' },
            { k: 'domains', l: 'Domains' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.k}
            onPress={() => {
              setTab(t.k);
              setBanner(null);
            }}
            style={[
              styles.tabPill,
              {
                backgroundColor: tab === t.k ? theme.primary : theme.card,
                borderColor: tab === t.k ? theme.primary : theme.border,
              },
            ]}
          >
            <Text style={{ color: tab === t.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
              {t.l}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {banner && (
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              backgroundColor: banner.kind === 'error' ? 'rgba(220,38,38,0.12)' : 'rgba(5,150,105,0.14)',
            }}
          >
            <Text style={{ color: banner.kind === 'error' ? '#DC2626' : '#059669', fontWeight: '800', fontSize: 12.5 }}>
              {banner.text}
            </Text>
          </View>
        )}

        {loading && <ActivityIndicator color={theme.primary} style={{ marginVertical: 10 }} />}

        {/* TAB 1: OVERVIEW (Count-Only Campus Events Analytics) */}
        {tab === 'overview' && (
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {[
                { l: 'Active Events', v: overview.length, c: '#0284C7' },
                { l: 'Confirmed', v: totalConfirmed, c: '#10B981' },
                { l: 'Attended', v: totalAttended, c: '#7C3AED' },
              ].map((k) => (
                <LiquidGlassCard key={k.l} isDark={theme.isDark} radius={18} style={{ flex: 1 }} contentStyle={{ padding: 14, alignItems: 'center' }}>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: k.c }}>{k.v}</Text>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>{k.l}</Text>
                </LiquidGlassCard>
              ))}
            </View>

            <Text style={[styles.secLabel, { color: theme.textMuted }]}>CAMPUS EVENTS OVERSIGHT (COUNT-ONLY)</Text>
            {overview.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 13 }}>No active campus events found.</Text>
            ) : (
              overview.map((e) => (
                <TouchableOpacity
                  key={e.id}
                  onPress={() => onOpenEvent?.(e.id)}
                  activeOpacity={0.8}
                  style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 4 }]}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15, flex: 1 }}>{e.title}</Text>
                    {onOpenEvent && <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />}
                  </View>
                  <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                    {e.club_name} · {e.venue} · {formatCollegeTime(e.start_at, tz)}
                  </Text>
                  <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12, marginTop: 2 }}>
                    Confirmed: {e.confirmed_registrations}/{e.capacity} · Attended: {e.attended_count}
                    {e.od_eligible ? ` · OD Marked: ${e.od_marked_count ?? 0}` : ''} · Waitlist: {e.waitlisted_registrations}
                  </Text>
                </TouchableOpacity>
              ))
            )}
          </View>
        )}

        {/* TAB 2: BULK IMPORT */}
        {tab === 'import' && <BulkImportPanel />}

        {/* TAB 3: PEOPLE (Students & Faculty Lifecycle) */}
        {tab === 'people' && (
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['students', 'faculty'] as const).map((k) => (
                <TouchableOpacity
                  key={k}
                  onPress={() => setPeopleKind(k)}
                  style={[
                    styles.tabPill,
                    {
                      flex: 1,
                      alignItems: 'center',
                      backgroundColor: peopleKind === k ? theme.accent : theme.card,
                      borderColor: theme.border,
                    },
                  ]}
                >
                  <Text style={{ color: peopleKind === k ? '#FFF' : theme.text, fontWeight: '800' }}>
                    {k === 'students' ? 'Students' : 'Faculty'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TextInput
              value={peopleSearch}
              onChangeText={setPeopleSearch}
              placeholder={`Search ${peopleKind} by name, email or ID...`}
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <TextInput
              value={actionReason}
              onChangeText={setActionReason}
              placeholder="Reason (required before Suspend / Deactivate, min 3 chars)"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />

            {peopleKind === 'students' ? (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {['all', 'active', 'pending_activation', 'pending_id', 'id_review', 'disabled', 'graduated'].map((st) => (
                    <TouchableOpacity
                      key={st}
                      onPress={() => setStudentStatusFilter(st)}
                      style={[
                        styles.chip,
                        { backgroundColor: studentStatusFilter === st ? theme.primary : theme.card, borderColor: theme.border },
                      ]}
                    >
                      <Text style={{ color: studentStatusFilter === st ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '700' }}>
                        {st}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>

                {students.map((s) => (
                  <View key={s.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontWeight: '900', color: theme.text }}>{s.name}</Text>
                      <Text style={{ fontSize: 11, fontWeight: '900', color: s.status === 'active' ? '#10B981' : '#F59E0B' }}>
                        {s.status.toUpperCase()}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      {s.email} · Reg: {s.reg_number || '—'} · {s.stream || '—'} · Grad: {s.grad_year || '—'}
                    </Text>

                    {gradYearTargetId === s.id ? (
                      <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                        <TextInput
                          value={gradYearDraft}
                          onChangeText={setGradYearDraft}
                          keyboardType="number-pad"
                          placeholder="Grad Year (2020-2045)"
                          style={[styles.input, { flex: 1, paddingVertical: 6, color: theme.text, borderColor: theme.border }]}
                        />
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                          onPress={async () => {
                            const yr = parseInt(gradYearDraft, 10);
                            if (!yr) return;
                            try {
                              await collegeAdminApi.updateStudentGradYear(s.id, yr, actionReason || 'Admin update');
                              setGradYearTargetId(null);
                              setBanner({ kind: 'ok', text: `Updated ${s.name}'s graduation year to ${yr}.` });
                              setStudents((prev) => prev.map((x) => (x.id === s.id ? { ...x, grad_year: yr } : x)));
                            } catch (e: any) {
                              setBanner({ kind: 'error', text: e.message });
                            }
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Save</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                          onPress={() => {
                            setGradYearTargetId(s.id);
                            setGradYearDraft(String(s.grad_year || 2028));
                          }}
                        >
                          <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11.5 }}>Edit Grad Year</Text>
                        </TouchableOpacity>

                        {/* Hide Suspend on `graduated` students per Backend V1 safeguard */}
                        {s.status !== 'disabled' && s.status !== 'graduated' && (
                          <TouchableOpacity
                            style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                            onPress={async () => {
                              if (actionReason.trim().length < 3) {
                                setBanner({ kind: 'error', text: 'Enter a suspension reason (min 3 chars) above.' });
                                return;
                              }
                              try {
                                await collegeAdminApi.suspendStudent(s.id, actionReason.trim());
                                setBanner({ kind: 'ok', text: `Suspended ${s.name}.` });
                                setStudents((prev) => prev.map((x) => (x.id === s.id ? { ...x, status: 'disabled' } : x)));
                              } catch (e: any) {
                                setBanner({ kind: 'error', text: e.message });
                              }
                            }}
                          >
                            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Suspend</Text>
                          </TouchableOpacity>
                        )}

                        {s.status === 'disabled' && (
                          <TouchableOpacity
                            style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                            onPress={async () => {
                              try {
                                await collegeAdminApi.restoreStudent(s.id);
                                setBanner({ kind: 'ok', text: `Restored ${s.name}.` });
                                setStudents((prev) => prev.map((x) => (x.id === s.id ? { ...x, status: 'active' } : x)));
                              } catch (e: any) {
                                setBanner({ kind: 'error', text: e.message });
                              }
                            }}
                          >
                            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Restore</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>
                ))}
              </>
            ) : (
              faculty.map((f) => (
                <View key={f.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '900', color: theme.text }}>{f.name}</Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      {f.email} · {f.status}
                    </Text>
                  </View>
                  {f.status !== 'disabled' && f.id !== user?.id && (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                      onPress={async () => {
                        if (actionReason.trim().length < 3) {
                          setBanner({ kind: 'error', text: 'Enter a deactivation reason (min 3 chars) above.' });
                          return;
                        }
                        try {
                          await collegeAdminApi.deactivateFaculty(f.id, actionReason.trim());
                          setBanner({ kind: 'ok', text: `Deactivated ${f.name}.` });
                          setFaculty((prev) => prev.map((x) => (x.id === f.id ? { ...x, status: 'disabled' } : x)));
                        } catch (e: any) {
                          setBanner({ kind: 'error', text: e.message });
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Deactivate</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))
            )}
          </View>
        )}

        {/* TAB 4: VERIFICATION POLICY & COLLEGE ID REVIEW QUEUE */}
        {tab === 'policy' && (
          <View style={{ gap: 14 }}>
            {policy && (
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                  College Verification Policy
                </Text>
                <TextInput
                  value={policy.student_reg_regex || ''}
                  onChangeText={(v) => setPolicy({ ...policy, student_reg_regex: v || null })}
                  placeholder="Student Reg Number Regex (optional)"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="none"
                  style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={policy.student_id_prefix || ''}
                    onChangeText={(v) => setPolicy({ ...policy, student_id_prefix: v || null })}
                    placeholder="Student ID Prefix"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                  />
                  <TextInput
                    value={policy.faculty_id_prefix || ''}
                    onChangeText={(v) => setPolicy({ ...policy, faculty_id_prefix: v || null })}
                    placeholder="Faculty ID Prefix"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                  />
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={policy.eligible_grad_year_min ? String(policy.eligible_grad_year_min) : ''}
                    onChangeText={(v) =>
                      setPolicy({ ...policy, eligible_grad_year_min: v ? parseInt(v, 10) || null : null })
                    }
                    placeholder="Min Grad Year"
                    keyboardType="number-pad"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                  />
                  <TextInput
                    value={policy.eligible_grad_year_max ? String(policy.eligible_grad_year_max) : ''}
                    onChangeText={(v) =>
                      setPolicy({ ...policy, eligible_grad_year_max: v ? parseInt(v, 10) || null : null })
                    }
                    placeholder="Max Grad Year"
                    keyboardType="number-pad"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                  />
                </View>
                <View style={styles.switchRow}>
                  <Text style={{ color: theme.text, fontWeight: '700', flex: 1 }}>Require ID Check on Self-Reg</Text>
                  <Switch
                    value={policy.require_id_verification_self_reg}
                    onValueChange={(v) => setPolicy({ ...policy, require_id_verification_self_reg: v })}
                  />
                </View>
                <View style={styles.switchRow}>
                  <Text style={{ color: theme.text, fontWeight: '700', flex: 1 }}>Require ID Check on Bulk Import</Text>
                  <Switch
                    value={policy.require_id_verification_bulk}
                    onValueChange={(v) => setPolicy({ ...policy, require_id_verification_bulk: v })}
                  />
                </View>
                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                  onPress={async () => {
                    try {
                      const updated = await collegeAdminApi.updatePolicy({
                        student_reg_regex: policy.student_reg_regex,
                        faculty_emp_regex: policy.faculty_emp_regex,
                        student_id_prefix: policy.student_id_prefix,
                        faculty_id_prefix: policy.faculty_id_prefix,
                        eligible_grad_year_min: policy.eligible_grad_year_min,
                        eligible_grad_year_max: policy.eligible_grad_year_max,
                        require_id_verification_self_reg: policy.require_id_verification_self_reg,
                        require_id_verification_bulk: policy.require_id_verification_bulk,
                        auto_approve_enabled: false,
                      });
                      setPolicy(updated);
                      setBanner({ kind: 'ok', text: 'College verification policy saved.' });
                    } catch (e: any) {
                      setBanner({ kind: 'error', text: e.message });
                    }
                  }}
                >
                  <Text style={styles.primaryBtnText}>Save Policy</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* College-Scoped ID Review Queue (BL-09: strictly enabled ONLY on `status === "pending"` rows!) */}
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
              <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                Pending College ID Queue ({reviewQueue.length})
              </Text>
              <TextInput
                value={reviewReason}
                onChangeText={setReviewReason}
                placeholder="Reason (required for Retake / Reject)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              {reviewQueue.length === 0 ? (
                <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No pending ID reviews in your college.</Text>
              ) : (
                reviewQueue.map((item) => (
                  <View key={item.id} style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 10, gap: 6 }}>
                    <Text style={{ fontWeight: '900', color: theme.text }}>
                      {item.user_name} ({item.user_role}) · {item.status.toUpperCase()}
                    </Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      {item.user_email} · {formatCollegeTime(item.created_at, tz)}
                    </Text>
                    {item.status === 'pending' && (
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          style={[styles.miniBtn, { flex: 1, alignItems: 'center', backgroundColor: '#059669' }]}
                          onPress={async () => {
                            await collegeAdminApi.decideReviewId(item.id, 'approve');
                            setBanner({ kind: 'ok', text: `Approved ${item.user_name}.` });
                            void loadTab();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Approve</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.miniBtn, { flex: 1, alignItems: 'center', backgroundColor: '#D97706' }]}
                          onPress={async () => {
                            await collegeAdminApi.decideReviewId(
                              item.id,
                              'retake',
                              reviewReason || 'Unclear photo — please retake'
                            );
                            setBanner({ kind: 'ok', text: `Requested retake from ${item.user_name}.` });
                            void loadTab();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Retake</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.miniBtn, { flex: 1, alignItems: 'center', backgroundColor: '#DC2626' }]}
                          onPress={async () => {
                            await collegeAdminApi.decideReviewId(
                              item.id,
                              'reject',
                              reviewReason || 'ID could not be verified'
                            );
                            setBanner({ kind: 'ok', text: `Rejected ${item.user_name}.` });
                            void loadTab();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Reject</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                ))
              )}
            </View>
          </View>
        )}

        {/* TAB 5: COLLEGE DOMAINS */}
        {tab === 'domains' && (
          <View style={{ gap: 12 }}>
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>Add Official Email Domain</Text>
              <TextInput
                value={newDomain}
                onChangeText={setNewDomain}
                placeholder="e.g. students.snuchennai.edu.in"
                autoCapitalize="none"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(['both', 'student', 'faculty', 'college_admin'] as const).map((r) => (
                  <TouchableOpacity
                    key={r}
                    onPress={() => setNewDomainRole(r)}
                    style={[
                      styles.chip,
                      { backgroundColor: newDomainRole === r ? theme.primary : theme.bgElevated, borderColor: theme.border },
                    ]}
                  >
                    <Text style={{ color: newDomainRole === r ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '800' }}>
                      {r}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (!newDomain.trim()) return;
                  try {
                    await collegeAdminApi.addDomain(newDomain.trim(), newDomainRole);
                    setNewDomain('');
                    setBanner({ kind: 'ok', text: 'College domain added.' });
                    void loadTab();
                  } catch (e: any) {
                    setBanner({ kind: 'error', text: e.message });
                  }
                }}
              >
                <Text style={styles.primaryBtnText}>Add Domain</Text>
              </TouchableOpacity>
            </View>

            {domains.map((d) => (
              <View key={d.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                <View>
                  <Text style={{ fontWeight: '900', color: theme.text }}>@{d.domain}</Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted }}>Allowed role: {d.allowed_role}</Text>
                </View>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: d.is_active ? '#059669' : '#64748B' }]}
                  onPress={async () => {
                    await collegeAdminApi.updateDomain(d.id, { is_active: !d.is_active });
                    void loadTab();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>
                    {d.is_active ? 'Active' : 'Paused'}
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  header: { paddingTop: 52, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  tabStrip: { paddingHorizontal: 14, gap: 8, alignItems: 'center' },
  tabPill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  body: { padding: 16, gap: 12, paddingBottom: 110, maxWidth: 720, width: '100%', alignSelf: 'center' },
  secLabel: { fontSize: 10.5, fontWeight: '900', letterSpacing: 1 },
  card: { borderRadius: 20, padding: 15, borderWidth: 1.2 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  primaryBtn: { paddingVertical: 13, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '900', fontSize: 14 },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
});
