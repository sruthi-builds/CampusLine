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
import { apiRequest, formatCollegeTime } from '../api/client';
import { AuthImage } from '../components/AuthImage';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

type FounderTab = 'institutions' | 'id_queue' | 'reports' | 'domains' | 'directory' | 'audit';

export const FounderDashboardScreen: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const { logout } = useAuth();

  const [tab, setTab] = useState<FounderTab>('institutions');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const [instApps, setInstApps] = useState<any[]>([]);
  const [idQueue, setIdQueue] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  const [domains, setDomains] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [audit, setAudit] = useState<any>(null);

  const [userSearch, setUserSearch] = useState('');
  const [newColName, setNewColName] = useState('');
  const [newColSlug, setNewColSlug] = useState('');
  const [newColDomain, setNewColDomain] = useState('');
  const [newColTz, setNewColTz] = useState('Asia/Kolkata');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ia, iq, rp, dm, us, au] = await Promise.all([
        apiRequest<any[]>('/institutions/founder/applications?status_filter=all').catch(() => []),
        apiRequest<any[]>('/founder/id-queue?status_filter=pending').catch(() => []),
        apiRequest<any[]>('/founder/reports?status_filter=all').catch(() => []),
        apiRequest<any[]>('/founder/domains').catch(() => []),
        apiRequest<any[]>(`/founder/users?q=${encodeURIComponent(userSearch.trim())}`).catch(() => []),
        apiRequest<any>('/founder/audit-logs?limit=100').catch(() => null),
      ]);
      setInstApps(Array.isArray(ia) ? ia : []);
      setIdQueue(Array.isArray(iq) ? iq : []);
      setReports(Array.isArray(rp) ? rp : []);
      setDomains(Array.isArray(dm) ? dm : []);
      setUsers(Array.isArray(us) ? us : []);
      setAudit(au);
    } finally {
      setLoading(false);
    }
  }, [userSearch]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const tabs: { key: FounderTab; label: string }[] = [
    { key: 'institutions', label: `Institutions (${instApps.filter((a) => a.status === 'pending').length})` },
    { key: 'id_queue', label: `ID Queue (${idQueue.length})` },
    { key: 'reports', label: `Reports (${reports.filter((r) => r.status === 'open').length})` },
    { key: 'domains', label: `Domains (${domains.length})` },
    { key: 'directory', label: `Users (${users.length})` },
    { key: 'audit', label: 'Audit' },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 10, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
            CAMPUSLINE FOUNDER CONSOLE
          </Text>
          <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text }}>Platform Governance</Text>
        </View>
        <TouchableOpacity onPress={toggleTheme} style={styles.iconBtn}>
          <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={20} color={theme.accent} />
        </TouchableOpacity>
        <TouchableOpacity onPress={loadAll} style={styles.iconBtn}>
          <Ionicons name="refresh" size={20} color={theme.primary} />
        </TouchableOpacity>
        <TouchableOpacity onPress={logout} style={styles.iconBtn}>
          <Ionicons name="log-out-outline" size={20} color={theme.danger} />
        </TouchableOpacity>
      </View>

      <View style={{ borderBottomWidth: 1, borderBottomColor: theme.border }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
          {tabs.map((t) => (
            <TouchableOpacity
              key={t.key}
              onPress={() => setTab(t.key)}
              style={[
                styles.tabPill,
                {
                  backgroundColor: tab === t.key ? theme.primary : theme.card,
                  borderColor: tab === t.key ? theme.primary : theme.border,
                },
              ]}
            >
              <Text style={{ color: tab === t.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                {t.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {banner ? (
          <View style={{ backgroundColor: theme.primarySoft, padding: 12, borderRadius: 12 }}>
            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12.5 }}>{banner}</Text>
          </View>
        ) : null}

        {loading && <ActivityIndicator size="large" color={theme.primary} />}

        {tab === 'institutions' &&
          instApps.map((app: any) => (
            <View key={app.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
              <Text style={{ fontWeight: '900', color: theme.text, fontSize: 16 }}>
                {app.institution_name} · {(app.status || '').toUpperCase()}
              </Text>
              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                {app.city} · Applicant: {app.applicant_name} ({app.applicant_email})
              </Text>
              {app.status === 'pending' && (
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                    onPress={async () => {
                      await apiRequest(`/institutions/founder/applications/${app.id}/decision`, {
                        method: 'POST',
                        body: { decision: 'approved', review_note: 'Approved by Founder' },
                      });
                      setBanner(`Approved ${app.institution_name}.`);
                      loadAll();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Approve</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                    onPress={async () => {
                      await apiRequest(`/institutions/founder/applications/${app.id}/decision`, {
                        method: 'POST',
                        body: { decision: 'rejected', review_note: 'Insufficient verification details' },
                      });
                      setBanner(`Rejected ${app.institution_name}.`);
                      loadAll();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Reject</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ))}

        {tab === 'id_queue' &&
          idQueue.map((item: any) => (
            <View key={item.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>
                {item.user?.name} ({item.user?.role}) — {item.user?.college_name}
              </Text>
              <AuthImage
                path={`/founder/id-queue/${item.id}/files/id_card`}
                style={styles.idPreview}
                resizeMode="contain"
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['approve', 'retake', 'reject'] as const).map((dec) => (
                  <TouchableOpacity
                    key={dec}
                    style={[
                      styles.miniBtn,
                      { backgroundColor: dec === 'approve' ? '#059669' : dec === 'retake' ? '#D97706' : '#DC2626' },
                    ]}
                    onPress={async () => {
                      await apiRequest(`/founder/id-queue/${item.id}/decision`, {
                        method: 'POST',
                        body: { decision: dec, reason: `Founder decision: ${dec}` },
                      });
                      loadAll();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>{dec.toUpperCase()}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ))}

        {tab === 'reports' &&
          reports.map((r: any) => (
            <View key={r.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>
                [{r.target_type}] {r.reason} · {r.status}
              </Text>
              {r.reported_message_snapshot?.body ? (
                <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                  Snapshot: “{r.reported_message_snapshot.body}”
                </Text>
              ) : null}
              {r.status === 'open' && (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                    onPress={async () => {
                      await apiRequest(`/founder/reports/${r.id}/resolve`, {
                        method: 'POST',
                        body: { status: 'actioned', resolution_note: 'Reviewed and actioned' },
                      });
                      loadAll();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Actioned</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#64748B' }]}
                    onPress={async () => {
                      await apiRequest(`/founder/reports/${r.id}/resolve`, {
                        method: 'POST',
                        body: { status: 'dismissed', resolution_note: 'Dismissed after review' },
                      });
                      loadAll();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Dismiss</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ))}

        {tab === 'domains' && (
          <View style={{ gap: 10 }}>
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>Approve New College Domain</Text>
              <TextInput value={newColName} onChangeText={setNewColName} placeholder="College Name" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={newColSlug} onChangeText={setNewColSlug} placeholder="Slug (e.g. vit-chennai)" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={newColDomain} onChangeText={setNewColDomain} placeholder="Domain" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]} />
                <TextInput value={newColTz} onChangeText={setNewColTz} placeholder="Timezone" placeholderTextColor={theme.textMuted} style={[styles.input, { width: 130, color: theme.text, borderColor: theme.border }]} />
              </View>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (!newColName.trim() || !newColSlug.trim() || !newColDomain.trim()) return;
                  try {
                    await apiRequest('/founder/domains', {
                      method: 'POST',
                      body: {
                        college_name: newColName.trim(),
                        college_slug: newColSlug.trim().toLowerCase(),
                        college_timezone: newColTz.trim() || 'Asia/Kolkata',
                        domain: newColDomain.trim().toLowerCase(),
                      },
                    });
                    setNewColName('');
                    setNewColSlug('');
                    setNewColDomain('');
                    loadAll();
                  } catch (e: any) {
                    setBanner(e.message);
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Approve Domain</Text>
              </TouchableOpacity>
            </View>
            {domains.map((d) => (
              <View key={d.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                <View>
                  <Text style={{ fontWeight: '900', color: theme.text }}>{d.college_name}</Text>
                  <Text style={{ fontSize: 12, color: theme.primary }}>@{d.domain} · {d.college_timezone}</Text>
                </View>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: d.is_active ? '#059669' : '#64748B' }]}
                  onPress={async () => {
                    await apiRequest(`/founder/domains/${d.id}`, {
                      method: 'PATCH',
                      body: { is_active: !d.is_active },
                    });
                    loadAll();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>{d.is_active ? 'Active' : 'Paused'}</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}

        {tab === 'directory' && (
          <View style={{ gap: 10 }}>
            <TextInput
              value={userSearch}
              onChangeText={setUserSearch}
              placeholder="Search users across all colleges..."
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            {users.map((u) => (
              <View key={u.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>{u.name} · {u.role}</Text>
                  <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{u.email} · {u.status}</Text>
                </View>
                {u.role !== 'founder' &&
                  (u.status === 'disabled' ? (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                      onPress={async () => {
                        await apiRequest(`/founder/users/${u.id}/restore`, {
                          method: 'POST',
                          body: { reason: 'Restored by Founder' },
                        });
                        loadAll();
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Restore</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                      onPress={async () => {
                        await apiRequest(`/founder/users/${u.id}/disable`, {
                          method: 'POST',
                          body: { reason: 'Disabled from Founder Console' },
                        });
                        loadAll();
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Disable</Text>
                    </TouchableOpacity>
                  ))}
              </View>
            ))}
          </View>
        )}

        {tab === 'audit' && audit && (
          <View style={{ gap: 10 }}>
            <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>
              Private ID Access Logs ({audit.id_file_access_logs?.length || 0})
            </Text>
            {(audit.id_file_access_logs || []).map((l: any) => (
              <View key={l.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.accent }]}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>
                  File {String(l.file_id).slice(0, 8)} · {l.reason}
                </Text>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>{formatCollegeTime(l.created_at)}</Text>
              </View>
            ))}

            <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15, marginTop: 8 }}>
              Audit Logs ({audit.audit_logs?.length || 0})
            </Text>
            {(audit.audit_logs || []).map((a: any) => (
              <View key={a.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>{a.action}</Text>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>
                  {a.entity_type} · {formatCollegeTime(a.created_at)}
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
  tabRow: { paddingHorizontal: 14, paddingVertical: 10, gap: 8, alignItems: 'center' },
  tabPill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  body: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 720, width: '100%', alignSelf: 'center' },
  card: { borderRadius: 16, padding: 14, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  btn: { paddingVertical: 11, borderRadius: 12, alignItems: 'center' },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
  idPreview: { width: '100%', height: 170, borderRadius: 12, backgroundColor: '#1E293B' },
});
