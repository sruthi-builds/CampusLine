import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import { apiRequest } from '@/api/client';
import { Banner, Card } from '@/components/UI';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice, type WalletTicket } from '@/types/events';

const CACHE_KEY = 'campusline_wallet_tickets_cache_v1';

export default function WalletScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();
  const [tickets, setTickets] = useState<WalletTicket[]>([]);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      if (!accessToken) return;
      const rows = await apiRequest<WalletTicket[]>('/wallet/tickets', { token: accessToken });
      setTickets(rows);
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
        setTickets(JSON.parse(cached) as WalletTicket[]);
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

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={palette.primary} />}
      >
        <View style={styles.inner}>
          <Text style={[styles.heading, { color: palette.text }]}>Ticket Wallet</Text>
          {offline ? <Banner tone="warning" text="Offline mode: showing your cached verified tickets." /> : null}
          {loading ? (
            <ActivityIndicator size="large" color={palette.primary} />
          ) : tickets.length === 0 ? (
            <Card>
              <Text style={{ color: palette.text, fontWeight: '700' }}>No confirmed tickets yet</Text>
              <Text style={{ color: palette.textMuted, fontSize: 13 }}>
                Confirmed event passes and signed QR codes appear here for offline check-in.
              </Text>
            </Card>
          ) : (
            tickets.map((t) => (
              <View key={t.registration_id} style={[styles.pass, { backgroundColor: palette.surface, borderColor: t.accent_color || palette.primary }]}>
                <View style={[styles.strip, { backgroundColor: t.accent_color || palette.primary }]} />
                <View style={styles.passBody}>
                  <Text style={{ color: palette.primary, fontSize: 10.5, fontWeight: '800', letterSpacing: 1 }}>
                    {t.club_name.toUpperCase()} · {formatPrice(t.amount_paise, t.currency)}
                  </Text>
                  <Text style={{ color: palette.text, fontSize: 19, fontWeight: '900' }}>{t.event_title}</Text>
                  <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
                    {t.venue} · {formatTimestampInCollegeTz(t.start_at, user?.college?.timezone)}
                  </Text>
                  <Text style={{ color: t.attended ? palette.success : palette.textMuted, fontSize: 12, fontWeight: '700' }}>
                    {t.attended ? '✓ Checked In' : 'Ready for Check-In'}
                    {t.od_marked ? ' · OD Marked' : t.od_eligible ? ' · OD Eligible' : ''}
                  </Text>
                  <View style={[styles.qrBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                    <Text style={{ color: palette.textMuted, fontSize: 9.5, fontWeight: '800', letterSpacing: 1 }}>SIGNED QR PASS CODE</Text>
                    <Text selectable style={{ color: palette.text, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11 }}>
                      {t.qr_payload}
                    </Text>
                  </View>
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 14, paddingBottom: 38 },
  inner: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 14 },
  heading: { fontSize: 22, fontWeight: '900' },
  pass: { borderRadius: 18, borderWidth: 1.8, overflow: 'hidden' },
  strip: { height: 10 },
  passBody: { padding: 16, gap: 6 },
  qrBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 4, marginTop: 6 },
});
