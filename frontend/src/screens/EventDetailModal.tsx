import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCollegeTime, formatRupees, getUserTimezone } from '../api/http';
import { eventsApi } from '../api/services/eventsApi';
import { paymentsWalletApi } from '../api/services/paymentsWalletApi';
import type {
  EventAnalyticsOut,
  EventOut,
  RegistrationOut,
  SheetVersionOut,
} from '../api/types';
import { AuthImage } from '../components/AuthImage';
import { ClubHeadStudentQrScannerModal } from '../components/ClubHeadStudentQrScannerModal';
import { ParachuteBookingOverlay } from '../components/art/ParachuteBookingOverlay';
import { QrCameraScannerModal } from '../components/QrCameraScannerModal';
import { QrCodeSvg } from '../components/QrCodeSvg';
import { CheckoutModalPayload, RazorpayCheckoutModal } from '../components/RazorpayCheckoutModal';
import { ScannerRosterModal } from '../components/ScannerRosterModal';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';
import { CreateEventModal } from './CreateEventModal';

interface Props {
  eventId: string | null;
  podGlassMode?: boolean;
  onHeavyOverlayChange?: (occluded: boolean) => void;
  onClose: () => void;
  onOpenTeammates: (eventId: string) => void;
  onOpenWallet: () => void;
  onChanged: () => void;
}

export const EventDetailModal: React.FC<Props> = ({
  eventId,
  podGlassMode = false,
  onHeavyOverlayChange,
  onClose,
  onOpenTeammates,
  onOpenWallet,
  onChanged,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { responsibilities, bumpDomain } = useSync();
  const insets = useSafeAreaInsets();
  const tz = getUserTimezone(user);

  const [ev, setEv] = useState<EventOut | null>(null);
  const [myReg, setMyReg] = useState<RegistrationOut | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'details' | 'sheet' | 'scanner' | 'analytics'>('details');

  // Student registration answers
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  // Payment & 3D Parachute Confirmation (strictly gated on server `status === "confirmed"`!)
  const [checkoutPayload, setCheckoutPayload] = useState<CheckoutModalPayload | null>(null);
  const [showParachute, setShowParachute] = useState(false);

  // Host Sheet & Versions
  const [sheetSearch, setSheetSearch] = useState('');
  const debouncedSheetSearch = useDebouncedValue(sheetSearch, 250);
  const [sheetRows, setSheetRows] = useState<RegistrationOut[]>([]);
  const [versions, setVersions] = useState<SheetVersionOut[]>([]);
  const [snapshotNote, setSnapshotNote] = useState('');
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');
  const [editingOd, setEditingOd] = useState(false);
  const sheetSearchCtrl = useLatestAsyncController();

  // Analytics (count-only in Backend V1 — replaces removed Revenue Ledger)
  const [analytics, setAnalytics] = useState<EventAnalyticsOut | null>(null);

  // Nested modals (Live QR Scanner, Scanner Roster, Edit Event)
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showHeadQrScanner, setShowHeadQrScanner] = useState(false);
  const [showScannerRoster, setShowScannerRoster] = useState(false);
  const [showEditEvent, setShowEditEvent] = useState(false);

  useEffect(() => {
    const heavy = Boolean(eventId && (showParachute || showQrScanner || showEditEvent || checkoutPayload));
    onHeavyOverlayChange?.(heavy);
    return () => {
      onHeavyOverlayChange?.(false);
    };
  }, [eventId, showParachute, showQrScanner, showEditEvent, checkoutPayload, onHeavyOverlayChange]);

  const clubResp = useMemo(() => {
    if (!ev || !responsibilities) return null;
    return responsibilities.club_roles?.find((r) => r.club_id === ev.club_id) || null;
  }, [ev, responsibilities]);

  const canManageEvent = useMemo(() => {
    if (!ev || !user) return false;
    if (user.role === 'college_admin') return true;
    if (clubResp) {
      if (['faculty_coordinator', 'club_head'].includes(clubResp.role)) return true;
      if (
        clubResp.effective_capabilities?.includes('manage_events') ||
        clubResp.effective_capabilities?.includes('create_activity')
      ) {
        return true;
      }
    }
    return Boolean(
      responsibilities?.vertical_memberships?.some(
        (v) =>
          v.club_id === ev.club_id &&
          (v.delegated_permissions?.manage_events || v.delegated_permissions?.create_activity)
      )
    );
  }, [ev, user, clubResp, responsibilities]);

  const canViewPrivateSheets = useMemo(() => {
    if (!ev || !user) return false;
    if (canManageEvent) return true;
    if (clubResp?.role === 'faculty_advisor') return true;
    if (clubResp?.effective_capabilities?.includes('view_private')) return true;
    return false;
  }, [ev, user, canManageEvent, clubResp]);

  const canScanThisEvent = useMemo(() => {
    if (!ev || !user || user.role === 'college_admin') return false;
    if (responsibilities?.event_scanner_duties?.some((d) => d.event_id === ev.id)) return true;
    if (clubResp?.effective_capabilities?.includes('scan_qr')) return true;
    return false;
  }, [ev, user, responsibilities, clubResp]);

  const isClubHeadForEvent = useMemo(() => {
    if (!ev || !user || user.role === 'college_admin') return false;
    return clubResp?.role === 'club_head';
  }, [ev, user, clubResp]);

  const canViewHostTabs = canViewPrivateSheets || canScanThisEvent || isClubHeadForEvent;

  const loadEvent = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    try {
      const data = await eventsApi.getEvent(eventId);
      setEv(data);
      if (user?.role === 'student') {
        try {
          const regs = await paymentsWalletApi.getMyRegistrations();
          const match = regs.find((r) => r.event_id === eventId) || null;
          setMyReg(match);
        } catch {
          setMyReg(null);
        }
      } else {
        setMyReg(null);
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Could not load event details.' });
    } finally {
      setLoading(false);
    }
  }, [eventId, user?.role]);

  useEffect(() => {
    if (eventId) {
      setTab('details');
      setBanner(null);
      setAnswers({});
      setSheetSearch('');
      void loadEvent();
    }
  }, [eventId, loadEvent]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !eventId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [eventId, onClose]);

  const loadHostTab = useCallback(
    async (nextTab: 'sheet' | 'scanner' | 'analytics', qOverride?: string) => {
      setTab(nextTab);
      if (!eventId) return;
      try {
        if (nextTab === 'sheet') {
          const { signal, isLatest } = sheetSearchCtrl.next();
          const [rows, vers] = await Promise.all([
            eventsApi.listRegistrations(eventId, qOverride ?? debouncedSheetSearch, signal),
            eventsApi.listSheetVersions(eventId),
          ]);
          if (isLatest()) {
            setSheetRows(rows);
            setVersions(vers);
          }
        } else if (nextTab === 'analytics') {
          const a = await eventsApi.getAnalytics(eventId);
          setAnalytics(a);
        }
      } catch (e: any) {
        if (e?.name !== 'AbortError') {
          setBanner({ kind: 'error', text: e.message || 'Could not load host data.' });
        }
      }
    },
    [eventId, debouncedSheetSearch]
  );

  useEffect(() => {
    if (eventId && tab === 'sheet') {
      void loadHostTab('sheet', debouncedSheetSearch);
    }
  }, [debouncedSheetSearch, eventId, tab]);

  /**
   * Backend V1 unified registration & auto-waitlist handler (`POST /api/v1/events/{id}/register`).
   * Strictly branches on Backend V1 `RegistrationOut.status`!
   * Parachute launches ONLY when `res.status === "confirmed"`.
   */
  const handleRegister = async () => {
    if (!ev) return;
    setBanner(null);
    for (const q of ev.form_schema_json || []) {
      const k = String(q.key || '');
      if (q.required && !(answers[k] || '').trim()) {
        setBanner({ kind: 'error', text: `Please complete required field: ${q.label || k}` });
        return;
      }
    }
    setBusy(true);
    try {
      const res = await eventsApi.register(ev.id, { answers_json: answers });
      setMyReg(res);
      if (res.status === 'confirmed') {
        // Launch signature 3.6s 3D Parachute! Defer parent refresh until onFinish for locked 60 FPS!
        setShowParachute(true);
      } else if (res.status === 'pending_payment' && res.payment_order) {
        setCheckoutPayload({
          kind: 'event',
          title: ev.title,
          order: res.payment_order,
          reservationExpiresAt: res.reservation_expires_at,
        });
      } else if (res.status === 'waitlisted') {
        setBanner({
          kind: 'ok',
          text: 'This event is currently full — you have been added to the Waitlist automatically. No payment is taken until a seat opens.',
        });
        await loadEvent();
        onChanged();
      } else {
        setBanner({ kind: 'ok', text: `Registration status: ${res.status}` });
        await loadEvent();
        onChanged();
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Registration failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptWaitlistOffer = async () => {
    if (!ev) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await eventsApi.acceptWaitlistOffer(ev.id);
      setMyReg(res);
      if (res.status === 'confirmed') {
        setShowParachute(true);
      } else if (res.status === 'pending_payment' && res.payment_order) {
        setCheckoutPayload({
          kind: 'event',
          title: ev.title,
          order: res.payment_order,
          reservationExpiresAt: res.reservation_expires_at,
        });
      } else {
        await loadEvent();
        onChanged();
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Could not accept waitlist offer.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelMyReg = async () => {
    const regId = myReg?.id || ev?.my_registration_id;
    if (!ev || !regId) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await eventsApi.cancelRegistration(ev.id, regId);
      setMyReg(res);
      setBanner({
        kind: 'ok',
        text:
          res.status === 'refunded'
            ? 'Registration cancelled and refund initiated.'
            : `Registration updated to "${res.status}".`,
      });
      await loadEvent();
      onChanged();
      bumpDomain('events', 'wallet');
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Cancellation failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (kind: 'csv' | 'xlsx' | 'od') => {
    if (!ev) return;
    setBanner(null);
    const slug = ev.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) || 'event';
    try {
      if (kind === 'csv') await eventsApi.exportRegistrationsCsv(ev.id, slug);
      else if (kind === 'xlsx') await eventsApi.exportRegistrationsXlsx(ev.id, slug);
      else await eventsApi.exportOdCsv(ev.id, slug);
      setBanner({ kind: 'ok', text: `Exported ${kind.toUpperCase()} successfully.` });
    } catch (e: any) {
      setBanner({ kind: 'error', text: e.message || 'Export failed.' });
    }
  };

  if (!eventId) return null;

  const myStatus = myReg?.status || ev?.my_registration_status || null;
  const headerGlassBg = podGlassMode
    ? theme.isDark
      ? 'rgba(8, 16, 36, 0.56)'
      : 'rgba(248, 251, 255, 0.68)'
    : theme.bgElevated;
  const shellGlassBg = podGlassMode
    ? theme.isDark
      ? 'rgba(7, 14, 30, 0.34)'
      : 'rgba(232, 243, 255, 0.30)'
    : theme.bg;
  const podRimBorder = theme.isDark ? 'rgba(254, 243, 199, 0.30)' : 'rgba(255, 255, 255, 0.72)';
  const webGlassShellStyle: any =
    podGlassMode && Platform.OS === 'web'
      ? { backdropFilter: 'blur(8px) saturate(145%)', WebkitBackdropFilter: 'blur(8px) saturate(145%)' }
      : undefined;

  return (
    <Modal
      visible={Boolean(eventId)}
      transparent={podGlassMode}
      animationType={podGlassMode ? 'fade' : 'slide'}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.modalBackdrop,
          {
            backgroundColor: podGlassMode
              ? theme.isDark
                ? 'rgba(4, 10, 24, 0.14)'
                : 'rgba(15, 23, 42, 0.08)'
              : theme.bg,
            paddingTop: podGlassMode
              ? Platform.OS === 'web'
                ? 18
                : Math.max(insets.top + 6, 48)
              : 0,
            paddingHorizontal: podGlassMode ? 10 : 0,
            paddingBottom: podGlassMode
              ? Platform.OS === 'web'
                ? 14
                : Math.max(insets.bottom + 8, 16)
              : 0,
          },
        ]}
      >
        <View
          style={[
            styles.podShell,
            podGlassMode && styles.podGlassShell,
            webGlassShellStyle,
            {
              backgroundColor: shellGlassBg,
              borderColor: podGlassMode ? podRimBorder : 'transparent',
            },
          ]}
        >
          {podGlassMode && Platform.OS !== 'web' && (
            <BlurView
              intensity={theme.isDark ? 24 : 28}
              tint={theme.isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          )}

          {/* Header */}
          <View
            style={[
              styles.header,
              {
                backgroundColor: headerGlassBg,
                borderBottomColor: podGlassMode ? podRimBorder : theme.border,
                paddingTop: podGlassMode
                  ? 14
                  : Platform.OS === 'web'
                    ? 16
                    : Math.max(insets.top + 10, 48),
              },
            ]}
          >
            <TouchableOpacity
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Back to events"
              style={[
                styles.backBtn,
                {
                  backgroundColor: theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)',
                },
              ]}
            >
              <Ionicons name="arrow-back" size={19} color={theme.text} />
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13 }}>Back</Text>
            </TouchableOpacity>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{
                  fontSize: 11,
                  fontWeight: '900',
                  color: ev?.accent_color || theme.primary,
                  letterSpacing: 0.6,
                }}
              >
                {(ev?.club_name || 'EVENT').toUpperCase()}
              </Text>
              <Text
                numberOfLines={2}
                ellipsizeMode="tail"
                style={{ fontSize: 17, fontWeight: '900', color: theme.text, lineHeight: 22 }}
              >
                {ev?.title || 'Loading...'}
              </Text>
            </View>
            {canManageEvent && ev && (
              <TouchableOpacity
                onPress={() => setShowEditEvent(true)}
                style={[styles.miniBtn, { backgroundColor: theme.primarySoft, flexShrink: 0, alignSelf: 'flex-start' }]}
              >
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Edit</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Host / Scanner Sub-Tabs */}
          {ev && canViewHostTabs && (
            <View
              style={[
                styles.subTabRow,
                {
                  backgroundColor: headerGlassBg,
                  borderBottomColor: podGlassMode ? podRimBorder : theme.border,
                },
              ]}
            >
              {[
                { k: 'details', l: 'Details' },
                ...(canViewPrivateSheets ? [{ k: 'sheet', l: 'Sheet' }] : []),
                ...(canScanThisEvent || canViewPrivateSheets || isClubHeadForEvent ? [{ k: 'scanner', l: 'QR & OD' }] : []),
                ...(canViewPrivateSheets ? [{ k: 'analytics', l: 'Analytics' }] : []),
              ].map((t) => (
                <TouchableOpacity
                  key={t.k}
                  onPress={() => (t.k === 'details' ? setTab('details') : void loadHostTab(t.k as any))}
                  style={[styles.subTab, tab === t.k && { borderBottomColor: theme.primary, borderBottomWidth: 2.5 }]}
                >
                  <Text style={{ fontWeight: '800', fontSize: 12.5, color: tab === t.k ? theme.primary : theme.textMuted }}>
                    {t.l}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {loading || !ev ? (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
              <ActivityIndicator size="large" color={theme.primary} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {banner && (
              <View
                style={[
                  styles.banner,
                  { backgroundColor: banner.kind === 'error' ? 'rgba(220,38,38,0.13)' : 'rgba(5,150,105,0.14)' },
                ]}
              >
                <Text style={{ color: banner.kind === 'error' ? '#DC2626' : '#059669', fontWeight: '800', fontSize: 13 }}>
                  {banner.text}
                </Text>
              </View>
            )}

            {/* TAB 1: EVENT DETAILS & STUDENT REGISTRATION */}
            {tab === 'details' && (
              <View style={{ gap: 14 }}>
                {ev.has_poster && (
                  <AuthImage
                    path={eventsApi.getPosterPath(ev.id)}
                    style={{ width: '100%', height: 210, borderRadius: 22 }}
                    resizeMode="cover"
                  />
                )}

                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                    <View style={[styles.tagChip, { backgroundColor: theme.primarySoft }]}>
                      <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>{ev.category}</Text>
                    </View>
                    <View style={[styles.tagChip, { backgroundColor: 'rgba(14,165,233,0.14)' }]}>
                      <Text style={{ color: '#0284C7', fontWeight: '800', fontSize: 11 }}>
                        {ev.delivery_mode.toUpperCase()}
                      </Text>
                    </View>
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
                    {ev.is_cancelled && (
                      <View style={[styles.tagChip, { backgroundColor: 'rgba(239,68,68,0.18)' }]}>
                        <Text style={{ color: '#EF4444', fontWeight: '900', fontSize: 11 }}>CANCELLED</Text>
                      </View>
                    )}
                  </View>

                  <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>
                    {ev.description || 'No description provided.'}
                  </Text>

                  {ev.eligibility_text ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 8 }}>
                      Eligibility: {ev.eligibility_text}
                    </Text>
                  ) : null}

                  <View style={styles.metaGrid}>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      Start: {formatCollegeTime(ev.start_at, tz, 'full')}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      End: {formatCollegeTime(ev.end_at, tz, 'full')}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>Venue: {ev.venue}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      Fee: {formatRupees(ev.price_paise, ev.currency)} · {ev.seats_remaining} of {ev.capacity} seats remaining
                      {ev.waitlist_count > 0 ? ` · ${ev.waitlist_count} waitlisted` : ''}
                    </Text>
                    {ev.reg_close_at && (
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                        Registration closes: {formatCollegeTime(ev.reg_close_at, tz)}
                      </Text>
                    )}
                  </View>
                </View>

                {ev.is_team_event && user?.role === 'student' && (
                  <TouchableOpacity
                    onPress={() => onOpenTeammates(ev.id)}
                    style={[styles.teammateBanner, { backgroundColor: '#7C3AED' }]}
                  >
                    <Ionicons name="people" size={22} color="#FFF" />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 15 }}>Look for Teammates</Text>
                      <Text style={{ color: '#EDE9FE', fontSize: 12 }}>
                        Find squad members ({ev.team_min_size}–{ev.team_max_size} per team)
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color="#FFF" />
                  </TouchableOpacity>
                )}

                {/* External Portal OR Student Registration */}
                {ev.external_reg_url ? (
                  <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.primary }]}>
                    <Text style={{ fontWeight: '800', color: theme.text, marginBottom: 6 }}>External Registration Portal</Text>
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                      onPress={() => void Linking.openURL(ev.external_reg_url!)}
                    >
                      <Text style={styles.primaryBtnText}>Open External Link</Text>
                    </TouchableOpacity>
                  </View>
                ) : user?.role === 'student' && !ev.is_cancelled ? (
                  <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 12 }]}>
                    {myStatus === 'confirmed' ? (
                      <View style={{ gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Ionicons name="checkmark-circle" size={24} color="#059669" />
                          <Text style={{ fontSize: 17, fontWeight: '900', color: '#059669' }}>Registration Confirmed</Text>
                        </View>
                        {myReg?.qr_payload ? (
                          <View
                            style={{
                              padding: 14,
                              borderRadius: 16,
                              borderWidth: 1,
                              borderColor: theme.border,
                              backgroundColor: theme.bgElevated,
                              alignItems: 'center',
                              gap: 8,
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '900', color: theme.text, letterSpacing: 0.4 }}>
                              EVENT REGISTRATION QR
                            </Text>
                            <View style={{ padding: 10, borderRadius: 12, backgroundColor: '#FFFFFF' }}>
                              <QrCodeSvg value={myReg.qr_payload} size={172} />
                            </View>
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: theme.text, textAlign: 'center' }}>
                              {ev.title}
                            </Text>
                            <Text style={{ fontSize: 11, color: theme.textMuted, textAlign: 'center' }}>
                              Status: CONFIRMED · {ev.od_eligible ? (myReg.od_marked ? 'OD Marked' : 'OD Eligible') : 'Standard Entry'}
                            </Text>
                            <Text style={{ fontSize: 10.5, color: theme.textMuted, textAlign: 'center' }}>
                              Unique to this event registration — present to your Club Head or Event Scanner at check-in.
                            </Text>
                          </View>
                        ) : null}
                        <TouchableOpacity
                          style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                          onPress={() => {
                            onClose();
                            onOpenWallet();
                          }}
                        >
                          <Text style={styles.primaryBtnText}>Open Boarding Pass in Wallet</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.outlineBtn, { borderColor: theme.danger }]}
                          onPress={() => void handleCancelMyReg()}
                          disabled={busy}
                        >
                          <Text style={{ color: theme.danger, fontWeight: '800' }}>
                            Cancel Registration ({ev.refund_allowed ? `Refundable up to ${ev.refund_cutoff_hours}h before` : 'Non-Refundable'})
                          </Text>
                        </TouchableOpacity>
                      </View>
                    ) : myStatus === 'pending_payment' ? (
                      <View style={{ gap: 10 }}>
                        <Text style={{ fontSize: 16, fontWeight: '900', color: '#7C3AED' }}>
                          Payment Pending — Seat Reserved
                        </Text>
                        {myReg?.reservation_expires_at && (
                          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                            Reservation expires {formatCollegeTime(myReg.reservation_expires_at, tz)}.
                          </Text>
                        )}
                        {myReg?.payment_order ? (
                          <TouchableOpacity
                            style={[styles.primaryBtn, { backgroundColor: '#2563EB' }]}
                            onPress={() =>
                              setCheckoutPayload({
                                kind: 'event',
                                title: ev.title,
                                order: myReg.payment_order!,
                                reservationExpiresAt: myReg.reservation_expires_at,
                              })
                            }
                          >
                            <Text style={styles.primaryBtnText}>
                              Complete Payment ({formatRupees(myReg.amount_paise, ev.currency)})
                            </Text>
                          </TouchableOpacity>
                        ) : (
                          <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                            Check Wallet or cancel and re-register if your payment session closed.
                          </Text>
                        )}
                        <TouchableOpacity
                          style={[styles.outlineBtn, { borderColor: theme.danger }]}
                          onPress={() => void handleCancelMyReg()}
                          disabled={busy}
                        >
                          <Text style={{ color: theme.danger, fontWeight: '800' }}>Cancel Held Seat</Text>
                        </TouchableOpacity>
                      </View>
                    ) : myStatus === 'waitlist_offered' ? (
                      <View style={{ gap: 10 }}>
                        <Text style={{ fontSize: 16, fontWeight: '900', color: '#059669' }}>
                          Seat Offered from Waitlist!
                        </Text>
                        {myReg?.reservation_expires_at && (
                          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                            Respond before {formatCollegeTime(myReg.reservation_expires_at, tz)}.
                          </Text>
                        )}
                        <TouchableOpacity
                          style={[styles.primaryBtn, { backgroundColor: '#059669' }]}
                          onPress={() => void handleAcceptWaitlistOffer()}
                          disabled={busy}
                        >
                          <Text style={styles.primaryBtnText}>Accept Offered Seat</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.outlineBtn, { borderColor: theme.danger }]}
                          onPress={() => void handleCancelMyReg()}
                          disabled={busy}
                        >
                          <Text style={{ color: theme.danger, fontWeight: '800' }}>Decline / Leave Waitlist</Text>
                        </TouchableOpacity>
                      </View>
                    ) : myStatus === 'waitlisted' ? (
                      <View style={{ gap: 10 }}>
                        <Text style={{ fontSize: 16, fontWeight: '900', color: '#8B5CF6' }}>
                          You Are on the Waitlist
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                          No payment is taken while waitlisted. You’ll be notified immediately if a seat opens.
                        </Text>
                        <TouchableOpacity
                          style={[styles.outlineBtn, { borderColor: theme.danger }]}
                          onPress={() => void handleCancelMyReg()}
                          disabled={busy}
                        >
                          <Text style={{ color: theme.danger, fontWeight: '800' }}>Leave Waitlist</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View style={{ gap: 12 }}>
                        {(ev.form_schema_json || []).map((q, idx) => {
                          const key = String(q.key || `q_${idx}`);
                          return (
                            <View key={key}>
                              <Text style={{ fontWeight: '700', fontSize: 12.5, color: theme.text, marginBottom: 4 }}>
                                {q.label || key} {q.required ? '*' : ''}
                              </Text>
                              <TextInput
                                value={answers[key] || ''}
                                onChangeText={(txt) => setAnswers((p) => ({ ...p, [key]: txt }))}
                                placeholder="Your answer..."
                                placeholderTextColor={theme.textMuted}
                                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                              />
                            </View>
                          );
                        })}

                        <View style={[styles.termsBox, { borderColor: ev.refund_allowed ? theme.border : '#DC2626' }]}>
                          <Text style={{ fontWeight: '900', fontSize: 12, color: theme.text }}>
                            CANCELLATION & REFUND POLICY
                          </Text>
                          <Text style={{ fontSize: 12, color: theme.textMuted }}>
                            {ev.refund_allowed
                              ? `Refunds allowed up to ${ev.refund_cutoff_hours} hours before event start.`
                              : 'Paid tickets for this event are NON-REFUNDABLE upon student cancellation.'}
                          </Text>
                        </View>

                        {ev.seats_remaining > 0 || ev.waitlist_enabled ? (
                          <TouchableOpacity
                            style={[
                              styles.primaryBtn,
                              { backgroundColor: ev.seats_remaining > 0 ? theme.primary : '#7C3AED' },
                            ]}
                            onPress={() => void handleRegister()}
                            disabled={busy}
                          >
                            {busy ? (
                              <ActivityIndicator color="#FFF" />
                            ) : (
                              <Text style={styles.primaryBtnText}>
                                {ev.seats_remaining <= 0
                                  ? 'Join Waitlist (Auto-Waitlist · No Payment Now)'
                                  : ev.price_paise > 0
                                    ? `Reserve Seat & Pay ${formatRupees(ev.price_paise, ev.currency)}`
                                    : 'Confirm Free Registration'}
                              </Text>
                            )}
                          </TouchableOpacity>
                        ) : (
                          <Text style={{ color: theme.danger, fontWeight: '800', textAlign: 'center' }}>
                            Event Capacity Reached (Waitlist Disabled)
                          </Text>
                        )}
                      </View>
                    )}
                  </View>
                ) : null}

                {/* Manager Event Danger Action (Delete / Cancel) */}
                {canManageEvent && !ev.is_cancelled && (
                  <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                    <Text style={{ fontWeight: '900', color: theme.text }}>Event Manager Actions</Text>
                    <TouchableOpacity
                      style={[styles.outlineBtn, { borderColor: theme.danger }]}
                      onPress={async () => {
                        setBusy(true);
                        try {
                          const r = await eventsApi.deleteOrCancelEvent(ev.id);
                          setBanner({ kind: 'ok', text: `Event ${r.result}.` });
                          onChanged();
                          if (r.result === 'deleted') onClose();
                          else await loadEvent();
                        } catch (e: any) {
                          setBanner({ kind: 'error', text: e.message || 'Could not cancel/delete event.' });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      disabled={busy}
                    >
                      <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 13 }}>
                        Cancel / Delete Event
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {/* TAB 2: REGISTRATION SHEET, SNAPSHOTS & AUTHENTICATED EXPORTS */}
            {tab === 'sheet' && (
              <View style={{ gap: 14 }}>
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                      Registrations ({sheetRows.length})
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <TouchableOpacity
                        onPress={() => void handleExport('csv')}
                        style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>CSV</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => void handleExport('xlsx')}
                        style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>XLSX</Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  <TextInput
                    value={sheetSearch}
                    onChangeText={setSheetSearch}
                    placeholder="Search registrants by name or email..."
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                  />

                  {canManageEvent && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <TextInput
                        value={snapshotNote}
                        onChangeText={setSnapshotNote}
                        placeholder="Snapshot note (e.g. Before Day 1 check-in)"
                        placeholderTextColor={theme.textMuted}
                        style={[styles.input, { flex: 1, paddingVertical: 8, color: theme.text, borderColor: theme.border }]}
                      />
                      <TouchableOpacity
                        style={[styles.miniBtn, { backgroundColor: theme.accent, justifyContent: 'center' }]}
                        onPress={async () => {
                          try {
                            await eventsApi.createSheetSnapshot(ev.id, snapshotNote);
                            setSnapshotNote('');
                            setBanner({ kind: 'ok', text: 'Saved new sheet version snapshot.' });
                            await loadHostTab('sheet');
                          } catch (e: any) {
                            setBanner({ kind: 'error', text: e.message });
                          }
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Snapshot</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {sheetRows.map((row) => (
                    <View key={row.id} style={[styles.sheetRow, { borderColor: theme.border }]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>
                          {row.user_name || 'Student'}
                        </Text>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: theme.primary }}>
                          {row.status} {row.od_marked ? '· OD ✓' : ''}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{row.user_email}</Text>

                      {editingRowId === row.id ? (
                        <View style={{ gap: 8, marginTop: 8 }}>
                          <TextInput
                            value={editingNote}
                            onChangeText={setEditingNote}
                            placeholder="Sheet notes..."
                            placeholderTextColor={theme.textMuted}
                            style={[styles.input, { paddingVertical: 7, color: theme.text, borderColor: theme.border }]}
                          />
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>OD Marked</Text>
                              <Switch value={editingOd} onValueChange={setEditingOd} />
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              <TouchableOpacity
                                onPress={() => setEditingRowId(null)}
                                style={[styles.miniBtn, { backgroundColor: theme.bgElevated }]}
                              >
                                <Text style={{ color: theme.textMuted, fontWeight: '700', fontSize: 12 }}>Cancel</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                                onPress={async () => {
                                  try {
                                    await eventsApi.updateRegistrationRow(ev.id, row.id, {
                                      sheet_notes: editingNote,
                                      od_marked: editingOd,
                                    });
                                    setEditingRowId(null);
                                    await loadHostTab('sheet');
                                  } catch (e: any) {
                                    setBanner({ kind: 'error', text: e.message });
                                  }
                                }}
                              >
                                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Save</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                      ) : (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                          <Text style={{ fontSize: 12, color: theme.textMuted, flex: 1 }}>
                            Notes: {row.sheet_notes || '—'}
                          </Text>
                          {canManageEvent && (
                            <TouchableOpacity
                              onPress={() => {
                                setEditingRowId(row.id);
                                setEditingNote(row.sheet_notes || '');
                                setEditingOd(Boolean(row.od_marked));
                              }}
                            >
                              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Edit</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
                    </View>
                  ))}
                </View>

                {/* Sheet Versions & Safe Restore */}
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
                  <Text style={{ fontWeight: '900', fontSize: 15, color: theme.text }}>
                    Version History ({versions.length})
                  </Text>
                  {versions.length === 0 ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      Save a snapshot above before bulk edits to create a restore point.
                    </Text>
                  ) : (
                    versions.map((v) => (
                      <View key={v.id} style={[styles.sheetRow, { borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontWeight: '800', color: theme.text }}>
                            v{v.version_number} {v.note ? `· ${v.note}` : ''}
                          </Text>
                          <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                            {formatCollegeTime(v.created_at, tz)}
                          </Text>
                        </View>
                        {canManageEvent && (
                          <TouchableOpacity
                            style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                            onPress={async () => {
                              try {
                                const restored = await eventsApi.restoreSheetVersion(ev.id, v.id);
                                setBanner({
                                  kind: 'ok',
                                  text: `Restored v${v.version_number} as new snapshot v${restored.version_number}.`,
                                });
                                await loadHostTab('sheet');
                              } catch (e: any) {
                                setBanner({ kind: 'error', text: e.message });
                              }
                            }}
                          >
                            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11.5 }}>Restore</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ))
                  )}
                </View>
              </View>
            )}

            {/* TAB 3: LIVE QR SCANNER, SCANNER ROSTER & OD EXPORT */}
            {tab === 'scanner' && (
              <View style={{ gap: 14 }}>
                <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
                  <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                    QR Attendance & OD Verification
                  </Text>
                  {user?.role === 'college_admin' ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                      College Administrators have read-only oversight here. Event managers assign Students or Faculty as Event Scanners.
                    </Text>
                  ) : (
                    <>
                      {isClubHeadForEvent && (
                        <TouchableOpacity
                          style={[styles.primaryBtn, { backgroundColor: '#0284C7', flexDirection: 'row', gap: 8 }]}
                          onPress={() => setShowHeadQrScanner(true)}
                        >
                          <Ionicons name="scan-outline" size={18} color="#FFF" />
                          <Text style={styles.primaryBtnText}>Open Club Head Event QR Scanner</Text>
                        </TouchableOpacity>
                      )}
                      {canScanThisEvent && (
                        <TouchableOpacity
                          style={[styles.primaryBtn, { backgroundColor: '#0284C7', flexDirection: 'row', gap: 8 }]}
                          onPress={() => setShowQrScanner(true)}
                        >
                          <Ionicons name="qr-code-outline" size={18} color="#FFF" />
                          <Text style={styles.primaryBtnText}>Open Live Camera QR Scanner</Text>
                        </TouchableOpacity>
                      )}
                      {canManageEvent && (
                        <TouchableOpacity
                          style={[styles.outlineBtn, { borderColor: theme.primary }]}
                          onPress={() => setShowScannerRoster(true)}
                        >
                          <Text style={{ color: theme.primary, fontWeight: '800' }}>
                            Manage Assigned Event Scanners
                          </Text>
                        </TouchableOpacity>
                      )}
                    </>
                  )}
                  <TouchableOpacity
                    style={[styles.outlineBtn, { borderColor: '#059669' }]}
                    onPress={() => void handleExport('od')}
                  >
                    <Text style={{ color: '#059669', fontWeight: '800' }}>Export OD Attendance CSV</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* TAB 4: COUNT-ONLY EVENT ANALYTICS (Backend V1 — replaces unsupported Revenue Ledger) */}
            {tab === 'analytics' && analytics && (
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 12 }]}>
                <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                  Event Registration & Attendance Analytics
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                  Backend V1 reports aggregate seat and attendance counts (student payment ledger details remain private).
                </Text>
                <View style={styles.statsGrid}>
                  {[
                    { label: 'Confirmed', val: analytics.confirmed_registrations, color: '#10B981' },
                    { label: 'Attended', val: analytics.attended_count, color: '#0284C7' },
                    { label: 'Pending Pay', val: analytics.pending_payment_registrations, color: '#7C3AED' },
                    { label: 'Waitlisted', val: analytics.waitlisted_registrations, color: '#F59E0B' },
                    { label: 'Cancelled', val: analytics.cancelled_registrations, color: '#64748B' },
                    { label: 'Refunded', val: analytics.refunded_registrations, color: '#EF4444' },
                  ].map((s) => (
                    <View key={s.label} style={[styles.statMini, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
                      <Text style={{ fontSize: 11, color: theme.textMuted, fontWeight: '700' }}>{s.label}</Text>
                      <Text style={{ fontSize: 20, fontWeight: '900', color: s.color, marginTop: 2 }}>{s.val}</Text>
                    </View>
                  ))}
                </View>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                  Capacity: {analytics.capacity} · Total Records: {analytics.total_registration_records}
                </Text>
              </View>
            )}
          </ScrollView>
        )}

        {/* Real Backend V1 Razorpay Checkout Modal */}
        <RazorpayCheckoutModal
          visible={Boolean(checkoutPayload)}
          payload={checkoutPayload}
          onClose={() => setCheckoutPayload(null)}
          onConfirmed={(res) => {
            setCheckoutPayload(null);
            // STRICT GATE: launch 3D Parachute ONLY after Backend V1 confirms `status === "confirmed"`!
            if (res.status === 'confirmed') {
              setShowParachute(true);
            }
          }}
          onFailedOrCancelled={(msg) => {
            setCheckoutPayload(null);
            setBanner({ kind: 'error', text: msg });
            void loadEvent();
            onChanged();
          }}
        />

        {/* Signature 3.6s 3D Parachute Booking Confirmation */}
        <ParachuteBookingOverlay
          visible={showParachute}
          isDark={theme.isDark}
          eventTitle={ev?.title || ''}
          clubName={ev?.club_name || ''}
          qrEnabled={Boolean(ev?.od_eligible || myReg?.qr_payload)}
          onFinish={() => {
            setShowParachute(false);
            void loadEvent();
            onChanged();
            bumpDomain('events', 'wallet');
            onClose();
            onOpenWallet();
          }}
        />

        {/* Live Camera QR Scanner Modal (I1-C1) */}
        <QrCameraScannerModal
          visible={showQrScanner}
          eventId={ev?.id || null}
          eventTitle={ev?.title}
          onClose={() => setShowQrScanner(false)}
          onAttendanceRecorded={() => {
            if (tab === 'sheet') void loadHostTab('sheet');
            if (tab === 'analytics') void loadHostTab('analytics');
          }}
        />

        {/* Club Head Event-Specific QR & Student ID Scanner */}
        <ClubHeadStudentQrScannerModal
          visible={showHeadQrScanner}
          clubId={ev?.club_id || null}
          clubName={ev?.club_name || undefined}
          defaultEventId={ev?.id || null}
          lockEvent
          onClose={() => setShowHeadQrScanner(false)}
          onAttendanceRecorded={() => {
            if (tab === 'sheet') void loadHostTab('sheet');
            if (tab === 'analytics') void loadHostTab('analytics');
          }}
        />

        {/* Scanner Roster Modal (I1-C1) */}
        <ScannerRosterModal
          visible={showScannerRoster}
          eventId={ev?.id || null}
          eventTitle={ev?.title}
          canManage={canManageEvent && user?.role !== 'college_admin'}
          onClose={() => setShowScannerRoster(false)}
        />

        {/* Edit Event Modal (I1-B9) */}
        <CreateEventModal
          visible={showEditEvent}
          editEvent={ev}
          onClose={() => setShowEditEvent(false)}
          onSaved={() => {
            void loadEvent();
            onChanged();
            bumpDomain('events');
          }}
        />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalBackdrop: { flex: 1 },
  podShell: { flex: 1, overflow: 'hidden' },
  podGlassShell: {
    borderRadius: 28,
    borderWidth: 1.4,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    ...(Platform.OS === 'web'
      ? {
          shadowColor: '#000',
          shadowOpacity: 0.28,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 10 },
        }
      : { elevation: 14 }),
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 48,
    paddingBottom: 14,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 38,
    borderRadius: 12,
    flexShrink: 0,
    alignSelf: 'flex-start',
    zIndex: 10,
  },
  subTabRow: { flexDirection: 'row', borderBottomWidth: 1, paddingHorizontal: 8 },
  subTab: { flex: 1, paddingVertical: 11, alignItems: 'center' },
  body: { padding: 16, paddingBottom: 48, maxWidth: 680, width: '100%', alignSelf: 'center' },
  card: { borderRadius: 22, padding: 17, borderWidth: 1.2 },
  tagChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  metaGrid: { marginTop: 12, gap: 6 },
  teammateBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 22 },
  termsBox: { borderWidth: 1.5, borderRadius: 14, padding: 12, gap: 4 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  primaryBtn: { borderRadius: 14, paddingVertical: 14, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  outlineBtn: { borderRadius: 14, paddingVertical: 12, alignItems: 'center', borderWidth: 1.5 },
  banner: { padding: 12, borderRadius: 14, marginBottom: 12 },
  miniBtn: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10 },
  sheetRow: { borderTopWidth: 1, paddingTop: 10, marginTop: 4 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  statMini: { width: '31%', minWidth: 96, padding: 12, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
});
