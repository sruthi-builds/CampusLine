import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice } from '@/types/events';

interface PaymentStatusResp {
  kind: 'event' | 'fest';
  provider_order_id: string;
  status: string;
  confirmed: boolean;
  registration_id?: string | null;
  registration_status?: string | null;
  event_id?: string | null;
  purchase_id?: string | null;
  pass_id?: string | null;
  amount_paise: number;
  currency: string;
}

/**
 * Deep-link target for `campusline://payment-return` after hosted Razorpay checkout.
 * Security rule: NEVER trust status parameters in the return URL. Always query the
 * backend (`GET /payments/status`) as the single source of truth.
 */
export default function PaymentReturnScreen() {
  const params = useLocalSearchParams<{
    provider_order_id?: string;
    order_id?: string;
    razorpay_payment_link_reference_id?: string;
    reference_id?: string;
  }>();
  const { accessToken, loading: authLoading } = useAuth();
  const { palette } = useTheme();

  const orderId = (
    params.provider_order_id ||
    params.razorpay_payment_link_reference_id ||
    params.reference_id ||
    params.order_id ||
    ''
  ).trim();

  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<PaymentStatusResp | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkStatus = useCallback(async () => {
    if (!accessToken || !orderId) return;
    setChecking(true);
    setError(null);
    try {
      const data = await apiRequest<PaymentStatusResp>(
        `/payments/status?provider_order_id=${encodeURIComponent(orderId)}`,
        { token: accessToken }
      );
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify payment status with server.');
    } finally {
      setChecking(false);
    }
  }, [accessToken, orderId]);

  useEffect(() => {
    if (!authLoading && accessToken && orderId) {
      void checkStatus();
    }
  }, [authLoading, accessToken, orderId, checkStatus]);

  const title = !orderId
    ? 'Returned from Checkout'
    : result?.confirmed
      ? 'Payment Confirmed'
      : result?.status === 'failed' || result?.status === 'expired' || result?.status === 'cancelled'
        ? 'Payment Not Completed'
        : 'Verification Pending';

  const body = !orderId
    ? 'No order reference was included in the return link. Open your Wallet, Event, or Fest Pass screen to refresh status.'
    : !accessToken && !authLoading
      ? 'Please log in to verify your payment status with the server.'
      : result?.confirmed
        ? `Confirmed by server for ${formatPrice(result.amount_paise, result.currency)} (${result.provider_order_id}).`
        : result
          ? `Server status is "${result.status}". Returning from Razorpay does not confirm payment — tap Refresh Payment Status once the webhook completes.`
          : 'Checking server-authoritative payment status. Returning from checkout alone never confirms a booking.';

  const navigateHome = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/home');
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.heading, { color: palette.text }]}>{title}</Text>
        <Text style={[styles.copy, { color: palette.textMuted }]}>{body}</Text>

        {checking || authLoading ? (
          <ActivityIndicator size="small" color={palette.accent} style={{ marginVertical: 8 }} />
        ) : null}

        {error ? (
          <View style={[styles.errorBox, { borderColor: palette.danger }]}>
            <Text style={{ color: palette.danger, fontSize: 13 }}>{error}</Text>
          </View>
        ) : null}

        {orderId && accessToken ? (
          <Pressable
            onPress={() => void checkStatus()}
            disabled={checking}
            style={[styles.btn, { backgroundColor: palette.accent, opacity: checking ? 0.6 : 1 }]}
          >
            <Text style={[styles.btnText, { color: '#FFFFFF' }]}>Refresh Payment Status</Text>
          </Pressable>
        ) : null}

        {result?.confirmed && result.kind === 'event' ? (
          <Pressable
            onPress={() => router.replace('/(student)/wallet')}
            style={[styles.btn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, borderWidth: 1 }]}
          >
            <Text style={[styles.btnText, { color: palette.text }]}>Open Wallet</Text>
          </Pressable>
        ) : null}

        {result?.confirmed && result.kind === 'fest' ? (
          <Pressable
            onPress={() => router.replace('/(student)/fests')}
            style={[styles.btn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, borderWidth: 1 }]}
          >
            <Text style={[styles.btnText, { color: palette.text }]}>View Fest Passes</Text>
          </Pressable>
        ) : null}

        {!accessToken && !authLoading ? (
          <Pressable
            onPress={() => router.replace('/login')}
            style={[styles.btn, { backgroundColor: palette.accent }]}
          >
            <Text style={[styles.btnText, { color: '#FFFFFF' }]}>Log In</Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={navigateHome}
          style={[styles.btn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, borderWidth: 1 }]}
        >
          <Text style={[styles.btnText, { color: palette.text }]}>Back to CampusLine</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 420, borderRadius: 16, borderWidth: 1, padding: 20, gap: 12 },
  heading: { fontSize: 20, fontWeight: '800' },
  copy: { fontSize: 14, lineHeight: 20 },
  errorBox: { borderWidth: 1, borderRadius: 10, padding: 10 },
  btn: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center' },
  btnText: { fontSize: 14, fontWeight: '700' },
});
