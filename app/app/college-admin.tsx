import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';

interface PolicyData {
  student_reg_regex: string | null;
  faculty_emp_regex: string | null;
  student_id_prefix: string | null;
  faculty_id_prefix: string | null;
  eligible_grad_year_min: number | null;
  eligible_grad_year_max: number | null;
  auto_approve_enabled: boolean;
}

interface CollegeDomain {
  id: string;
  domain: string;
  is_active: boolean;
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

export default function CollegeAdminScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('observatory');
  const isCollegeAdmin = Boolean((user as (typeof user & { is_college_admin?: boolean }) | null)?.is_college_admin);

  const [reason, setReason] = useState('');
  const [policy, setPolicy] = useState<PolicyData>({
    student_reg_regex: '',
    faculty_emp_regex: '',
    student_id_prefix: '',
    faculty_id_prefix: '',
    eligible_grad_year_min: null,
    eligible_grad_year_max: null,
    auto_approve_enabled: false,
  });
  const [gradMin, setGradMin] = useState('');
  const [gradMax, setGradMax] = useState('');
  const [domains, setDomains] = useState<CollegeDomain[]>([]);
  const [newDomain, setNewDomain] = useState('');
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [decReason, setDecReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || !isCollegeAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [pol, doms, q] = await Promise.all([
        apiRequest<PolicyData>('/college-admin/policy', { token: accessToken }),
        apiRequest<CollegeDomain[]>('/college-admin/domains', { token: accessToken }),
        apiRequest<QueueRow[]>('/college-admin/review-queue?status_filter=pending', { token: accessToken }),
      ]);
      setPolicy(pol);
      setGradMin(pol.eligible_grad_year_min ? String(pol.eligible_grad_year_min) : '');
      setGradMax(pol.eligible_grad_year_max ? String(pol.eligible_grad_year_max) : '');
      setDomains(doms);
      setQueue(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load college admin settings.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, isCollegeAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  if (user?.role !== 'faculty_mgmt') {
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
      subtitle="Manage your college's official domains, ID format policies, and exception review queue."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="observatory" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="observatory" tone="success" text={feedback} /> : null}

      {!isCollegeAdmin ? (
        <DestPanel theme="observatory">
          <Text style={[styles.heading, { color: t.accent }]}>Request College Administrator Access</Text>
          <Text style={{ color: t.textMuted, fontSize: 13, lineHeight: 19 }}>
            Authorized college representatives can apply here. Once approved by CampusLine founders,
            you will configure your college&apos;s email domains, student/faculty ID patterns, and review
            queue strictly for your own college.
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
      ) : loading ? (
        <ActivityIndicator size="large" color={t.accent} style={{ marginTop: 20 }} />
      ) : (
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
            <Text style={{ color: t.textMuted, fontSize: 12, lineHeight: 17 }}>
              Note: All new registrations currently require live camera ID verification and human
              review. Automatic approval is disabled until an external ML verification provider is connected.
            </Text>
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
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={newDomain}
                onChangeText={setNewDomain}
                placeholder="subdomain.college.edu"
                autoCapitalize="none"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <DestButton
                theme="observatory"
                title="Add"
                onPress={async () => {
                  if (!accessToken || !newDomain.trim()) return;
                  try {
                    await apiRequest('/college-admin/domains', {
                      method: 'POST',
                      token: accessToken,
                      body: JSON.stringify({ domain: newDomain.trim() }),
                    });
                    setNewDomain('');
                    setFeedback('Domain added.');
                    await load();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not add domain.');
                  }
                }}
              />
            </View>
            {domains.map((d) => (
              <View key={d.id} style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '700' }}>@{d.domain}</Text>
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
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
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
        </>
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  box: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 6 },
});
