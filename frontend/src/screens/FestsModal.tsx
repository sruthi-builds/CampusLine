import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ApiError, formatCollegeTime, formatRupees, getUserTimezone } from '../api/http';
import { eventsApi } from '../api/services/eventsApi';
import {
  FestAnalyticsOut,
  FestConflictsOut,
  FestOut,
  festsSocialApi,
} from '../api/services/festsSocialApi';
import { paymentsWalletApi } from '../api/services/paymentsWalletApi';
import type { EventOut, FestPassPurchaseOut, PaymentOrderOut } from '../api/types';
import { DateTimeField } from '../components/DateTimeField';
import { FestPassDetailModal, getFestPassBadge } from '../components/FestPassDetailModal';
import { FestQrScannerModal } from '../components/FestQrScannerModal';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { QrCodeSvg } from '../components/QrCodeSvg';
import { CheckoutModalPayload, RazorpayCheckoutModal } from '../components/RazorpayCheckoutModal';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  onClose: () => void;
  onOpenEvent: (eventId: string) => void;
}

type FestTab = 'discover' | 'my_passes';

function computeLocalClashes(
  subEvents: FestOut['sub_events'],
  selectedIds: string[]
): string[] {
  const picked = subEvents
    .filter((e) => selectedIds.includes(e.id))
    .sort((a, b) => a.start_at.localeCompare(b.start_at));
  const out: string[] = [];
  for (let i = 0; i < picked.length; i++) {
    for (let j = i + 1; j < picked.length; j++) {
      if (new Date(picked[i].end_at).getTime() > new Date(picked[j].start_at).getTime()) {
        out.push(`${picked[i].title} overlaps with ${picked[j].title}`);
      }
    }
  }
  return out;
}

/**
 * P1 Fests Hub (Backend V1 `/api/v1/fests*`).
 * - Single general-admission common pass model (multi-tier pass creation is disabled / 409 in V1).
 * - Inline sub-event selection with real-time + server clash detection.
 * - Authentic Razorpay Test Mode checkout (`POST /payments/fest-confirm`, `/fest-fail`, `/payments/status`).
 * - Strictly gates confirmed pass display on server `status === "confirmed"` (never fabricates fake QR).
 * - Enforces BL-05 safeguards: warns about non-repurchase before cancelling & hides Cancel post-start.
 * - Excludes `/fests/{id}/coordinators` due to Backend V1 PG RLS bug (BL-01).
 */
export const FestsModal: React.FC<Props> = ({ visible, onClose, onOpenEvent }) => {
  const { theme } = useTheme();
  const { user, offlineMode } = useAuth();
  const { bumpDomain, domainTicks } = useSync();
  const tz = getUserTimezone(user);

  const isStudent = user?.role === 'student';
  const isCollegeAdmin = user?.role === 'college_admin';
  const isFacultyOrAdmin = user?.role === 'faculty' || user?.role === 'college_admin';
  const isFounder = user?.role === 'founder';

  const [tab, setTab] = useState<FestTab>('discover');
  const [fests, setFests] = useState<FestOut[]>([]);
  const [selectedFestId, setSelectedFestId] = useState<string | null>(null);
  const [myPasses, setMyPasses] = useState<FestPassPurchaseOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // Student pass purchase state
  const [pickedSubEvents, setPickedSubEvents] = useState<string[]>([]);
  const [serverClashes, setServerClashes] = useState<string[]>([]);
  const [purchasing, setPurchasing] = useState(false);
  const [checkoutPayload, setCheckoutPayload] = useState<CheckoutModalPayload | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [detailPass, setDetailPass] = useState<FestPassPurchaseOut | null>(null);
  const [showScanner, setShowScanner] = useState(false);
  const purchaseAttemptRef = React.useRef<{ passId: string; key: string } | null>(null);

  // Admin Create / Edit Fest drawer
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [fName, setFName] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fStart, setFStart] = useState<string | null>(null);
  const [fEnd, setFEnd] = useState<string | null>(null);
  const [fRegClose, setFRegClose] = useState<string | null>(null);
  const [fOdPerDay, setFOdPerDay] = useState(true);
  const [fMaxSubPerClub, setFMaxSubPerClub] = useState('');
  const [fIsPaid, setFIsPaid] = useState(false);
  const [fPriceRs, setFPriceRs] = useState('250');
  const [fCapacity, setFCapacity] = useState('500');
  const [fPublished, setFPublished] = useState(true);
  const [fSaving, setFSaving] = useState(false);
  const [conflicts, setConflicts] = useState<FestConflictsOut | null>(null);
  const [checkingConflicts, setCheckingConflicts] = useState(false);

  // Admin Analytics, Sub-Event Linker & OD export
  const [analytics, setAnalytics] = useState<FestAnalyticsOut | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [showLinkPicker, setShowLinkPicker] = useState(false);
  const [collegeEvents, setCollegeEvents] = useState<EventOut[]>([]);
  const [linkingEventId, setLinkingEventId] = useState<string | null>(null);
  const [exportingOd, setExportingOd] = useState(false);

  const selectedFest = useMemo(
    () => fests.find((f) => f.id === selectedFestId) || fests[0] || null,
    [fests, selectedFestId]
  );

  const localClashes = useMemo(
    () => (selectedFest ? computeLocalClashes(selectedFest.sub_events, pickedSubEvents) : []),
    [selectedFest, pickedSubEvents]
  );

  const loadAll = useCallback(async () => {
    if (!user || isFounder) return;
    setLoading(true);
    setError(null);
    try {
      const [rawFests, passList] = await Promise.all([
        festsSocialApi.listFests(),
        festsSocialApi.listMyFestPasses().catch(() => [] as FestPassPurchaseOut[]),
      ]);
      const nowMs = Date.now();
      const festList = isCollegeAdmin
        ? rawFests
        : rawFests.filter((f) => new Date(f.end_at).getTime() >= nowMs);
      setFests(festList);
      setMyPasses(passList);
      setSelectedFestId((prev) =>
        prev && festList.some((f) => f.id === prev) ? prev : festList[0]?.id || null
      );
    } catch (e: any) {
      setError(
        e instanceof ApiError && e.isNetworkError
          ? 'You appear to be offline. Connect to load college fests.'
          : e?.message || 'Could not load college fests.'
      );
    } finally {
      setLoading(false);
    }
  }, [user, isFounder]);

  useEffect(() => {
    if (visible) {
      setBanner(null);
      setServerClashes([]);
      setConfirmCancelId(null);
      loadAll();
    }
  }, [visible, loadAll, domainTicks.fests]);

  // Load count-only analytics for college_admin when selected fest changes
  useEffect(() => {
    if (!visible || !selectedFest || !isCollegeAdmin) {
      setAnalytics(null);
      return;
    }
    let active = true;
    setAnalyticsLoading(true);
    festsSocialApi
      .getFestAnalytics(selectedFest.id)
      .then((res) => {
        if (active) setAnalytics(res);
      })
      .catch(() => {
        if (active) setAnalytics(null);
      })
      .finally(() => {
        if (active) setAnalyticsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, selectedFest?.id, isCollegeAdmin]);

  // Live conflict check in Create/Edit fest form (debounced 300ms)
  useEffect(() => {
    if (!editorMode || !isCollegeAdmin || !fStart || !fEnd) {
      setConflicts(null);
      return;
    }
    if (new Date(fEnd).getTime() <= new Date(fStart).getTime()) {
      setConflicts(null);
      return;
    }
    const timer = setTimeout(async () => {
      setCheckingConflicts(true);
      try {
        const res = await festsSocialApi.checkFestConflicts({
          start_at: fStart,
          end_at: fEnd,
          exclude_fest_id: editorMode === 'edit' ? selectedFest?.id : undefined,
        });
        setConflicts(res);
      } catch {
        setConflicts(null);
      } finally {
        setCheckingConflicts(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [editorMode, isCollegeAdmin, fStart, fEnd, selectedFest?.id]);

  const openCreateEditor = () => {
    const start = new Date(Date.now() + 7 * 86400000);
    start.setHours(9, 0, 0, 0);
    const end = new Date(start.getTime() + 2 * 86400000);
    end.setHours(21, 0, 0, 0);
    setFName('');
    setFDesc('');
    setFStart(start.toISOString());
    setFEnd(end.toISOString());
    setFRegClose(new Date(start.getTime() - 86400000).toISOString());
    setFOdPerDay(true);
    setFMaxSubPerClub('');
    setFIsPaid(false);
    setFPriceRs('250');
    setFCapacity('500');
    setFPublished(true);
    setConflicts(null);
    setEditorMode('create');
  };

  const openEditEditor = (fest: FestOut) => {
    setFName(fest.name);
    setFDesc(fest.description || '');
    setFStart(fest.start_at);
    setFEnd(fest.end_at);
    setFRegClose(fest.reg_close_at);
    setFOdPerDay(fest.od_per_day);
    setFIsPaid(fest.is_paid);
    setFPriceRs(String(Math.round((fest.pass_price_paise || 0) / 100)));
    setFCapacity(String(fest.pass_capacity || 500));
    setFPublished(fest.is_published);
    setConflicts(null);
    setEditorMode('edit');
  };

  const saveFest = async () => {
    if (fName.trim().length < 2) {
      setBanner({ ok: false, text: 'Fest name must be at least 2 characters.' });
      return;
    }
    if (!fStart || !fEnd || new Date(fEnd).getTime() <= new Date(fStart).getTime()) {
      setBanner({ ok: false, text: 'Fest end time must be after start time.' });
      return;
    }
    if (fRegClose && new Date(fRegClose).getTime() > new Date(fEnd).getTime()) {
      setBanner({ ok: false, text: 'Registration deadline cannot be after the fest ends.' });
      return;
    }
    setFSaving(true);
    setBanner(null);
    try {
      if (editorMode === 'create') {
        const cap = Math.max(1, parseInt(fCapacity, 10) || 500);
        const pricePaise = fIsPaid ? Math.round((parseFloat(fPriceRs) || 0) * 100) : 0;
        if (fIsPaid && pricePaise <= 0) {
          setBanner({ ok: false, text: 'Paid fests must have a pass price greater than ₹0.' });
          setFSaving(false);
          return;
        }
        const maxSub = fMaxSubPerClub.trim() ? parseInt(fMaxSubPerClub, 10) : null;
        const created = await festsSocialApi.createFest({
          name: fName.trim(),
          description: fDesc.trim(),
          start_at: fStart,
          end_at: fEnd,
          reg_close_at: fRegClose,
          od_per_day: fOdPerDay,
          max_sub_events_per_club: maxSub && maxSub > 0 ? maxSub : null,
          is_paid: fIsPaid,
          pass_price_paise: pricePaise,
          pass_capacity: cap,
          is_published: fPublished,
        });
        setSelectedFestId(created.id);
        setBanner({ ok: true, text: `Fest "${created.name}" created with its General Admission Pass.` });
      } else if (editorMode === 'edit' && selectedFest) {
        await festsSocialApi.updateFest(selectedFest.id, {
          name: fName.trim(),
          description: fDesc.trim(),
          start_at: fStart,
          end_at: fEnd,
          reg_close_at: fRegClose || undefined,
          clear_reg_close_at: !fRegClose,
          od_per_day: fOdPerDay,
          is_published: fPublished,
        });
        setBanner({ ok: true, text: 'Fest updated.' });
      }
      setEditorMode(null);
      bumpDomain('fests');
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not save fest.' });
    } finally {
      setFSaving(false);
    }
  };

  const handlePurchasePass = async (fest: FestOut) => {
    const pass = fest.passes[0];
    if (!pass) {
      setBanner({ ok: false, text: 'No pass is configured for this fest.' });
      return;
    }
    setPurchasing(true);
    setBanner(null);
    setServerClashes([]);
    try {
      if (!purchaseAttemptRef.current || purchaseAttemptRef.current.passId !== pass.id) {
        purchaseAttemptRef.current = {
          passId: pass.id,
          key: `fp_${pass.id.slice(0, 8)}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        };
      }
      const res = await festsSocialApi.purchaseFestPass(
        pass.id,
        pickedSubEvents,
        purchaseAttemptRef.current.key
      );
      if (Array.isArray(res.time_clashes) && res.time_clashes.length > 0) {
        setServerClashes(res.time_clashes);
      }
      if (res.status === 'confirmed') {
        purchaseAttemptRef.current = null;
        setBanner({ ok: true, text: 'Fest Pass confirmed! View it under My Passes or Wallet.' });
        bumpDomain('fests', 'wallet');
        await loadAll();
      } else if (res.status === 'pending_payment' && res.payment_order) {
        const orderOut: PaymentOrderOut = {
          id: res.id,
          registration_id: res.id,
          provider: res.payment_order.provider,
          provider_order_id: res.payment_order.provider_order_id,
          amount_paise: res.payment_order.amount_paise,
          currency: res.payment_order.currency || 'INR',
          status: 'created',
          razorpay_key_id: res.payment_order.razorpay_key_id,
        };
        setCheckoutPayload({
          kind: 'fest',
          title: `${fest.name} · ${pass.name}`,
          order: orderOut,
          reservationExpiresAt:
            res.reservation_expires_at || new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        });
      } else {
        setBanner({ ok: true, text: `Fest pass status: ${res.status}.` });
        await loadAll();
      }
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not initiate fest pass purchase.' });
    } finally {
      setPurchasing(false);
    }
  };

  const handleCheckPaymentStatus = async (purchase: FestPassPurchaseOut) => {
    if (!purchase.provider_order_id) return;
    setActionBusyId(purchase.id);
    setBanner(null);
    try {
      const st = await paymentsWalletApi.getPaymentStatus(purchase.provider_order_id);
      if (st.confirmed || st.status === 'confirmed') {
        setBanner({ ok: true, text: 'Backend confirmed payment! Your fest pass is active.' });
        bumpDomain('fests', 'wallet');
      } else {
        setBanner({ ok: false, text: `Current server payment status: ${st.status}.` });
      }
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not check payment status.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleReleasePendingHold = async (purchase: FestPassPurchaseOut) => {
    if (!purchase.provider_order_id) return;
    setActionBusyId(purchase.id);
    setBanner(null);
    try {
      const res = await paymentsWalletApi.failFestPassPayment(purchase.provider_order_id, 'cancelled_by_user');
      setBanner({
        ok: true,
        text: res.seat_released
          ? 'Pending payment hold released and marked expired.'
          : `Order status: ${res.status}.`,
      });
      bumpDomain('fests', 'wallet');
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not release payment hold.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancelPass = async (purchaseId: string) => {
    setActionBusyId(purchaseId);
    setBanner(null);
    try {
      const res = await festsSocialApi.cancelFestPassPurchase(purchaseId);
      setConfirmCancelId(null);
      setBanner({
        ok: true,
        text:
          res.status === 'refunded'
            ? `Fest pass refunded${res.refund_id ? ` (Ref: ${res.refund_id})` : ''}.`
            : `Fest pass cancelled (status: ${res.status}).`,
      });
      bumpDomain('fests', 'wallet');
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not cancel fest pass.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const openSubEventLinker = async () => {
    setShowLinkPicker(true);
    try {
      const list = await eventsApi.listEvents({});
      setCollegeEvents(Array.isArray(list) ? list : []);
    } catch {
      setCollegeEvents([]);
    }
  };

  const handleLinkSubEvent = async (eventId: string) => {
    if (!selectedFest) return;
    setLinkingEventId(eventId);
    setBanner(null);
    try {
      await festsSocialApi.linkFestSubEvent(selectedFest.id, eventId);
      setBanner({ ok: true, text: 'Sub-event linked to fest.' });
      setShowLinkPicker(false);
      bumpDomain('fests');
      await loadAll();
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not link sub-event.' });
    } finally {
      setLinkingEventId(null);
    }
  };

  const handleExportOd = async (fest: FestOut) => {
    setExportingOd(true);
    setBanner(null);
    try {
      const slug = fest.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) || 'fest';
      await festsSocialApi.exportFestOdCsv(fest.id, slug);
      setBanner({ ok: true, text: 'OD sheet CSV exported.' });
    } catch (e: any) {
      setBanner({ ok: false, text: e?.message || 'Could not export OD CSV.' });
    } finally {
      setExportingOd(false);
    }
  };

  const commonPass = selectedFest?.passes[0] || null;
  const existingPurchaseForSelectedPass = commonPass
    ? myPasses.find(
        (p) =>
          p.pass_id === commonPass.id &&
          (p.status === 'confirmed' ||
            (p.status === 'pending_payment' && p.pass_state !== 'expired'))
      )
    : undefined;
  const regClosed = Boolean(
    selectedFest?.reg_close_at && Date.now() > new Date(selectedFest.reg_close_at).getTime()
  );

  // Map pass_id -> fest start_at so BL-05 hides Cancel after fest starts
  const festStartByPassId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of fests) {
      for (const p of f.passes) map[p.id] = f.start_at;
    }
    return map;
  }, [fests]);

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose} accessibilityLabel="Close Fests Hub">
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: '#7C3AED', letterSpacing: 1.2 }}>
              COLLEGE-WIDE FESTS · {tz}
            </Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Fests Hub</Text>
          </View>
          {isCollegeAdmin && !offlineMode && (
            <TouchableOpacity
              onPress={() => (editorMode ? setEditorMode(null) : openCreateEditor())}
              style={styles.addBtn}
            >
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>
                {editorMode ? 'Close Form' : '+ Fest'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {isFounder ? (
          <View style={styles.center}>
            <Ionicons name="sparkles-outline" size={38} color={theme.textMuted} />
            <Text style={{ color: theme.text, fontWeight: '900', fontSize: 16, marginTop: 10 }}>
              College member account required
            </Text>
            <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 6 }}>
              Founder accounts are not scoped to a single college and cannot access college fests.
            </Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={styles.body}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={loadAll} tintColor="#7C3AED" />}
          >
            {/* Tab Switcher: Discover vs My Passes */}
            <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={styles.tabRow}>
              {[
                { key: 'discover' as const, label: `Fests (${fests.length})` },
                { key: 'my_passes' as const, label: `My Passes (${myPasses.length})` },
              ].map((t) => (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setTab(t.key)}
                  style={[styles.tabBtn, tab === t.key && { backgroundColor: '#7C3AED' }]}
                >
                  <Text style={{ color: tab === t.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 13 }}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </LiquidGlassCard>

            {offlineMode && (
              <Text style={{ color: theme.warning, fontWeight: '800', fontSize: 12 }}>
                Offline mode — purchasing and editing fests require a network connection.
              </Text>
            )}

            {banner && (
              <View
                style={[
                  styles.bannerBox,
                  {
                    backgroundColor: banner.ok ? 'rgba(5,150,105,0.14)' : 'rgba(220,38,38,0.14)',
                    borderColor: banner.ok ? '#059669' : '#DC2626',
                  },
                ]}
              >
                <Text style={{ color: banner.ok ? theme.success : theme.danger, fontWeight: '800', fontSize: 12.5 }}>
                  {banner.text}
                </Text>
              </View>
            )}

            {error && (
              <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={{ padding: 14, gap: 6 }}>
                <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 13 }}>{error}</Text>
                <TouchableOpacity onPress={loadAll}>
                  <Text style={{ color: theme.primary, fontWeight: '900' }}>Retry</Text>
                </TouchableOpacity>
              </LiquidGlassCard>
            )}

            {/* College Admin Create / Edit Fest Form */}
            {editorMode && isCollegeAdmin && (
              <LiquidGlassCard isDark={theme.isDark} radius={20} accentBorder="#7C3AED" contentStyle={{ padding: 16, gap: 10 }}>
                <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
                  {editorMode === 'create' ? 'Launch College-Wide Fest' : 'Edit Fest Details'}
                </Text>
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                  Backend V1 provisions one General Admission Pass (Free or Paid) per fest. Multi-tier passes are disabled in V1.
                </Text>
                <TextInput
                  value={fName}
                  onChangeText={setFName}
                  placeholder="Fest Name (e.g. SNU Equinox 2026)"
                  maxLength={160}
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                />
                <TextInput
                  value={fDesc}
                  onChangeText={setFDesc}
                  placeholder="Description (optional)"
                  maxLength={2000}
                  multiline
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated, minHeight: 64 }]}
                />
                <DateTimeField label="Fest Starts" valueIso={fStart} onChangeIso={setFStart} timeZone={tz} />
                <DateTimeField label="Fest Ends" valueIso={fEnd} onChangeIso={setFEnd} timeZone={tz} />
                <DateTimeField label="Registration Closes (optional)" valueIso={fRegClose} onChangeIso={setFRegClose} timeZone={tz} allowClear />

                {checkingConflicts && (
                  <Text style={{ fontSize: 11.5, color: theme.textMuted }}>Checking campus schedule conflicts…</Text>
                )}
                {conflicts?.has_conflicts && (
                  <View style={[styles.warnBox, { borderColor: '#D97706' }]}>
                    <Text style={{ fontWeight: '900', color: '#D97706', fontSize: 12 }}>
                      Schedule Overlap Warning ({conflicts.conflicts.length})
                    </Text>
                    {conflicts.conflicts.slice(0, 4).map((c) => (
                      <Text key={`${c.kind}-${c.id}`} style={{ fontSize: 11.5, color: theme.text }}>
                        • [{c.kind.toUpperCase()}] {c.title} ({formatCollegeTime(c.start_at, tz)})
                      </Text>
                    ))}
                  </View>
                )}

                <View style={styles.switchRow}>
                  <Text style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}>OD Per Day (off = per sub-event)</Text>
                  <Switch value={fOdPerDay} onValueChange={setFOdPerDay} />
                </View>
                <View style={styles.switchRow}>
                  <Text style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}>Published to Students</Text>
                  <Switch value={fPublished} onValueChange={setFPublished} />
                </View>

                {editorMode === 'create' && (
                  <>
                    <TextInput
                      value={fMaxSubPerClub}
                      onChangeText={setFMaxSubPerClub}
                      keyboardType="numeric"
                      placeholder="Max sub-events per club (optional, 1-50)"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                    />
                    <TextInput
                      value={fCapacity}
                      onChangeText={setFCapacity}
                      keyboardType="numeric"
                      placeholder="Pass Capacity (default 500)"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                    />
                    <View style={styles.switchRow}>
                      <Text style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}>Paid General Admission Pass</Text>
                      <Switch value={fIsPaid} onValueChange={setFIsPaid} />
                    </View>
                    {fIsPaid && (
                      <TextInput
                        value={fPriceRs}
                        onChangeText={setFPriceRs}
                        keyboardType="numeric"
                        placeholder="Pass Price in ₹ (e.g. 250)"
                        placeholderTextColor={theme.textMuted}
                        style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                      />
                    )}
                  </>
                )}

                <TouchableOpacity
                  disabled={fSaving}
                  onPress={saveFest}
                  style={[styles.primaryBtn, { backgroundColor: '#7C3AED', opacity: fSaving ? 0.6 : 1 }]}
                >
                  {fSaving ? (
                    <ActivityIndicator color="#FFF" />
                  ) : (
                    <Text style={{ color: '#FFF', fontWeight: '900' }}>
                      {editorMode === 'create' ? 'Create Fest & Common Pass' : 'Save Fest Changes'}
                    </Text>
                  )}
                </TouchableOpacity>
              </LiquidGlassCard>
            )}

            {/* TAB 1: DISCOVER FESTS */}
            {tab === 'discover' && (
              <>
                {loading && fests.length === 0 ? (
                  <ActivityIndicator size="large" color="#7C3AED" style={{ marginTop: 32 }} />
                ) : fests.length === 0 ? (
                  <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 24, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="sparkles-outline" size={34} color={theme.textMuted} />
                    <Text style={{ color: theme.text, fontWeight: '900', fontSize: 15 }}>No college fests yet</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5, textAlign: 'center' }}>
                      {isCollegeAdmin
                        ? 'Tap + Fest above to create your first college-wide fest.'
                        : 'Published college fests will appear here when announced.'}
                    </Text>
                  </LiquidGlassCard>
                ) : (
                  <>
                    {/* Fest selector pills */}
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                      {fests.map((f) => {
                        const active = selectedFest?.id === f.id;
                        return (
                          <TouchableOpacity
                            key={f.id}
                            onPress={() => {
                              setSelectedFestId(f.id);
                              setPickedSubEvents([]);
                              setServerClashes([]);
                            }}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: active ? '#7C3AED' : theme.card,
                                borderColor: active ? '#7C3AED' : theme.border,
                              },
                            ]}
                          >
                            <Text style={{ color: active ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
                              {f.name}
                              {!f.is_published ? ' (Draft)' : ''}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>

                    {selectedFest && (
                      <>
                        {/* Fest Overview Card */}
                        <LiquidGlassCard isDark={theme.isDark} radius={22} accentBorder="#7C3AED" contentStyle={{ padding: 16, gap: 8 }}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 21, fontWeight: '900', color: theme.text }}>
                                {selectedFest.name}
                              </Text>
                              <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 3 }}>
                                {formatCollegeTime(selectedFest.start_at, tz)} → {formatCollegeTime(selectedFest.end_at, tz)}
                              </Text>
                            </View>
                            <View style={[styles.badge, { backgroundColor: selectedFest.is_published ? 'rgba(5,150,105,0.16)' : 'rgba(217,119,6,0.16)' }]}>
                              <Text style={{ fontSize: 10.5, fontWeight: '900', color: selectedFest.is_published ? '#059669' : '#D97706' }}>
                                {selectedFest.is_published ? 'PUBLISHED' : 'DRAFT'}
                              </Text>
                            </View>
                          </View>

                          {selectedFest.description ? (
                            <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }}>
                              {selectedFest.description}
                            </Text>
                          ) : null}

                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
                            <View style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
                              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>
                                OD: {selectedFest.od_per_day ? 'Per Day' : 'Per Sub-Event'}
                              </Text>
                            </View>
                            <View style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
                              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11 }}>
                                {selectedFest.is_paid ? formatRupees(selectedFest.pass_price_paise) : 'Free Pass'}
                              </Text>
                            </View>
                            {selectedFest.reg_close_at && (
                              <View style={[styles.badge, { backgroundColor: regClosed ? 'rgba(220,38,38,0.14)' : theme.primarySoft }]}>
                                <Text style={{ color: regClosed ? theme.danger : theme.textMuted, fontWeight: '800', fontSize: 11 }}>
                                  {regClosed ? 'Reg Closed' : `Closes ${formatCollegeTime(selectedFest.reg_close_at, tz)}`}
                                </Text>
                              </View>
                            )}
                          </View>

                          {/* Admin / Organizer / Faculty Controls */}
                          {(isFacultyOrAdmin || selectedFest.can_manage) && (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                              {selectedFest.can_manage && (
                                <TouchableOpacity
                                  disabled={offlineMode}
                                  onPress={() => setShowScanner(true)}
                                  style={[styles.miniBtn, { backgroundColor: '#7C3AED' }]}
                                >
                                  <Ionicons name="qr-code-outline" size={14} color="#FFF" />
                                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Scan Fest Pass</Text>
                                </TouchableOpacity>
                              )}
                              {isCollegeAdmin && (
                                <>
                                  <TouchableOpacity
                                    disabled={offlineMode}
                                    onPress={() => openEditEditor(selectedFest)}
                                    style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                                  >
                                    <Ionicons name="create-outline" size={14} color={theme.primary} />
                                    <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Edit Fest</Text>
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    disabled={offlineMode}
                                    onPress={openSubEventLinker}
                                    style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                                  >
                                    <Ionicons name="link-outline" size={14} color={theme.primary} />
                                    <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Link Sub-Event</Text>
                                  </TouchableOpacity>
                                </>
                              )}
                              <TouchableOpacity
                                disabled={exportingOd || offlineMode}
                                onPress={() => handleExportOd(selectedFest)}
                                style={[styles.miniBtn, { backgroundColor: 'rgba(5,150,105,0.14)' }]}
                              >
                                <Ionicons name="download-outline" size={14} color="#059669" />
                                <Text style={{ color: '#059669', fontWeight: '800', fontSize: 12 }}>
                                  {exportingOd ? 'Exporting…' : 'Export OD CSV'}
                                </Text>
                              </TouchableOpacity>
                            </View>
                          )}
                        </LiquidGlassCard>

                        {/* College Admin Count-Only Analytics */}
                        {isCollegeAdmin && (
                          <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 8 }}>
                            <Text style={{ fontSize: 12, fontWeight: '900', color: theme.textMuted, letterSpacing: 1 }}>
                              FEST PASS ANALYTICS (AGGREGATE COUNTS)
                            </Text>
                            {analyticsLoading ? (
                              <ActivityIndicator color="#7C3AED" />
                            ) : analytics ? (
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {[
                                  { l: 'Total', v: analytics.total_registrations, c: theme.text },
                                  { l: 'Confirmed', v: analytics.confirmed_passes, c: '#059669' },
                                  { l: 'Pending', v: analytics.pending_payments, c: '#D97706' },
                                  { l: 'Refunded', v: analytics.refunded_count, c: '#DC2626' },
                                ].map((m) => (
                                  <View key={m.l} style={[styles.statPill, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
                                    <Text style={{ fontSize: 18, fontWeight: '900', color: m.c }}>{m.v}</Text>
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>{m.l}</Text>
                                  </View>
                                ))}
                              </View>
                            ) : (
                              <Text style={{ fontSize: 12, color: theme.textMuted }}>Analytics unavailable.</Text>
                            )}
                          </LiquidGlassCard>
                        )}

                        {/* Sub-Events (tap to toggle selection for pass OR open event detail) */}
                        <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 14, gap: 8 }}>
                          <Text style={[styles.secHead, { color: theme.text }]}>
                            Sub-Events ({selectedFest.sub_events.length})
                          </Text>
                          {selectedFest.sub_events.length === 0 ? (
                            <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                              No sub-events have been linked to this fest yet.
                            </Text>
                          ) : (
                            selectedFest.sub_events.map((se) => {
                              const picked = pickedSubEvents.includes(se.id);
                              return (
                                <View
                                  key={se.id}
                                  style={[styles.subRow, { borderColor: picked ? '#7C3AED' : theme.border, backgroundColor: theme.bgElevated }]}
                                >
                                  {isStudent && (
                                    <TouchableOpacity
                                      onPress={() =>
                                        setPickedSubEvents((prev) =>
                                          prev.includes(se.id) ? prev.filter((x) => x !== se.id) : [...prev, se.id]
                                        )
                                      }
                                      style={{ paddingRight: 8 }}
                                    >
                                      <Ionicons
                                        name={picked ? 'checkbox' : 'square-outline'}
                                        size={20}
                                        color={picked ? '#7C3AED' : theme.textMuted}
                                      />
                                    </TouchableOpacity>
                                  )}
                                  <TouchableOpacity
                                    style={{ flex: 1 }}
                                    onPress={() => {
                                      onClose();
                                      onOpenEvent(se.id);
                                    }}
                                  >
                                    <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13.5 }}>{se.title}</Text>
                                    <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                                      {formatCollegeTime(se.start_at, tz)} → {formatCollegeTime(se.end_at, tz)}
                                    </Text>
                                  </TouchableOpacity>
                                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                                </View>
                              );
                            })
                          )}

                          {(localClashes.length > 0 || serverClashes.length > 0) && (
                            <View style={[styles.warnBox, { borderColor: '#D97706' }]}>
                              <Text style={{ fontWeight: '900', color: '#D97706', fontSize: 12 }}>
                                Time Clash Warning
                              </Text>
                              {Array.from(new Set([...localClashes, ...serverClashes])).map((c, idx) => (
                                <Text key={idx} style={{ fontSize: 12, color: theme.text }}>
                                  • {c}
                                </Text>
                              ))}
                            </View>
                          )}
                        </LiquidGlassCard>

                        {/* General Admission Common Pass Card */}
                        {commonPass && (
                          <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 16, gap: 10 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#7C3AED', letterSpacing: 1 }}>
                                  GENERAL ADMISSION COMMON PASS
                                </Text>
                                <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text, marginTop: 2 }}>
                                  {commonPass.name}
                                </Text>
                                <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                                  {commonPass.seats_remaining} of {commonPass.capacity} remaining ({commonPass.sold_count} reserved)
                                </Text>
                              </View>
                              <Text style={{ fontSize: 20, fontWeight: '900', color: theme.primary }}>
                                {formatRupees(commonPass.price_paise)}
                              </Text>
                            </View>

                            {isStudent ? (
                              existingPurchaseForSelectedPass ? (
                                <View style={{ gap: 6 }}>
                                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: theme.primary }}>
                                    Your pass status: {existingPurchaseForSelectedPass.status.toUpperCase()}
                                  </Text>
                                  <TouchableOpacity
                                    onPress={() => setTab('my_passes')}
                                    style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                                  >
                                    <Text style={{ color: '#FFF', fontWeight: '900' }}>View in My Passes</Text>
                                  </TouchableOpacity>
                                </View>
                              ) : (
                                <TouchableOpacity
                                  disabled={
                                    purchasing ||
                                    offlineMode ||
                                    regClosed ||
                                    !selectedFest.is_published ||
                                    commonPass.seats_remaining <= 0
                                  }
                                  onPress={() => handlePurchasePass(selectedFest)}
                                  style={[
                                    styles.primaryBtn,
                                    {
                                      backgroundColor: '#7C3AED',
                                      opacity:
                                        purchasing ||
                                        offlineMode ||
                                        regClosed ||
                                        !selectedFest.is_published ||
                                        commonPass.seats_remaining <= 0
                                          ? 0.5
                                          : 1,
                                    },
                                  ]}
                                >
                                  {purchasing ? (
                                    <ActivityIndicator color="#FFF" />
                                  ) : (
                                    <Text style={{ color: '#FFF', fontWeight: '900' }}>
                                      {commonPass.seats_remaining <= 0
                                        ? 'Sold Out'
                                        : regClosed
                                          ? 'Registration Closed'
                                          : commonPass.price_paise > 0
                                            ? `Reserve & Pay ${formatRupees(commonPass.price_paise)} (Test Mode)`
                                            : 'Claim Free Fest Pass'}
                                    </Text>
                                  )}
                                </TouchableOpacity>
                              )
                            ) : (
                              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                                Only active student accounts can purchase fest passes.
                              </Text>
                            )}
                          </LiquidGlassCard>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}

            {/* TAB 2: MY PASSES */}
            {tab === 'my_passes' && (
              <>
                {myPasses.length === 0 ? (
                  <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 24, alignItems: 'center', gap: 6 }}>
                    <Ionicons name="ticket-outline" size={32} color={theme.textMuted} />
                    <Text style={{ color: theme.text, fontWeight: '900' }}>No fest passes yet</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12.5, textAlign: 'center' }}>
                      Passes you reserve or confirm will appear here with real server status.
                    </Text>
                  </LiquidGlassCard>
                ) : (
                  myPasses.map((p) => {
                    const startIso = festStartByPassId[p.pass_id];
                    const festStarted = Boolean(startIso && Date.now() >= new Date(startIso).getTime());
                    const canCancel =
                      isStudent &&
                      !offlineMode &&
                      !festStarted &&
                      (p.status === 'confirmed' || p.status === 'pending_payment');
                    const isBusy = actionBusyId === p.id;
                    const badge = getFestPassBadge(p);
                    const statusColor = badge.color;

                    return (
                      <TouchableOpacity
                        key={p.id}
                        activeOpacity={0.92}
                        onPress={() => setDetailPass(p)}
                        accessibilityRole="button"
                        accessibilityLabel={`Open pass details for ${p.fest_name || 'College Fest'}`}
                      >
                      <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 16, gap: 8 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text }}>
                              {p.fest_name || 'College Fest'}
                            </Text>
                            <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                              {p.pass_name || 'General Admission Pass'} · {formatRupees(p.amount_paise)}
                            </Text>
                          </View>
                          <View style={[styles.badge, { backgroundColor: statusColor + '22' }]}>
                            <Text style={{ color: statusColor, fontWeight: '900', fontSize: 11 }}>
                              {badge.label}
                            </Text>
                          </View>
                        </View>

                        <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                          {p.fest_start_at
                            ? `Event: ${formatCollegeTime(p.fest_start_at, tz)}`
                            : `Created ${formatCollegeTime(p.created_at, tz)}`}
                          {p.provider_order_id ? ` · Order ${p.provider_order_id}` : ''}
                        </Text>
                        {p.refund_id && (
                          <Text style={{ fontSize: 11.5, color: '#059669', fontWeight: '800' }}>
                            Refund ID: {p.refund_id}
                          </Text>
                        )}

                        {/* Confirmed QR payload ONLY when Backend V1 actually supplies qr_payload */}
                        {p.status === 'confirmed' && p.qr_payload ? (
                          <View style={{ alignItems: 'center', paddingVertical: 10, gap: 4 }}>
                            <QrCodeSvg value={p.qr_payload} size={136} />
                            <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800' }}>
                              Tap pass to open full details & entry QR
                            </Text>
                          </View>
                        ) : (
                          <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800' }}>
                            Tap pass to view full details
                          </Text>
                        )}

                        {/* Pending Payment Recovery Controls */}
                        {p.status === 'pending_payment' && p.provider_order_id && (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <TouchableOpacity
                              disabled={isBusy || offlineMode}
                              onPress={() => handleCheckPaymentStatus(p)}
                              style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                            >
                              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>
                                Check Payment Status
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              disabled={isBusy || offlineMode}
                              onPress={() => handleReleasePendingHold(p)}
                              style={[styles.miniBtn, { backgroundColor: 'rgba(220,38,38,0.14)' }]}
                            >
                              <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12 }}>
                                Release Pending Hold
                              </Text>
                            </TouchableOpacity>
                          </View>
                        )}

                        {/* BL-05 Guarded Pass Cancellation */}
                        {canCancel &&
                          (confirmCancelId === p.id ? (
                            <View style={[styles.warnBox, { borderColor: '#DC2626', gap: 8 }]}>
                              <Text style={{ color: theme.danger, fontWeight: '900', fontSize: 12 }}>
                                Permanent Cancellation Warning
                              </Text>
                              <Text style={{ color: theme.text, fontSize: 12 }}>
                                Cancelling this fest pass cannot be undone and you will not be able to repurchase this same pass in Backend V1.
                              </Text>
                              <View style={{ flexDirection: 'row', gap: 8 }}>
                                <TouchableOpacity
                                  disabled={isBusy}
                                  onPress={() => setConfirmCancelId(null)}
                                  style={[styles.miniBtn, { backgroundColor: theme.bgElevated, borderWidth: 1, borderColor: theme.border }]}
                                >
                                  <Text style={{ color: theme.text, fontWeight: '800', fontSize: 12 }}>Keep Pass</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                  disabled={isBusy}
                                  onPress={() => handleCancelPass(p.id)}
                                  style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                                >
                                  {isBusy ? (
                                    <ActivityIndicator color="#FFF" size="small" />
                                  ) : (
                                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>
                                      Confirm Cancel{p.status === 'confirmed' && p.amount_paise > 0 ? ' & Refund' : ''}
                                    </Text>
                                  )}
                                </TouchableOpacity>
                              </View>
                            </View>
                          ) : (
                            <TouchableOpacity
                              disabled={isBusy}
                              onPress={() => setConfirmCancelId(p.id)}
                              style={[styles.miniBtn, { alignSelf: 'flex-start', borderWidth: 1, borderColor: theme.danger }]}
                            >
                              <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12 }}>
                                Cancel Pass
                              </Text>
                            </TouchableOpacity>
                          ))}
                      </LiquidGlassCard>
                      </TouchableOpacity>
                    );
                  })
                )}
              </>
            )}
          </ScrollView>
        )}

        {/* Admin Sub-Event Picker Modal */}
        <Modal visible={showLinkPicker} transparent animationType="fade" onRequestClose={() => setShowLinkPicker(false)}>
          <View style={styles.backdrop}>
            <View style={[styles.pickerSheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
              <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text, marginBottom: 8 }}>
                Link Existing College Event to Fest
              </Text>
              <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 8 }}>
                {collegeEvents.length === 0 ? (
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No events available to link.</Text>
                ) : (
                  collegeEvents.map((ev) => {
                    const alreadyLinked = selectedFest?.sub_events.some((s) => s.id === ev.id);
                    return (
                      <TouchableOpacity
                        key={ev.id}
                        disabled={alreadyLinked || linkingEventId === ev.id}
                        onPress={() => handleLinkSubEvent(ev.id)}
                        style={[
                          styles.subRow,
                          { borderColor: theme.border, backgroundColor: theme.card, opacity: alreadyLinked ? 0.5 : 1 },
                        ]}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13 }}>{ev.title}</Text>
                          <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                            {formatCollegeTime(ev.start_at, tz)}
                          </Text>
                        </View>
                        <Text style={{ color: '#7C3AED', fontWeight: '900', fontSize: 12 }}>
                          {alreadyLinked ? 'Linked' : linkingEventId === ev.id ? 'Linking…' : 'Link'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })
                )}
              </ScrollView>
              <TouchableOpacity onPress={() => setShowLinkPicker(false)} style={{ alignSelf: 'center', marginTop: 12 }}>
                <Text style={{ color: theme.textMuted, fontWeight: '800' }}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Authentic Backend V1 Razorpay Test Mode Checkout */}
        <RazorpayCheckoutModal
          visible={Boolean(checkoutPayload)}
          payload={checkoutPayload}
          onClose={() => setCheckoutPayload(null)}
          onConfirmed={() => {
            purchaseAttemptRef.current = null;
            setCheckoutPayload(null);
            setBanner({ ok: true, text: 'Fest Pass payment confirmed by server! View it in My Passes or Wallet.' });
            bumpDomain('fests', 'wallet');
            loadAll();
          }}
          onFailedOrCancelled={(msg: string) => {
            purchaseAttemptRef.current = null;
            setCheckoutPayload(null);
            setBanner({ ok: false, text: msg });
            loadAll();
          }}
        />

        <FestPassDetailModal
          visible={Boolean(detailPass)}
          passItem={detailPass}
          timezone={tz}
          fallbackHolderName={user?.name}
          fallbackHolderEmail={user?.email}
          onClose={() => setDetailPass(null)}
          onCheckPaymentStatus={(p) => {
            setDetailPass(null);
            void handleCheckPaymentStatus(p);
          }}
          onReleasePendingHold={(p) => {
            setDetailPass(null);
            void handleReleasePendingHold(p);
          }}
        />

        <FestQrScannerModal
          visible={showScanner}
          festId={selectedFest?.id || null}
          festName={selectedFest?.name}
          onClose={() => setShowScanner(false)}
          onCheckedIn={() => {
            bumpDomain('fests');
            void loadAll();
          }}
        />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  addBtn: { backgroundColor: '#7C3AED', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999 },
  body: { padding: 16, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 60 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  tabRow: { flexDirection: 'row', padding: 4, gap: 6 },
  tabBtn: { flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: 'center' },
  bannerBox: { padding: 12, borderRadius: 14, borderWidth: 1 },
  warnBox: { padding: 10, borderRadius: 12, borderWidth: 1, backgroundColor: 'rgba(217,119,6,0.08)', gap: 4 },
  secHead: { fontSize: 15.5, fontWeight: '900' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  primaryBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10 },
  statPill: { flex: 1, minWidth: 72, borderWidth: 1, borderRadius: 14, padding: 10, alignItems: 'center' },
  subRow: { flexDirection: 'row', alignItems: 'center', padding: 11, borderRadius: 12, borderWidth: 1, gap: 6 },
  backdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.6)', justifyContent: 'center', padding: 18 },
  pickerSheet: { borderRadius: 22, borderWidth: 1, padding: 16, maxWidth: 520, width: '100%', alignSelf: 'center' },
});
