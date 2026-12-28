import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import * as SecureStore from 'expo-secure-store';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestChipRow,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { SERIF_FONT } from '@/theme/destinations';
import { formatPrice, type WalletTicket } from '@/types/events';

interface WalletTicketEx extends WalletTicket {
  ticket_state?: 'valid' | 'used' | 'cancelled' | 'refunded';
}

interface TxRow {
  id: string;
  event_title: string;
  provider_order_id: string;
  amount_paise: number;
  currency: string;
  status: string;
  refund_id: string | null;
  created_at: string;
}

const CACHE_KEY = 'campusline_wallet_tickets_cache_v1';

/** Ticket Collection Arcade — ticket beige, antique gold, forest green dashed collectible stubs. */
export default function WalletScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('wallet');
  const [tickets, setTickets] = useState<WalletTicketEx[]>([]);
  const [txs, setTxs] = useState<TxRow[]>([]);
  const [stateFilter, setStateFilter] = useState<'all' | 'valid' | 'used' | 'cancelled' | 'refunded'>('all');
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      if (!accessToken || user?.role !== 'student') {
        setLoading(false);
        return;
      }
      const [rows, txRows] = await Promise.all([
        apiRequest<WalletTicketEx[]>('/wallet/tickets?include_inactive=true', { token: accessToken }),
        apiRequest<TxRow[]>('/wallet/transactions', { token: accessToken }).catch(() => [] as TxRow[]),
      ]);
      setTickets(rows);
      setTxs(txRows);
      setOffline(false);
      if (Platform.OS === 'web') {
        if (typeof localStorage !== 'undefined') localStorage.setItem(CACHE_KEY, JSON.stringify(rows));
      } else {
        await SecureStore.setItemAsync(CACHE_KEY, JSON.stringify(rows));
      }
    } catch {
      const cached =
        Platform.OS === 'web'
          ? typeof localStorage !== 'undefined'
            ? localStorage.getItem(CACHE_KEY)
            : null
          : await SecureStore.getItemAsync(CACHE_KEY);
      if (cached) {
        setTickets(JSON.parse(cached) as WalletTicketEx[]);
        setOffline(true);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['wallet', 'events'], load);

  if (user && user.role !== 'student') {
    return (
      <DestinationScreen theme="wallet" kicker="Student Only" title="Wallet Unavailable">
        <DestPanel theme="wallet">
          <DestBanner
            theme="wallet"
            tone="warning"
            text="Ticket Wallet and personal payment histories are available only for student accounts."
          />
        </DestPanel>
      </DestinationScreen>
    );
  }

  const visibleTickets = tickets.filter((tk) => {
    if (stateFilter === 'all') return true;
    const st = tk.ticket_state || (tk.attended ? 'used' : 'valid');
    return st === stateFilter;
  });

  const badgeToneForState = (st: string): 'success' | 'danger' | 'secondary' | 'accent' => {
    if (st === 'valid') return 'success';
    if (st === 'used') return 'secondary';
    if (st === 'refunded') return 'accent';
    return 'danger';
  };

  return (
    <DestinationScreen
      theme="wallet"
      kicker="Ticket Collection Arcade"
      title="Ticket Wallet"
      subtitle="Your verified entry passes and signed QR check-in stubs, cached offline."
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void load();
      }}
    >
      {offline ? (
        <DestBanner theme="wallet" tone="warning" text="Offline mode: showing your cached verified tickets." />
      ) : null}
      <DestChipRow
        theme="wallet"
        options={['all', 'valid', 'used', 'cancelled', 'refunded']}
        value={stateFilter}
        onSelect={(v) => setStateFilter(v as typeof stateFilter)}
      />
      {loading ? (
        <ActivityIndicator size="large" color={t.accent} style={{ marginVertical: 24 }} />
      ) : visibleTickets.length === 0 ? (
        <DestPanel theme="wallet">
          <Text style={{ color: t.text, fontWeight: '800', fontSize: 16, fontFamily: SERIF_FONT }}>
            {stateFilter === 'all' ? 'No tickets yet' : `No ${stateFilter} tickets`}
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>
            Confirmed event passes and signed QR codes appear here as collectible stubs ready for offline check-in.
          </Text>
        </DestPanel>
      ) : (
        visibleTickets.map((tk) => {
          const tstate = tk.ticket_state || (tk.attended ? 'used' : 'valid');
          return (
          <View
            key={tk.registration_id}
            style={[
              styles.stub,
              {
                backgroundColor: t.surface,
                borderColor: t.accent,
                opacity: tstate === 'cancelled' || tstate === 'refunded' ? 0.78 : 1,
              },
            ]}
          >
            <View style={[styles.strip, { backgroundColor: tk.accent_color || t.accent }]} />
            <View style={styles.passBody}>
              <View style={styles.topRow}>
                <Text style={{ color: t.accentSecondary, fontSize: 10.5, fontWeight: '900', letterSpacing: 1 }}>
                  {tk.club_name.toUpperCase()}
                </Text>
                <DestBadge theme="wallet" label={formatPrice(tk.amount_paise, tk.currency)} tone="accent" />
              </View>
              <Text style={{ color: t.text, fontSize: 20, fontWeight: '900', fontFamily: SERIF_FONT }}>
                {tk.event_title}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                {tk.venue} · {formatTimestampInCollegeTz(tk.start_at, user?.college?.timezone)}
              </Text>
              <View style={styles.badgeRow}>
                <DestBadge
                  theme="wallet"
                  label={tstate.toUpperCase()}
                  tone={badgeToneForState(tstate)}
                />
                {tk.od_marked || tk.od_eligible ? (
                  <DestBadge
                    theme="wallet"
                    label={tk.od_marked ? 'OD Marked' : 'OD Eligible'}
                    tone="success"
                  />
                ) : null}
              </View>
              <View style={[styles.perfLine, { borderColor: t.border }]} />
              <View style={[styles.qrBox, { backgroundColor: t.surfaceAlt, borderColor: t.border, alignItems: 'center' }]}>
                <Text style={{ color: t.accent, fontSize: 9.5, fontWeight: '900', letterSpacing: 1 }}>
                  {tstate === 'cancelled' || tstate === 'refunded' ? 'REVOKED QR PASS' : 'SIGNED QR PASS CODE'}
                </Text>
                {tstate !== 'cancelled' && tstate !== 'refunded' ? (
                  <View style={styles.qrFrame}>
                    <QRCode value={tk.qr_payload} size={164} backgroundColor="#FFFFFF" color="#111827" />
                  </View>
                ) : null}
                <Text
                  selectable
                  style={{
                    color: t.textMuted,
                    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
                    fontSize: 10,
                    textAlign: 'center',
                  }}
                >
                  {tk.qr_payload}
                </Text>
              </View>
            </View>
          </View>
          );
        })
      )}
      {txs.length > 0 ? (
        <DestPanel theme="wallet">
          <Text style={{ color: t.text, fontSize: 16.5, fontWeight: '900', fontFamily: SERIF_FONT }}>
            Transaction History ({txs.length})
          </Text>
          {txs.map((tx) => (
            <View key={tx.id} style={[styles.qrBox, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
              <View style={styles.topRow}>
                <Text style={{ color: t.text, fontWeight: '800', fontSize: 13.5, flex: 1 }}>{tx.event_title}</Text>
                <DestBadge theme="wallet" label={tx.status} tone={tx.status === 'paid' ? 'success' : tx.status === 'refunded' ? 'accent' : 'danger'} />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                {formatPrice(tx.amount_paise, tx.currency)} · {tx.provider_order_id}
                {tx.refund_id ? ` · Refund ${tx.refund_id}` : ''}
              </Text>
            </View>
          ))}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  stub: { borderRadius: 14, borderWidth: 1.8, borderStyle: 'dashed', overflow: 'hidden' },
  strip: { height: 10 },
  passBody: { padding: 16, gap: 7 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  perfLine: { borderBottomWidth: 1.4, borderStyle: 'dashed', marginVertical: 4 },
  qrBox: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
  qrFrame: { padding: 10, borderRadius: 10, backgroundColor: '#FFFFFF' },
});
