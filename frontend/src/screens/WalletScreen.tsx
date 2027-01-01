import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  cacheFestPasses,
  cacheWalletTickets,
  formatCollegeTime,
  formatRupees,
  getUserTimezone,
  loadCachedFestPasses,
  loadCachedWalletTickets,
} from '../api/http';
import { festsSocialApi } from '../api/services/festsSocialApi';
import { paymentsWalletApi } from '../api/services/paymentsWalletApi';
import type {
  FestPassPurchaseOut,
  PaymentTransactionOut,
  WalletTicketOut,
} from '../api/types';
import { FestPassDetailModal, getFestPassBadge } from '../components/FestPassDetailModal';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { QrCodeSvg } from '../components/QrCodeSvg';
import { useAuth } from '../context/AuthContext';
import { useGraphicsSettings } from '../context/GraphicsSettingsContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../theme/ThemeContext';

const STATUS_STYLE: Record<string, { bg: string; label: string }> = {
  valid: { bg: '#059669', label: 'VALID PASS' },
  confirmed: { bg: '#059669', label: 'VALID PASS' },
  used: { bg: '#0284C7', label: 'ATTENDED · PUNCHED' },
  checked_in: { bg: '#0284C7', label: 'CHECKED IN' },
  completed: { bg: '#475569', label: 'COMPLETED' },
  cancelled: { bg: '#64748B', label: 'CANCELLED' },
  refunded: { bg: '#D97706', label: 'REFUNDED' },
  pending_payment: { bg: '#7C3AED', label: 'PAYMENT PENDING' },
  payment_pending: { bg: '#7C3AED', label: 'PAYMENT PENDING' },
  payment_failed: { bg: '#DC2626', label: 'PAYMENT FAILED' },
  expired: { bg: '#B91C1C', label: 'EXPIRED' },
};

/**
 * Apple Wallet-Style Stacked Digital Boarding Passes & Transactions (Backend V1 Native — I1-B13).
 *
 * - Preserves gyroscope holographic foil shimmer, perforated stub notches, attended punch-hole,
 *   and solid-white high-contrast offline `<QrCodeSvg>` tiles.
 * - Fixes `expandedId` refetch bug: tapping any pass triggers 0 network requests!
 * - Adds `Boarding Passes | Transactions` switcher backed by `/wallet/tickets`, `/fests/my-passes`,
 *   and `/wallet/transactions`.
 */
export const WalletScreen: React.FC<{ refreshTick: number }> = ({ refreshTick }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { gyroEnabled } = useGraphicsSettings();
  const { domainTicks } = useSync();
  const insets = useSafeAreaInsets();
  const tz = getUserTimezone(user);

  const [section, setSection] = useState<'passes' | 'transactions'>('passes');
  const [tickets, setTickets] = useState<WalletTicketOut[]>([]);
  const [festPasses, setFestPasses] = useState<FestPassPurchaseOut[]>([]);
  const [transactions, setTransactions] = useState<PaymentTransactionOut[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailFestPass, setDetailFestPass] = useState<FestPassPurchaseOut | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const foilShift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (Platform.OS !== 'web' && gyroEnabled) {
      let sub: { remove: () => void } | null = null;
      let active = true;
      (async () => {
        try {
          const sensors = await import('expo-sensors');
          const dm = sensors.DeviceMotion;
          if (!dm || !active) return;
          if (!(await dm.isAvailableAsync())) return;
          dm.setUpdateInterval(60);
          sub = dm.addListener((d) => {
            const g = Math.max(-1, Math.min(1, (d?.rotation?.gamma || 0) * 1.6));
            foilShift.setValue(g);
          });
        } catch {}
      })();
      return () => {
        active = false;
        sub?.remove();
      };
    }

    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(foilShift, { toValue: 1, duration: 2400, useNativeDriver: true }),
        Animated.timing(foilShift, { toValue: -1, duration: 2400, useNativeDriver: true }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [gyroEnabled, foilShift]);

  // Note: `expandedId` is deliberately NOT in dependencies so tapping a ticket NEVER refetches!
  const loadWallet = useCallback(async () => {
    setRefreshing(true);
    try {
      const [freshTickets, freshFests, freshTx] = await Promise.all([
        paymentsWalletApi.getWalletTickets(),
        festsSocialApi.listMyFestPasses().catch(() => [] as FestPassPurchaseOut[]),
        paymentsWalletApi.getWalletTransactions().catch(() => [] as PaymentTransactionOut[]),
      ]);
      setTickets(freshTickets);
      setFestPasses(freshFests);
      setTransactions(freshTx);
      setOfflineMode(false);
      await Promise.all([cacheWalletTickets(freshTickets), cacheFestPasses(freshFests)]);
      setSavedAt(new Date().toISOString());
      setExpandedId((prev) => prev || freshTickets[0]?.registration_id || freshFests[0]?.id || null);
    } catch {
      const [cachedTickets, cachedFests] = await Promise.all([
        loadCachedWalletTickets(),
        loadCachedFestPasses(),
      ]);
      setTickets(cachedTickets.tickets);
      setFestPasses(cachedFests.passes);
      setSavedAt(cachedTickets.savedAt || cachedFests.savedAt);
      setOfflineMode(true);
      setExpandedId((prev) => prev || cachedTickets.tickets[0]?.registration_id || null);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadWallet();
  }, [loadWallet, refreshTick, domainTicks.wallet]);

  const foilTranslateX = foilShift.interpolate({
    inputRange: [-1, 1],
    outputRange: [-70, 70],
  });

  const holderDisplay = `${user?.name || 'Student'}${
    user?.student_profile?.reg_number ? ` (${user.student_profile.reg_number})` : ''
  }`;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[
        styles.container,
        {
          paddingTop: Platform.OS === 'web' ? 20 : Math.max(insets.top + 10, 52),
          paddingBottom: Math.max(insets.bottom, 12) + 108,
        },
      ]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadWallet()} />}
    >
      <View style={styles.header}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            style={{ fontSize: 10.5, fontWeight: '900', color: theme.accent, letterSpacing: 1.1 }}
            numberOfLines={2}
          >
            HOLOGRAPHIC BOARDING PASSES &amp; QR
          </Text>
          <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text }}>Wallet</Text>
        </View>
        <View style={[styles.offlineBadge, { backgroundColor: offlineMode ? '#D97706' : 'rgba(5,150,105,0.16)' }]}>
          <Ionicons name={offlineMode ? 'cloud-offline' : 'shield-checkmark'} size={14} color={offlineMode ? '#FFF' : '#059669'} />
          <Text
            numberOfLines={1}
            style={{ color: offlineMode ? '#FFF' : '#059669', fontWeight: '800', fontSize: 11 }}
          >
            {offlineMode ? 'Offline Cache' : 'Offline Ready'}
          </Text>
        </View>
      </View>

      {/* Top Switcher: Boarding Passes | Transactions */}
      <View style={styles.segmentRow}>
        {(
          [
            { k: 'passes', l: `Boarding Passes (${tickets.length + festPasses.length})` },
            { k: 'transactions', l: `Transactions (${transactions.length})` },
          ] as const
        ).map((s) => (
          <TouchableOpacity
            key={s.k}
            onPress={() => setSection(s.k)}
            style={[
              styles.segmentBtn,
              {
                backgroundColor: section === s.k ? theme.primary : theme.card,
                borderColor: section === s.k ? theme.primary : theme.border,
              },
            ]}
          >
            <Text style={{ color: section === s.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
              {s.l}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {savedAt && section === 'passes' && (
        <Text style={{ fontSize: 11.5, color: theme.textMuted, marginBottom: 14 }}>
          Stored locally for offline gate scanning. Synced {formatCollegeTime(savedAt, tz, 'time')}.
        </Text>
      )}

      {section === 'passes' ? (
        tickets.length === 0 && festPasses.length === 0 ? (
          <LiquidGlassCard isDark={theme.isDark} radius={26} contentStyle={styles.emptyBox}>
            <Ionicons name="wallet-outline" size={44} color={theme.textMuted} />
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginTop: 10 }}>No Tickets Yet</Text>
            <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 4 }}>
              Register for an event on the Ferris Wheel or purchase a Fest Pass to receive your holographic boarding pass here.
            </Text>
          </LiquidGlassCard>
        ) : (
          <View style={{ gap: 16 }}>
            {tickets.map((t) => {
              const key = t.registration_id;
              const expanded = expandedId === key;
              const st = STATUS_STYLE[t.ticket_state] || STATUS_STYLE[t.status] || STATUS_STYLE.valid;
              const accent = t.accent_color || '#0284C7';
              const isAttended = t.attended || t.ticket_state === 'used';

              return (
                <TouchableOpacity
                  key={key}
                  activeOpacity={0.94}
                  onPress={() => setExpandedId(expanded ? null : key)}
                >
                  <LiquidGlassCard
                    isDark={theme.isDark}
                    radius={24}
                    accentBorder={accent}
                    style={{ overflow: 'hidden' }}
                  >
                    <View style={[styles.passBand, { backgroundColor: accent }]}>
                      <Animated.View
                        pointerEvents="none"
                        style={[
                          styles.holoOverlay,
                          { transform: [{ translateX: foilTranslateX }, { skewX: '-22deg' }] },
                        ]}
                      >
                        <LinearGradient
                          colors={[
                            'rgba(255,255,255,0)',
                            'rgba(255,255,255,0.34)',
                            'rgba(125,211,252,0.28)',
                            'rgba(253,224,71,0.32)',
                            'rgba(255,255,255,0)',
                          ]}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 1 }}
                          style={StyleSheet.absoluteFill}
                        />
                      </Animated.View>

                      {isAttended && <View style={[styles.punchHole, { backgroundColor: theme.bg }]} />}

                      <View style={{ flex: 1 }}>
                        <Text style={styles.passClub}>{(t.club_name || 'CAMPUS CLUB').toUpperCase()}</Text>
                        <Text style={styles.passTitle} numberOfLines={2}>
                          {t.event_title}
                        </Text>
                      </View>
                      <View style={[styles.statusPill, { backgroundColor: st.bg }]}>
                        <Text style={styles.statusText}>{st.label}</Text>
                      </View>
                    </View>

                    <View style={styles.perfRow}>
                      <View style={[styles.notch, { backgroundColor: theme.bg, left: -11 }]} />
                      <View style={[styles.dashLine, { borderColor: theme.border }]} />
                      <View style={[styles.notch, { backgroundColor: theme.bg, right: -11 }]} />
                    </View>

                    <View style={styles.passBody}>
                      {isAttended && (
                        <View style={styles.attendedStamp} pointerEvents="none">
                          <Text style={styles.attendedStampText}>ATTENDED ✓</Text>
                        </View>
                      )}

                      <View style={styles.fieldRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.fieldLabel}>DATE & TIME</Text>
                          <Text style={[styles.fieldVal, { color: theme.text }]}>
                            {formatCollegeTime(t.start_at, tz)}
                          </Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.fieldLabel}>VENUE</Text>
                          <Text style={[styles.fieldVal, { color: theme.text }]} numberOfLines={1}>
                            {t.venue}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.fieldRow}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={styles.fieldLabel}>PASS HOLDER</Text>
                          <Text style={[styles.fieldVal, { color: theme.text }]} numberOfLines={2}>
                            {holderDisplay}
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end', flexShrink: 1, maxWidth: '48%' }}>
                          <Text style={styles.fieldLabel}>PRICE / OD</Text>
                          <Text style={[styles.fieldVal, { color: theme.text, textAlign: 'right' }]} numberOfLines={2}>
                            {formatRupees(t.amount_paise, t.currency)} {t.od_marked ? '· OD MARKED ✓' : t.od_eligible ? '· OD ✓' : ''}
                          </Text>
                        </View>
                      </View>

                      {expanded && Boolean(t.qr_payload) && (
                        <View style={styles.qrSection}>
                          <View style={styles.qrFrame}>
                            <QrCodeSvg value={t.qr_payload} size={176} />
                          </View>
                          <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: 8, textAlign: 'center' }}>
                            Signed ticket QR linked to your verified College ID. Show at venue gate.
                          </Text>
                          <Text
                            selectable
                            style={{ fontSize: 10, color: theme.primary, marginTop: 4, fontFamily: 'monospace' }}
                            numberOfLines={1}
                          >
                            {t.qr_payload}
                          </Text>
                        </View>
                      )}

                      {!expanded && (
                        <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800', textAlign: 'center', marginTop: 6 }}>
                          Tap pass to {t.qr_payload ? 'show signed QR code' : 'view details'}
                        </Text>
                      )}
                    </View>
                  </LiquidGlassCard>
                </TouchableOpacity>
              );
            })}

            {/* Purchased Fest Passes */}
            {festPasses.map((fp) => {
              const key = `fest_${fp.id}`;
              const badge = getFestPassBadge(fp);
              return (
                <TouchableOpacity key={key} activeOpacity={0.94} onPress={() => setDetailFestPass(fp)}>
                  <LiquidGlassCard isDark={theme.isDark} radius={24} accentBorder="#7C3AED" style={{ overflow: 'hidden' }}>
                    <View style={[styles.passBand, { backgroundColor: '#6D28D9' }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.passClub}>FEST PASS · {(fp.fest_name || 'COLLEGE FEST').toUpperCase()}</Text>
                        <Text style={styles.passTitle}>{fp.pass_name || 'Common Fest Pass'}</Text>
                      </View>
                      <View style={[styles.statusPill, { backgroundColor: badge.color }]}>
                        <Text style={styles.statusText}>{badge.label}</Text>
                      </View>
                    </View>
                    <View style={styles.passBody}>
                      <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13 }}>
                        {formatRupees(fp.amount_paise)} · {fp.selected_event_ids?.length || 0} linked sub-event(s)
                      </Text>
                      <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800', marginTop: 4 }}>
                        Tap pass to view full details & QR
                      </Text>
                    </View>
                  </LiquidGlassCard>
                </TouchableOpacity>
              );
            })}
          </View>
        )
      ) : (
        /* TRANSACTIONS TAB (`GET /api/v1/wallet/transactions`) */
        <View style={{ gap: 10 }}>
          {transactions.length === 0 ? (
            <LiquidGlassCard isDark={theme.isDark} radius={24} contentStyle={styles.emptyBox}>
              <Ionicons name="receipt-outline" size={38} color={theme.textMuted} />
              <Text style={{ fontSize: 16, fontWeight: '800', color: theme.text, marginTop: 8 }}>No Transactions Yet</Text>
              <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 4, fontSize: 12.5 }}>
                Your Razorpay payments and refunds will appear here automatically.
              </Text>
            </LiquidGlassCard>
          ) : (
            transactions.map((tx) => (
              <LiquidGlassCard key={tx.id} isDark={theme.isDark} radius={18} contentStyle={{ padding: 14, gap: 4 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14.5, flex: 1 }} numberOfLines={1}>
                    {tx.event_title}
                  </Text>
                  <Text style={{ fontWeight: '900', color: theme.primary, fontSize: 15 }}>
                    {formatRupees(tx.amount_paise, tx.currency)}
                  </Text>
                </View>
                <Text style={{ fontSize: 12, fontWeight: '800', color: tx.status === 'paid' ? '#10B981' : tx.status === 'refunded' ? '#D97706' : theme.textMuted }}>
                  Status: {tx.status.toUpperCase()} · Provider: {tx.provider}
                </Text>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>
                  Order: {tx.provider_order_id}
                  {tx.provider_payment_id ? ` · Payment: ${tx.provider_payment_id}` : ''}
                </Text>
                {tx.refund_id && (
                  <Text style={{ fontSize: 11, color: '#D97706', fontWeight: '700' }}>
                    Refund ID: {tx.refund_id} {tx.refunded_at ? `(${formatCollegeTime(tx.refunded_at, tz)})` : ''}
                  </Text>
                )}
                <Text style={{ fontSize: 10.5, color: theme.textMuted }}>
                  {formatCollegeTime(tx.paid_at || tx.created_at, tz, 'full')}
                </Text>
              </LiquidGlassCard>
            ))
          )}
        </View>
      )}
      <FestPassDetailModal
        visible={Boolean(detailFestPass)}
        passItem={detailFestPass}
        timezone={tz}
        fallbackHolderName={user?.name}
        fallbackHolderEmail={user?.email}
        onClose={() => setDetailFestPass(null)}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 52, paddingBottom: 110, maxWidth: 560, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 12 },
  offlineBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, flexShrink: 0 },
  segmentRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  segmentBtn: { flex: 1, paddingVertical: 10, borderRadius: 14, borderWidth: 1.2, alignItems: 'center' },
  emptyBox: { padding: 34, alignItems: 'center' },
  passBand: { padding: 16, flexDirection: 'row', alignItems: 'flex-start', gap: 10, position: 'relative', overflow: 'hidden' },
  holoOverlay: { position: 'absolute', top: -12, bottom: -12, width: 140, left: '35%' },
  punchHole: { position: 'absolute', top: 10, right: 10, width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.65)' },
  passClub: { color: 'rgba(255,255,255,0.88)', fontSize: 10, fontWeight: '900', letterSpacing: 1.3 },
  passTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '900', marginTop: 2 },
  statusPill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  statusText: { color: '#FFF', fontSize: 9.5, fontWeight: '900', letterSpacing: 0.6 },
  perfRow: { height: 20, justifyContent: 'center', position: 'relative' },
  notch: { position: 'absolute', width: 22, height: 22, borderRadius: 11 },
  dashLine: { borderBottomWidth: 1.5, borderStyle: 'dashed', marginHorizontal: 18 },
  passBody: { padding: 16, gap: 10, position: 'relative' },
  attendedStamp: { position: 'absolute', right: 14, top: 10, borderWidth: 2, borderColor: 'rgba(16, 185, 129, 0.72)', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, transform: [{ rotate: '-10deg' }], zIndex: 5 },
  attendedStampText: { color: '#10B981', fontWeight: '900', fontSize: 10, letterSpacing: 1.2 },
  fieldRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  fieldLabel: { fontSize: 9.5, fontWeight: '900', color: '#94A3B8', letterSpacing: 0.9 },
  fieldVal: { fontSize: 13, fontWeight: '800', marginTop: 2 },
  qrSection: { alignItems: 'center', marginTop: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: 'rgba(148,163,184,0.22)' },
  qrFrame: { backgroundColor: '#FFFFFF', padding: 12, borderRadius: 18 },
});
