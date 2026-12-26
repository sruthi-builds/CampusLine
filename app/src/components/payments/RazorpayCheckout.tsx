import React, { useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { DestBanner, DestButton, useDestination } from '@/components/world/DestinationScreen';
import type { DestinationId } from '@/theme/destinations';
import { formatPrice } from '@/types/events';

export interface CheckoutOrder {
  provider: string;
  provider_order_id: string;
  amount_paise: number;
  currency: string;
  razorpay_key_id: string | null;
  is_mock?: boolean;
}

interface RazorpayCheckoutProps {
  theme: DestinationId;
  kind: 'event' | 'fest';
  order: CheckoutOrder;
  title: string;
  userName?: string;
  userEmail?: string;
  accessToken: string;
  onConfirmed: () => Promise<void> | void;
  onFailed: () => Promise<void> | void;
  onRefreshStatus?: () => Promise<void> | void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

async function loadWebRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (window.Razorpay) return true;
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

/**
 * Real Razorpay checkout wrapper with honest fallbacks:
 * - Web: loads Razorpay checkout.js directly.
 * - EAS Dev Build / Standalone APK: uses react-native-razorpay (UPI Intent) via dynamic require.
 * - Expo Go: creates a hosted Payment Link via POST /payments/link and opens in browser.
 * - Local dev without credentials: shows clear notice and never fakes payment success.
 */
export function RazorpayCheckout({
  theme,
  kind,
  order,
  title,
  userName,
  userEmail,
  accessToken,
  onConfirmed,
  onFailed,
  onRefreshStatus,
}: RazorpayCheckoutProps) {
  const t = useDestination(theme);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const confirmEndpoint = kind === 'fest' ? '/payments/fest-confirm' : '/payments/confirm';
  const failEndpoint = kind === 'fest' ? '/payments/fest-fail' : '/payments/fail';
  const isMockOrder =
    order.is_mock === true ||
    order.provider === 'razorpay_mock_dev' ||
    !order.razorpay_key_id ||
    order.razorpay_key_id === 'rzp_test_demo' ||
    order.provider_order_id.startsWith('order_test_');

  const verifyWithServer = async (paymentId: string, signature: string) => {
    await apiRequest(confirmEndpoint, {
      method: 'POST',
      token: accessToken,
      body: JSON.stringify({
        provider_order_id: order.provider_order_id,
        provider_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });
    await onConfirmed();
  };

  const launchHostedLink = async () => {
    setBusy(true);
    setErr(null);
    setInfo(null);
    try {
      const link = await apiRequest<{ short_url?: string }>('/payments/link', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ provider_order_id: order.provider_order_id, reason: 'expo_go_hosted' }),
      });
      if (!link.short_url) {
        throw new Error('Payment link URL was not returned by Razorpay.');
      }
      await Linking.openURL(link.short_url);
      setInfo('Opened Razorpay Payment Link. After completing payment, tap Refresh Status below.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create hosted payment link.');
    } finally {
      setBusy(false);
    }
  };

  const launchCheckout = async () => {
    if (isMockOrder) {
      setInfo(
        'Razorpay test/live keys are not configured on this server. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend/.env to launch real checkout, or confirm via a signed server webhook.'
      );
      return;
    }

    setBusy(true);
    setErr(null);
    setInfo(null);
    try {
      if (Platform.OS === 'web') {
        const ok = await loadWebRazorpayScript();
        if (!ok || !window.Razorpay) {
          throw new Error('Could not load Razorpay Checkout script.');
        }
        const rzp = new window.Razorpay({
          key: order.razorpay_key_id,
          amount: order.amount_paise,
          currency: order.currency,
          name: 'CampusLine',
          description: title,
          order_id: order.provider_order_id,
          prefill: { name: userName || '', email: userEmail || '' },
          handler: async (resp: { razorpay_payment_id: string; razorpay_signature: string }) => {
            try {
              await verifyWithServer(resp.razorpay_payment_id, resp.razorpay_signature);
            } catch (verErr) {
              setErr(verErr instanceof Error ? verErr.message : 'Server signature verification failed.');
            }
          },
          modal: {
            ondismiss: () => setInfo('Checkout closed. Your seat remains held until the timer expires.'),
          },
        });
        rzp.open();
        setBusy(false);
        return;
      }

      // Native mobile: try react-native-razorpay (present in EAS dev builds/APKs, absent in Expo Go)
      let NativeRazorpay: { open: (opts: Record<string, unknown>) => Promise<{ razorpay_payment_id: string; razorpay_signature: string }> } | null = null;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        NativeRazorpay = require('react-native-razorpay').default;
      } catch {
        NativeRazorpay = null;
      }

      if (NativeRazorpay?.open) {
        const resp = await NativeRazorpay.open({
          key: order.razorpay_key_id,
          amount: order.amount_paise,
          currency: order.currency,
          name: 'CampusLine',
          description: title,
          order_id: order.provider_order_id,
          prefill: { name: userName || '', email: userEmail || '' },
        });
        await verifyWithServer(resp.razorpay_payment_id, resp.razorpay_signature);
        return;
      }

      // Expo Go fallback: hosted Razorpay Payment Link
      await launchHostedLink();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Payment checkout failed or was cancelled.');
    } finally {
      setBusy(false);
    }
  };

  const cancelAndRelease = async () => {
    setBusy(true);
    setErr(null);
    try {
      await apiRequest(failEndpoint, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ provider_order_id: order.provider_order_id, reason: 'user_cancelled_checkout' }),
      });
      await onFailed();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not release reservation.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.wrap, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
      <Text style={[styles.orderMeta, { color: t.text }]}>
        Order {order.provider_order_id} · {formatPrice(order.amount_paise, order.currency)}
      </Text>
      {isMockOrder ? (
        <DestBanner
          theme={theme}
          tone="warning"
          text="Dev/Mock order (Razorpay keys not configured). Real payment is NOT simulated as successful."
        />
      ) : null}
      {info ? <DestBanner theme={theme} tone="info" text={info} /> : null}
      {err ? <DestBanner theme={theme} tone="error" text={err} /> : null}
      <DestButton
        theme={theme}
        title={isMockOrder ? 'Checkout Requires Razorpay Keys' : `Pay ${formatPrice(order.amount_paise, order.currency)}`}
        loading={busy}
        onPress={() => void launchCheckout()}
      />
      {!isMockOrder && Platform.OS !== 'web' ? (
        <DestButton
          theme={theme}
          title="Open Hosted Payment Link (Expo Go)"
          variant="secondary"
          loading={busy}
          onPress={() => void launchHostedLink()}
        />
      ) : null}
      {onRefreshStatus ? (
        <DestButton
          theme={theme}
          title="Refresh Payment Status"
          variant="secondary"
          loading={busy}
          onPress={() => void onRefreshStatus()}
        />
      ) : null}
      <DestButton
        theme={theme}
        title="Cancel Payment & Release Seat"
        variant="danger"
        loading={busy}
        onPress={() => void cancelAndRelease()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  orderMeta: { fontSize: 13, fontWeight: '800' },
});
