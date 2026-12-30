import React, { useEffect, useState } from 'react';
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
import { formatRupees } from '../api/http';
import { paymentsWalletApi } from '../api/services/paymentsWalletApi';
import type { PaymentConfirmResponse, PaymentOrderOut } from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

export interface CheckoutModalPayload {
  kind: 'event' | 'fest';
  title: string;
  order: PaymentOrderOut;
  reservationExpiresAt?: string | null;
}

interface Props {
  visible: boolean;
  payload: CheckoutModalPayload | null;
  onClose: () => void;
  /** Strictly invoked ONLY after Backend V1 confirms `status === "confirmed"`. */
  onConfirmed: (result: PaymentConfirmResponse) => void;
  onFailedOrCancelled: (message: string) => void;
}

declare global {
  interface Window {
    Razorpay?: any;
  }
}

function loadRazorpayCheckoutJs(): Promise<any> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      reject(new Error('Razorpay Checkout JS is available only in a web browser.'));
      return;
    }
    if (window.Razorpay) {
      resolve(window.Razorpay);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => {
      if (window.Razorpay) resolve(window.Razorpay);
      else reject(new Error('Razorpay script loaded but Razorpay constructor was missing.'));
    };
    script.onerror = () => reject(new Error('Could not load https://checkout.razorpay.com/v1/checkout.js'));
    document.body.appendChild(script);
  });
}

/**
 * Genuine Backend V1 Razorpay Test Mode Checkout Modal (I1-B8).
 *
 * - Fake `/api/payments/simulate/*` endpoint has been removed completely (I1-E1).
 * - Enforces BL-04 hold countdown: disables payment once `reservation_expires_at` elapses.
 * - On Web with `razorpay_test`/`razorpay_live`, opens official Razorpay Checkout JS and
 *   posts the signed `{provider_order_id, provider_payment_id, razorpay_signature}` to
 *   `POST /api/v1/payments/confirm` (or `/fest-confirm`).
 * - Never triggers Parachute confirmation unless Backend V1 returns `status === "confirmed"`.
 */
export const RazorpayCheckoutModal: React.FC<Props> = ({
  visible,
  payload,
  onClose,
  onConfirmed,
  onFailedOrCancelled,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(600);
  const [showManualVerify, setShowManualVerify] = useState(false);
  const [manualPaymentId, setManualPaymentId] = useState('');
  const [manualSignature, setManualSignature] = useState('');

  useEffect(() => {
    setError(null);
    setShowManualVerify(false);
    setManualPaymentId('');
    setManualSignature('');
  }, [payload?.order.provider_order_id, visible]);

  useEffect(() => {
    if (!visible || !payload?.reservationExpiresAt) {
      setSecondsLeft(600);
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(payload.reservationExpiresAt!).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [visible, payload?.reservationExpiresAt]);

  if (!payload) return null;

  const { order, kind, title, reservationExpiresAt } = payload;
  const holdExpired = Boolean(reservationExpiresAt) && secondsLeft <= 0;
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const isMockDevServer = order.provider === 'razorpay_mock_dev';
  const hasRealRazorpayKey =
    !isMockDevServer &&
    Boolean(order.razorpay_key_id) &&
    !order.razorpay_key_id!.startsWith('rzp_test_unconfigured');

  const submitServerConfirmation = async (providerPaymentId: string, razorpaySignature: string) => {
    if (holdExpired) {
      setError('Seat hold expired before confirmation. Please re-register to reserve a fresh seat.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        provider_order_id: order.provider_order_id,
        provider_payment_id: providerPaymentId.trim(),
        razorpay_signature: razorpaySignature.trim(),
      };
      const res =
        kind === 'fest'
          ? await paymentsWalletApi.confirmFestPassPayment(body)
          : await paymentsWalletApi.confirmPayment(body);

      if (res.status === 'confirmed') {
        onConfirmed(res);
      } else {
        setError('Payment could not be confirmed on the server.');
      }
    } catch (e: any) {
      setError(e.message || 'Server payment signature verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const launchWebRazorpayCheckout = async () => {
    if (holdExpired) {
      setError('Your 10-minute seat hold has expired. Close and register again.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const RazorpayCtor = await loadRazorpayCheckoutJs();
      setBusy(false);
      const rzp = new RazorpayCtor({
        key: order.razorpay_key_id,
        amount: order.amount_paise,
        currency: order.currency || 'INR',
        name: 'CampusLine',
        description: title,
        order_id: order.provider_order_id,
        prefill: {
          name: user?.name || '',
          email: user?.email || '',
        },
        theme: { color: '#2563EB' },
        handler: (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          void submitServerConfirmation(response.razorpay_payment_id, response.razorpay_signature);
        },
        modal: {
          ondismiss: () => {
            setError('Razorpay checkout closed before payment completed. Your seat hold remains active or you may cancel to release it.');
          },
        },
      });
      rzp.on('payment.failed', (failEvent: any) => {
        const desc = failEvent?.error?.description || 'Payment failed at Razorpay gateway.';
        void handleCancelAndReleaseSeat(desc);
      });
      rzp.open();
    } catch (e: any) {
      setBusy(false);
      setError(e.message || 'Could not initialize Razorpay Test Checkout.');
    }
  };

  const handleOpenHostedPaymentLink = async () => {
    if (holdExpired) {
      setError('Your 10-minute seat hold has expired. Close and register again.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const link = await paymentsWalletApi.createPaymentLink(order.provider_order_id);
      if (!link?.short_url) {
        throw new Error('Payment link URL was not returned by Razorpay.');
      }
      await Linking.openURL(link.short_url);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'Could not open hosted Razorpay Payment Link.');
    } finally {
      setBusy(false);
    }
  };

  const handlePollServerStatus = async () => {
    setBusy(true);
    setError(null);
    try {
      const st = await paymentsWalletApi.getPaymentStatus(order.provider_order_id, true);
      if (st.confirmed) {
        onConfirmed({
          status: 'confirmed',
          registration_id: st.registration_id,
          event_id: st.event_id ?? undefined,
          purchase_id: st.purchase_id,
        });
      } else {
        setError(`Order status is "${st.status}" (${st.registration_status || 'pending'}). Not yet confirmed.`);
      }
    } catch (e: any) {
      setError(e.message || 'Could not check server payment status.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelAndReleaseSeat = async (reason = 'cancelled_by_student') => {
    setBusy(true);
    setError(null);
    try {
      if (kind === 'fest') {
        await paymentsWalletApi.failFestPassPayment(order.provider_order_id, reason);
      } else {
        await paymentsWalletApi.failPayment(order.provider_order_id, reason);
      }
      onFailedOrCancelled('Payment cancelled — your held seat has been released immediately.');
    } catch (e: any) {
      setError(e.message || 'Could not release held seat.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="shield-checkmark" size={18} color="#2563EB" />
                  <Text style={[styles.brand, { color: theme.text }]}>Razorpay Checkout</Text>
                </View>
                <Text style={[styles.sub, { color: theme.textMuted }]}>
                  {title} · Provider: {order.provider}
                </Text>
              </View>
              <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={[styles.amountBox, { backgroundColor: theme.primarySoft }]}>
              <View>
                <Text style={{ fontSize: 12, color: theme.textMuted }}>
                  Amount Payable ({order.currency || 'INR'})
                </Text>
                <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text }}>
                  {formatRupees(order.amount_paise, order.currency)}
                </Text>
              </View>
              {reservationExpiresAt ? (
                <View
                  style={[
                    styles.timerPill,
                    { backgroundColor: holdExpired ? '#991B1B' : secondsLeft < 120 ? '#DC2626' : '#0284C7' },
                  ]}
                >
                  <Ionicons name="time-outline" size={14} color="#FFF" />
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>
                    {holdExpired ? 'Hold Expired' : `${mins}:${secs < 10 ? `0${secs}` : secs}`}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text style={[styles.metaNote, { color: theme.textMuted }]}>
              Order ID: {order.provider_order_id}
              {'\n'}Confirmation is strictly server-verified via HMAC-SHA256 (`POST /api/v1/payments/
              {kind === 'fest' ? 'fest-confirm' : 'confirm'}`).
            </Text>

            {holdExpired && (
              <View style={styles.warnBox}>
                <Ionicons name="warning" size={18} color="#DC2626" />
                <Text style={{ color: '#DC2626', flex: 1, fontSize: 12.5, fontWeight: '800' }}>
                  Your 10-minute reservation hold has expired. Payment is disabled to prevent overselling — close this sheet and register again if seats are available.
                </Text>
              </View>
            )}

            {isMockDevServer && !holdExpired && (
              <View style={[styles.infoBox, { borderColor: '#F59E0B' }]}>
                <Ionicons name="information-circle" size={18} color="#D97706" />
                <Text style={{ color: theme.text, flex: 1, fontSize: 12, lineHeight: 17 }}>
                  Backend V1 is running without live/test Razorpay credentials (`provider: razorpay_mock_dev`). Configure `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` on the backend to open live Razorpay Test Checkout, or submit a server-signed HMAC receipt below.
                </Text>
              </View>
            )}

            {Platform.OS !== 'web' && hasRealRazorpayKey && !holdExpired && (
              <View style={[styles.infoBox, { borderColor: theme.primary }]}>
                <Ionicons name="phone-portrait-outline" size={18} color={theme.primary} />
                <Text style={{ color: theme.text, flex: 1, fontSize: 12, lineHeight: 17 }}>
                  On iOS/Android without the native Razorpay SDK, open the hosted Razorpay Payment Link below, then tap Check Server Payment Status after completing payment.
                </Text>
              </View>
            )}

            {error ? (
              <View style={styles.warnBox}>
                <Ionicons name="alert-circle" size={16} color="#DC2626" />
                <Text style={{ color: '#DC2626', flex: 1, fontSize: 12.5, fontWeight: '700' }}>{error}</Text>
              </View>
            ) : null}

            {busy ? (
              <ActivityIndicator size="large" color={theme.primary} style={{ marginVertical: 20 }} />
            ) : (
              <View style={{ gap: 10 }}>
                {Platform.OS === 'web' && hasRealRazorpayKey && !holdExpired && (
                  <TouchableOpacity style={styles.payBtn} onPress={launchWebRazorpayCheckout}>
                    <Ionicons name="lock-closed" size={16} color="#FFF" />
                    <Text style={styles.payBtnText}>
                      Pay {formatRupees(order.amount_paise, order.currency)} via Razorpay
                    </Text>
                  </TouchableOpacity>
                )}

                {Platform.OS !== 'web' && hasRealRazorpayKey && !holdExpired && (
                  <TouchableOpacity style={styles.payBtn} onPress={handleOpenHostedPaymentLink}>
                    <Ionicons name="open-outline" size={16} color="#FFF" />
                    <Text style={styles.payBtnText}>
                      Open Hosted Payment Link
                    </Text>
                  </TouchableOpacity>
                )}

                {!holdExpired && (
                  <TouchableOpacity
                    style={[styles.secondaryBtn, { borderColor: theme.primary }]}
                    onPress={handlePollServerStatus}
                  >
                    <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 13 }}>
                      Check Server Payment Status
                    </Text>
                  </TouchableOpacity>
                )}

                {!holdExpired && (
                  <TouchableOpacity
                    onPress={() => setShowManualVerify((v) => !v)}
                    style={{ alignSelf: 'center', paddingVertical: 4 }}
                  >
                    <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '700' }}>
                      {showManualVerify ? 'Hide' : 'Enter'} Signed Razorpay Receipt (Test / HMAC Verification)
                    </Text>
                  </TouchableOpacity>
                )}

                {showManualVerify && !holdExpired && (
                  <View style={[styles.verifyBox, { borderColor: theme.border, backgroundColor: theme.card }]}>
                    <TextInput
                      value={manualPaymentId}
                      onChangeText={setManualPaymentId}
                      placeholder="provider_payment_id (e.g. pay_...)"
                      placeholderTextColor={theme.textMuted}
                      autoCapitalize="none"
                      style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                    />
                    <TextInput
                      value={manualSignature}
                      onChangeText={setManualSignature}
                      placeholder="razorpay_signature (HMAC-SHA256 hex)"
                      placeholderTextColor={theme.textMuted}
                      autoCapitalize="none"
                      style={[styles.input, { color: theme.text, borderColor: theme.border }]}
                    />
                    <TouchableOpacity
                      style={[styles.payBtn, { backgroundColor: '#059669' }]}
                      onPress={() => submitServerConfirmation(manualPaymentId, manualSignature)}
                      disabled={!manualPaymentId.trim() || !manualSignature.trim()}
                    >
                      <Text style={styles.payBtnText}>Verify Signature on Server</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                  <TouchableOpacity
                    style={[styles.secondaryBtn, { flex: 1, borderColor: theme.danger }]}
                    onPress={() => handleCancelAndReleaseSeat('user_cancelled_checkout')}
                  >
                    <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12 }}>
                      Cancel & Release Seat
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.secondaryBtn, { flex: 1, borderColor: theme.border }]}
                    onPress={onClose}
                  >
                    <Text style={{ color: theme.textMuted, fontWeight: '700', fontSize: 12 }}>
                      Close (Keep Hold)
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(2, 6, 23, 0.75)', justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    padding: 22,
    borderTopWidth: 1.5,
    maxWidth: 540,
    maxHeight: '90%',
    width: '100%',
    alignSelf: 'center',
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  brand: { fontSize: 18, fontWeight: '900' },
  sub: { fontSize: 12, marginTop: 2 },
  closeBtn: { padding: 6 },
  amountBox: {
    borderRadius: 18,
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  timerPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  metaNote: { fontSize: 11.5, lineHeight: 17, marginBottom: 12 },
  warnBox: { flexDirection: 'row', gap: 8, backgroundColor: 'rgba(220,38,38,0.12)', padding: 12, borderRadius: 12, marginBottom: 12, alignItems: 'center' },
  infoBox: { flexDirection: 'row', gap: 8, borderWidth: 1, padding: 12, borderRadius: 12, marginBottom: 12, alignItems: 'flex-start' },
  payBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  payBtnText: { color: '#FFF', fontWeight: '900', fontSize: 14.5 },
  secondaryBtn: { borderRadius: 13, borderWidth: 1.2, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  verifyBox: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9, fontSize: 13 },
});
