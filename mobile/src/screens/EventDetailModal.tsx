import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, formatCollegeTime, formatRupees, getAccessToken, resolveApiPath } from '../api/client';
import { AuthImage } from '../components/AuthImage';
import { ParachuteBookingOverlay } from '../components/art/ParachuteBookingOverlay';
import { PaymentOrderPayload, RazorpayCheckoutModal } from '../components/RazorpayCheckoutModal';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  eventId: string | null;
  onClose: () => void;
  onOpenTeammates: (eventId: string) => void;
  onOpenWallet: () => void;
  onChanged: () => void;
}

export const EventDetailModal: React.FC<Props> = ({
  eventId,
  onClose,
  onOpenTeammates,
  onOpenWallet,
  onChanged,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [ev, setEv] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'details' | 'sheet' | 'scanner' | 'analytics'>('details');

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  const [checkoutOrder, setCheckoutOrder] = useState<PaymentOrderPayload | null>(null);
  const [holdUntil, setHoldUntil] = useState<string | null>(null);
  const [showParachute, setShowParachute] = useState(false);

  // Sheet & Versions
  const [registrations, setRegistrations] = useState<any[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');

  // Attendance / QR Scanner (never allowed for college_admin!)
  const [sessions, setSessions] = useState<any[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [newSessionName, setNewSessionName] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [scanResult, setScanResult] = useState<any>(null);
  const [analytics, setAnalytics] = useState<any>(null);
  const [canScan, setCanScan] = useState(false);
  const [canManage, setCanManage] = useState(false);

  const tz = user?.college_timezone || 'Asia/Kolkata';

  const loadEvent = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    try {
      const data = await apiRequest<any>(`/events/${eventId}`);
      setEv(data);
      const [scannable, clubsRes] = await Promise.all([
        apiRequest<any[]>('/events/my-scannable').catch(() => []),
        apiRequest<any>('/clubs?limit=100').catch(() => ({ items: [] })),
      ]);
      const scannableIds = new Set((Array.isArray(scannable) ? scannable : []).map((x: any) => x.event_id || x.id));
      const clubList = Array.isArray(clubsRes) ? clubsRes : clubsRes?.items || [];
      const hostClub = clubList.find((c: any) => c.id === data.club_id);
      const roles: string[] = hostClub?.my_roles || [];
      const lead =
        user?.role === 'college_admin' ||
        roles.some((r) => ['faculty_coordinator', 'club_head', 'senior_core', 'faculty_advisor'].includes(r));
      setCanManage(lead);
      setCanScan(user?.role !== 'college_admin' && (scannableIds.has(eventId) || roles.some((r) => ['faculty_coordinator', 'club_head'].includes(r))));
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message });
    } finally {
      setLoading(false);
    }
  }, [eventId, user?.role]);

  useEffect(() => {
    if (eventId) {
      setTab('details');
      setBanner(null);
      setScanResult(null);
      loadEvent();
    }
  }, [eventId, loadEvent]);

  const loadTab = async (next: 'sheet' | 'scanner' | 'analytics') => {
    setTab(next);
    if (!eventId) return;
    try {
      if (next === 'sheet') {
        const [r, v] = await Promise.all([
          apiRequest<any[]>(`/events/${eventId}/registrations`),
          apiRequest<any[]>(`/events/${eventId}/sheet/versions`).catch(() => []),
        ]);
        setRegistrations(Array.isArray(r) ? r : []);
        setVersions(Array.isArray(v) ? v : []);
      } else if (next === 'scanner') {
        const [sess, regs] = await Promise.all([
          apiRequest<any[]>(`/events/${eventId}/attendance/sessions`),
          apiRequest<any[]>(`/events/${eventId}/registrations`).catch(() => []),
        ]);
        const list = Array.isArray(sess) ? sess : [];
        setSessions(list);
        if (list.length > 0 && !activeSessionId) setActiveSessionId(list[0].id);
        setRegistrations(Array.isArray(regs) ? regs : []);
      } else if (next === 'analytics') {
        const a = await apiRequest<any>(`/events/${eventId}/analytics`);
        setAnalytics(a);
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message });
    }
  };

  const handleRegister = async () => {
    if (!ev) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<any>(`/events/${ev.id}/register`, {
        method: 'POST',
        body: { answers_json: answers },
      });
      if (res.status === 'confirmed') {
        setShowParachute(true);
        await loadEvent();
        onChanged();
      } else if (res.status === 'waitlisted') {
        setBanner({ kind: 'ok', text: 'You have been added to the waitlist. We will notify you if a seat opens!' });
        await loadEvent();
        onChanged();
      } else if (res.payment_order) {
        setHoldUntil(res.reservation_expires_at || null);
        setCheckoutOrder({
          ...res.payment_order,
          event_title: ev.title,
          kind: 'event',
        });
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Registration failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelMyReg = async () => {
    if (!ev?.my_registration_id) return;
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/events/${ev.id}/registrations/${ev.my_registration_id}/cancel`, { method: 'POST' });
      setBanner({ kind: 'ok', text: 'Registration cancelled.' });
      await loadEvent();
      onChanged();
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptWaitlist = async () => {
    if (!ev) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<any>(`/events/${ev.id}/waitlist/accept`, { method: 'POST' });
      if (res.status === 'confirmed') setShowParachute(true);
      else if (res.payment_order) {
        setHoldUntil(res.reservation_expires_at || null);
        setCheckoutOrder({ ...res.payment_order, event_title: ev.title, kind: 'event' });
      }
      await loadEvent();
      onChanged();
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const handleExportDownload = async (endpoint: string) => {
    const token = await getAccessToken();
    const url = resolveApiPath(endpoint);
    if (Platform.OS === 'web') {
      const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) {
        setBanner({ kind: 'error', text: 'Export failed.' });
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = endpoint.endsWith('.xlsx') ? 'campusline_export.xlsx' : 'campusline_export.csv';
      a.click();
      URL.revokeObjectURL(objUrl);
    } else {
      Linking.openURL(url);
    }
  };

  if (!eventId) return null;

  return (
    <Modal visible={Boolean(eventId)} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 11, fontWeight: '900', color: ev?.accent_color || theme.primary }}>
              {(ev?.club_name || 'EVENT').toUpperCase()}
            </Text>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }} numberOfLines={1}>
              {ev?.title || 'Loading...'}
            </Text>
          </View>
        </View>

        {ev && (canManage || canScan) && (
          <View style={[styles.subTabRow, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
            <TouchableOpacity onPress={() => setTab('details')} style={[styles.subTab, tab === 'details' && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}>
              <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === 'details' ? theme.primary : theme.textMuted }}>Details</Text>
            </TouchableOpacity>
            {canManage && (
              <TouchableOpacity onPress={() => loadTab('sheet')} style={[styles.subTab, tab === 'sheet' && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}>
                <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === 'sheet' ? theme.primary : theme.textMuted }}>Sheet</Text>
              </TouchableOpacity>
            )}
            {canScan && user?.role !== 'college_admin' && (
              <TouchableOpacity onPress={() => loadTab('scanner')} style={[styles.subTab, tab === 'scanner' && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}>
                <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === 'scanner' ? theme.primary : theme.textMuted }}>QR & OD</Text>
              </TouchableOpacity>
            )}
            {canManage && (
              <TouchableOpacity onPress={() => loadTab('analytics')} style={[styles.subTab, tab === 'analytics' && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}>
                <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === 'analytics' ? theme.primary : theme.textMuted }}>Analytics</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {loading || !ev ? (
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
            <ActivityIndicator size="large" color={theme.primary} />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.body}>
            {banner && (
              <View style={[styles.banner, { backgroundColor: banner.kind === 'error' ? 'rgba(220,38,38,0.13)' : 'rgba(5,150,105,0.14)' }]}>
                <Text style={{ color: banner.kind === 'error' ? '#DC2626' : '#059669', fontWeight: '800', fontSize: 13 }}>
                  {banner.text}
                </Text>
              </View>
            )}

            {tab === 'details' && (
              <View style={{ gap: 14 }}>
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                    {(ev.tags || []).map((t: string) => (
                      <View key={t} style={[styles.tagChip, { backgroundColor: theme.primarySoft }]}>
                        <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>{t}</Text>
                      </View>
                    ))}
                    {ev.od_eligible && (
                      <View style={[styles.tagChip, { backgroundColor: 'rgba(16,185,129,0.16)' }]}>
                        <Text style={{ color: '#059669', fontWeight: '800', fontSize: 11 }}>OD + Signed QR</Text>
                      </View>
                    )}
                    <View style={[styles.tagChip, { backgroundColor: 'rgba(245,158,11,0.16)' }]}>
                      <Text style={{ color: '#D97706', fontWeight: '800', fontSize: 11 }}>
                        {ev.is_team_event ? `Team (${ev.team_min_size}-${ev.team_max_size})` : 'Individual'}
                      </Text>
                    </View>
                  </View>

                  <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>{ev.description}</Text>

                  <View style={styles.metaGrid}>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>🕒 {formatCollegeTime(ev.start_at, tz, 'full')}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>📍 {ev.venue}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      🎟 {formatRupees(ev.price_paise)} · {ev.seats_remaining} of {ev.capacity} seats open
                    </Text>
                    {ev.reg_close_at && (
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                        ⏳ Reg closes: {formatCollegeTime(ev.reg_close_at, tz)}
                      </Text>
                    )}
                  </View>
                </View>

                {ev.is_team_event && user?.role === 'student' && (
                  <TouchableOpacity onPress={() => onOpenTeammates(ev.id)} style={[styles.teammateBanner, { backgroundColor: '#7C3AED' }]}>
                    <Ionicons name="people" size={22} color="#FFF" />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 15 }}>Look for Teammates</Text>
                      <Text style={{ color: '#EDE9FE', fontSize: 12 }}>Find squad members ({ev.team_min_size}–{ev.team_max_size})</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color="#FFF" />
                  </TouchableOpacity>
                )}

                {ev.external_reg_url ? (
                  <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.primary }]} onPress={() => Linking.openURL(ev.external_reg_url)}>
                    <Text style={styles.primaryBtnText}>Open External Registration Link</Text>
                  </TouchableOpacity>
                ) : user?.role === 'student' ? (
                  <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                    {ev.my_registration_status === 'confirmed' ? (
                      <>
                        <Text style={{ fontSize: 17, fontWeight: '900', color: '#059669' }}>You’re Registered!</Text>
                        <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.primary }]} onPress={() => { onClose(); onOpenWallet(); }}>
                          <Text style={styles.primaryBtnText}>Open Ticket in Wallet</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.outlineBtn, { borderColor: theme.danger }]} onPress={handleCancelMyReg} disabled={busy}>
                          <Text style={{ color: theme.danger, fontWeight: '800' }}>Cancel Registration</Text>
                        </TouchableOpacity>
                      </>
                    ) : ev.my_registration_status === 'waitlist_offered' ? (
                      <>
                        <Text style={{ fontSize: 16, fontWeight: '900', color: '#059669' }}>Waitlist Seat Offered!</Text>
                        <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: '#059669' }]} onPress={handleAcceptWaitlist} disabled={busy}>
                          <Text style={styles.primaryBtnText}>Accept Offered Seat</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        {(ev.form_schema_json || []).map((q: any, idx: number) => {
                          const qKey = q.key || q.id || `q_${idx}`;
                          return (
                            <View key={qKey}>
                              <Text style={{ fontWeight: '700', fontSize: 12.5, color: theme.text, marginBottom: 4 }}>
                                {q.label || qKey} {q.required ? '*' : ''}
                              </Text>
                              <TextInput
                                value={answers[qKey] || ''}
                                onChangeText={(txt) => setAnswers((p) => ({ ...p, [qKey]: txt }))}
                                placeholder="Your answer..."
                                placeholderTextColor={theme.textMuted}
                                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                              />
                            </View>
                          );
                        })}
                        <TouchableOpacity
                          style={[styles.primaryBtn, { backgroundColor: ev.seats_remaining > 0 ? theme.primary : '#EC4899' }]}
                          onPress={handleRegister}
                          disabled={busy}
                        >
                          {busy ? (
                            <ActivityIndicator color="#FFF" />
                          ) : (
                            <Text style={styles.primaryBtnText}>
                              {ev.seats_remaining > 0
                                ? ev.price_paise > 0
                                  ? `Register & Pay ${formatRupees(ev.price_paise)}`
                                  : 'Confirm Free Registration'
                                : ev.waitlist_enabled
                                ? 'Join Waitlist'
                                : 'Seats Full'}
                            </Text>
                          )}
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                ) : null}

                {canManage && !ev.is_cancelled && (
                  <TouchableOpacity
                    style={[styles.outlineBtn, { borderColor: theme.danger }]}
                    onPress={async () => {
                      try {
                        await apiRequest(`/events/${ev.id}`, { method: 'DELETE' });
                        loadEvent();
                        onChanged();
                      } catch (e: any) {
                        setBanner({ kind: 'error', text: e.message });
                      }
                    }}
                  >
                    <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 13 }}>Cancel Event</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {tab === 'sheet' && (
              <View style={{ gap: 14 }}>
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                      Registrations ({registrations.length})
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <TouchableOpacity onPress={() => handleExportDownload(`/events/${ev.id}/registrations/export`)} style={[styles.miniBtn, { backgroundColor: theme.primary }]}>
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>CSV</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => handleExportDownload(`/events/${ev.id}/registrations/export.xlsx`)} style={[styles.miniBtn, { backgroundColor: '#059669' }]}>
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Excel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => handleExportDownload(`/events/${ev.id}/od/export`)} style={[styles.miniBtn, { backgroundColor: theme.accent }]}>
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>OD CSV</Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  {registrations.map((row: any) => (
                    <View key={row.id} style={[styles.sheetRow, { borderColor: theme.border }]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>{row.user_name || row.user_email}</Text>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: theme.primary }}>
                          {row.status} {row.od_marked ? '· OD ✓' : ''}
                        </Text>
                      </View>
                      {editingRowId === row.id ? (
                        <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
                          <TextInput value={editingNote} onChangeText={setEditingNote} placeholder="Sheet note..." placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, paddingVertical: 6, color: theme.text, borderColor: theme.border }]} />
                          <TouchableOpacity
                            style={[styles.miniBtn, { backgroundColor: theme.primary, justifyContent: 'center' }]}
                            onPress={async () => {
                              await apiRequest(`/events/${ev.id}/registrations/${row.id}`, {
                                method: 'PATCH',
                                body: { sheet_notes: editingNote },
                              });
                              setEditingRowId(null);
                              loadTab('sheet');
                            }}
                          >
                            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Save</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                          <Text style={{ fontSize: 12, color: theme.textMuted }}>Notes: {row.sheet_notes || '—'}</Text>
                          <TouchableOpacity onPress={() => { setEditingRowId(row.id); setEditingNote(row.sheet_notes || ''); }}>
                            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Edit</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  ))}
                </View>

                {versions.length > 0 && (
                  <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                    <Text style={{ fontWeight: '900', fontSize: 15, color: theme.text }}>Sheet Versions</Text>
                    {versions.map((v: any) => (
                      <View key={v.id} style={[styles.sheetRow, { borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                        <Text style={{ fontWeight: '700', color: theme.text }}>v{v.version_number} · {v.note || 'Snapshot'}</Text>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                          onPress={async () => {
                            await apiRequest(`/events/${ev.id}/sheet/versions/${v.id}/restore`, { method: 'POST' });
                            setBanner({ kind: 'ok', text: `Restored v${v.version_number}.` });
                            loadTab('sheet');
                          }}
                        >
                          <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>Restore</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}

            {tab === 'scanner' && user?.role !== 'college_admin' && (
              <View style={{ gap: 14 }}>
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Attendance Sessions</Text>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <TextInput value={newSessionName} onChangeText={setNewSessionName} placeholder="New session (e.g. Day 1 Check-In)" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]} />
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: theme.primary, justifyContent: 'center' }]}
                      onPress={async () => {
                        if (!newSessionName.trim()) return;
                        try {
                          const s = await apiRequest<any>(`/events/${ev.id}/attendance/sessions`, {
                            method: 'POST',
                            body: { name: newSessionName.trim() },
                          });
                          setNewSessionName('');
                          setActiveSessionId(s.id);
                          loadTab('scanner');
                        } catch (e: any) {
                          setBanner({ kind: 'error', text: e.message });
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800' }}>Create</Text>
                    </TouchableOpacity>
                  </View>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {sessions.map((s) => (
                      <TouchableOpacity
                        key={s.id}
                        onPress={() => setActiveSessionId(s.id)}
                        style={[styles.miniBtn, { backgroundColor: activeSessionId === s.id ? theme.primary : theme.bgElevated, borderWidth: 1, borderColor: theme.border }]}
                      >
                        <Text style={{ color: activeSessionId === s.id ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                          {s.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>

                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>Scan Signed QR Ticket</Text>
                  <TextInput value={qrInput} onChangeText={setQrInput} placeholder="Paste or scan ticket QR payload" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
                  <TouchableOpacity
                    style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                    onPress={async () => {
                      if (!activeSessionId || !qrInput.trim()) {
                        setBanner({ kind: 'error', text: 'Select an attendance session and enter a QR payload.' });
                        return;
                      }
                      try {
                        const res = await apiRequest<any>(`/events/${ev.id}/attendance/scan`, {
                          method: 'POST',
                          body: { session_id: activeSessionId, qr_payload: qrInput.trim() },
                        });
                        setScanResult(res);
                        setQrInput('');
                        setBanner({ kind: 'ok', text: `Checked in ${res.user_name || 'student'}!` });
                      } catch (e: any) {
                        setBanner({ kind: 'error', text: e.message });
                      }
                    }}
                  >
                    <Text style={styles.primaryBtnText}>Verify & Check In</Text>
                  </TouchableOpacity>

                  {scanResult && (
                    <View style={[styles.termsBox, { borderColor: '#059669' }]}>
                      {scanResult.has_id_image && (
                        <AuthImage
                          path={scanResult.id_image_path || `/events/${ev.id}/registrations/${scanResult.registration_id}/student-id-image`}
                          style={{ width: '100%', height: 150, borderRadius: 12, marginBottom: 8 }}
                          resizeMode="cover"
                        />
                      )}
                      <Text style={{ fontWeight: '900', color: '#059669' }}>
                        CHECKED IN: {scanResult.user_name} ({scanResult.student_reg_number || ''})
                      </Text>
                    </View>
                  )}
                </View>

                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>Manual Check-In</Text>
                  {registrations
                    .filter((r) => r.status === 'confirmed')
                    .map((r) => (
                      <View key={r.id} style={[styles.sheetRow, { borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>{r.user_name || r.user_email}</Text>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                          onPress={async () => {
                            if (!activeSessionId) return;
                            try {
                              await apiRequest(`/events/${ev.id}/attendance/manual`, {
                                method: 'POST',
                                body: { session_id: activeSessionId, registration_id: r.id },
                              });
                              setBanner({ kind: 'ok', text: `Manually checked in ${r.user_name || 'student'}.` });
                            } catch (e: any) {
                              setBanner({ kind: 'error', text: e.message });
                            }
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Check In</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                </View>
              </View>
            )}

            {tab === 'analytics' && analytics && (
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>Event Registration Overview</Text>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <View style={[styles.statMini, { backgroundColor: theme.primarySoft }]}>
                    <Text style={{ fontSize: 11, color: theme.textMuted }}>Confirmed</Text>
                    <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>
                      {analytics.confirmed_count ?? analytics.confirmed ?? ev.seats_taken ?? 0}
                    </Text>
                  </View>
                  <View style={[styles.statMini, { backgroundColor: 'rgba(245,158,11,0.14)' }]}>
                    <Text style={{ fontSize: 11, color: theme.textMuted }}>Waitlisted</Text>
                    <Text style={{ fontSize: 18, fontWeight: '900', color: '#D97706' }}>
                      {analytics.waitlist_count ?? ev.waitlist_count ?? 0}
                    </Text>
                  </View>
                  <View style={[styles.statMini, { backgroundColor: 'rgba(5,150,105,0.14)' }]}>
                    <Text style={{ fontSize: 11, color: theme.textMuted }}>Attended</Text>
                    <Text style={{ fontSize: 18, fontWeight: '900', color: '#059669' }}>
                      {analytics.attended_count ?? 0}
                    </Text>
                  </View>
                </View>
              </View>
            )}
          </ScrollView>
        )}

        <RazorpayCheckoutModal
          visible={Boolean(checkoutOrder)}
          payment={checkoutOrder}
          holdExpiresAt={holdUntil}
          onClose={() => setCheckoutOrder(null)}
          onSuccess={async () => {
            setCheckoutOrder(null);
            setShowParachute(true);
            await loadEvent();
            onChanged();
          }}
          onFailure={(msg) => {
            setCheckoutOrder(null);
            setBanner({ kind: 'error', text: msg });
            loadEvent();
            onChanged();
          }}
        />

        <ParachuteBookingOverlay
          visible={showParachute}
          isDark={theme.isDark}
          eventTitle={ev?.title || ''}
          clubName={ev?.club_name || ''}
          qrEnabled={Boolean(ev?.od_eligible)}
          onFinish={() => {
            setShowParachute(false);
            onClose();
            onOpenWallet();
          }}
        />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  backBtn: { padding: 4 },
  subTabRow: { flexDirection: 'row', borderBottomWidth: 1, paddingHorizontal: 8 },
  subTab: { flex: 1, paddingVertical: 11, alignItems: 'center' },
  body: { padding: 16, paddingBottom: 48, maxWidth: 680, width: '100%', alignSelf: 'center' },
  card: { borderRadius: 20, padding: 16, borderWidth: 1 },
  tagChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  metaGrid: { marginTop: 12, gap: 6 },
  teammateBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 20 },
  termsBox: { borderWidth: 1.5, borderRadius: 14, padding: 12, gap: 4 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  primaryBtn: { borderRadius: 14, paddingVertical: 14, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  outlineBtn: { borderRadius: 14, paddingVertical: 12, alignItems: 'center', borderWidth: 1.5 },
  banner: { padding: 12, borderRadius: 14, marginBottom: 12 },
  miniBtn: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10 },
  sheetRow: { borderTopWidth: 1, paddingTop: 10, marginTop: 4 },
  statMini: { flex: 1, padding: 10, borderRadius: 12, alignItems: 'center' },
});
