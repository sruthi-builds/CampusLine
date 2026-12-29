import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, formatRupees } from '../api/client';
import { useTheme } from '../theme/ThemeContext';

export interface PaymentOrderPayload {
  id: string;
  provider: string;
  provider_order_id: string;
  amount_paise: number;
  currency: string;
  razorpay_key_id?: string | null;
  event_title: string;
  kind?: 'event' | 'fest';
}

interface Props {
  visible: boolean;
  payment: PaymentOrderPayload | null;
  holdExpiresAt?: string | null;
  onClose: () => void;
  onSuccess: (result: any) => void;
  onFailure: (message: string) => void;
}

/**
 * Production-safe Razorpay checkout sheet wired strictly to /api/v1/payments/*.
 * Never fakes or simulates successful payment confirmation.
 */
export const RazorpayCheckoutModal: React.FC<Props> = ({
  visible,
  payment,
  holdExpiresAt,
  onClose,
  onSuccess,
  onFailure,
}) => {
  const { theme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(600);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [paymentLinkUrl, setPaymentLinkUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setStatusMessage(null);
      setPaymentLinkUrl(null);
      return;
    }
    if (!holdExpiresAt) return;
    const update = () => {
      const diff = Math.max(0, Math.floor((new Date(holdExpiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [visible, holdExpiresAt]);

  if (!payment) return null;

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;

  const openHostedPaymentLink = async () => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const link = await apiRequest<any>('/payments/link', {
        method: 'POST',
        body: { provider_order_id: payment.provider_order_id, reason: 'checkout_link_requested' },
      });
      const url = link?.short_url || link?.url;
      if (!url) {
        setStatusMessage('Payment provider did not return a checkout URL.');
        return;
      }
      setPaymentLinkUrl(url);
      await Linking.openURL(url);
      setStatusMessage('Complete payment in your browser, then tap "Check Payment Status".');
    } catch (e: any) {
      setStatusMessage(
        e?.status === 503
          ? 'Online payments are not yet configured on this server (Razorpay test/live keys required).'
          : e?.message || 'Unable to start Razorpay checkout link.'
      );
    } finally {
      setBusy(false);
    }
  };

  const checkStatus = async () => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const res = await apiRequest<any>(
        `/payments/status?provider_order_id=${encodeURIComponent(payment.provider_order_id)}&reconcile=true`
      );
      if (res?.confirmed) {
        onSuccess(res);
      } else if (res?.status === 'failed' || res?.status === 'expired') {
        onFailure(`Payment status is ${res.status}. Please register again to retry.`);
      } else {
        setStatusMessage(`Payment is still ${res?.status || 'pending'}. Finish checkout and check again.`);
      }
    } catch (e: any) {
      setStatusMessage(e?.message || 'Unable to verify payment status right now.');
    } finally {
      setBusy(false);
    }
  };

  const cancelAndRelease = async () => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const path = payment.kind === 'fest' ? '/payments/fest-fail' : '/payments/fail';
      await apiRequest(path, {
        method: 'POST',
        body: { provider_order_id: payment.provider_order_id, reason: 'user_cancelled_checkout' },
      });
      onFailure('Checkout cancelled and your held seat has been released.');
    } catch (e: any) {
      setStatusMessage(e?.message || 'Could not cancel this order.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="shield-checkmark" size={18} color="#2563EB" />
                <Text style={[styles.brand, { color: theme.text }]}>Razorpay Checkout</Text>
              </View>
              <Text style={[styles.sub, { color: theme.textMuted }]}>
                {payment.event_title} · Order {payment.provider_order_id}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <View style={[styles.amountBox, { backgroundColor: theme.primarySoft }]}>
            <View>
              <Text style={{ fontSize: 12, color: theme.textMuted }}>Amount Payable ({payment.currency || 'INR'})</Text>
              <Text style={{ fontSize: 28, fontWeight: '800', color: theme.text }}>
                {formatRupees(payment.amount_paise)}
              </Text>
            </View>
            {holdExpiresAt ? (
              <View style={[styles.timerPill, { backgroundColor: secondsLeft < 120 ? '#DC2626' : '#0284C7' }]}>
                <Ionicons name="time-outline" size={14} color="#FFF" />
                <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 12 }}>
                  Seat held {mins}:{secs < 10 ? `0${secs}` : secs}
                </Text>
              </View>
            ) : null}
          </View>

          <Text style={[styles.securityNote, { color: theme.textMuted }]}>
            Payments are verified server-side with Razorpay HMAC-SHA256 signatures and idempotent webhooks.
            Bookings are only confirmed after the server verifies payment.
          </Text>

          {statusMessage ? (
            <View style={[styles.noticeBox, { borderColor: theme.accent }]}>
              <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>{statusMessage}</Text>
            </View>
          ) : null}

          {busy ? (
            <ActivityIndicator size="large" color={theme.primary} style={{ marginVertical: 20 }} />
          ) : (
            <View style={{ gap: 10 }}>
              <TouchableOpacity style={styles.payBtn} onPress={openHostedPaymentLink}>
                <Ionicons name="open-outline" size={16} color="#FFF" />
                <Text style={styles.payBtnText}>
                  {paymentLinkUrl ? 'Re-open Razorpay Checkout Link' : `Pay ${formatRupees(payment.amount_paise)} via Razorpay`}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.verifyBtn, { borderColor: theme.success }]}
                onPress={checkStatus}
              >
                <Ionicons name="refresh-outline" size={16} color={theme.success} />
                <Text style={{ color: theme.success, fontWeight: '800', fontSize: 13.5 }}>
                  Check Payment Status
                </Text>
              </TouchableOpacity>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { borderColor: theme.danger }]}
                  onPress={cancelAndRelease}
                >
                  <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12 }}>
                    Cancel & Release Seat
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { borderColor: theme.border }]}
                  onPress={onClose}
                >
                  <Text style={{ color: theme.textMuted, fontWeight: '600', fontSize: 12 }}>
                    Close (Keep Hold)
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 22,
    borderTopWidth: 1,
    maxWidth: 540,
    width: '100%',
    alignSelf: 'center',
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 16 },
  brand: { fontSize: 18, fontWeight: '800' },
  sub: { fontSize: 12.5, marginTop: 2 },
  closeBtn: { padding: 4 },
  amountBox: {
    borderRadius: 18,
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  timerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  securityNote: { fontSize: 12, marginBottom: 12, lineHeight: 17 },
  noticeBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 11,
    marginBottom: 12,
    backgroundColor: 'rgba(217, 119, 6, 0.1)',
  },
  payBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 14,
    paddingVertical: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  payBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  verifyBtn: {
    borderWidth: 1.5,
    borderRadius: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
