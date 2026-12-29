import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  apiRequest,
  cacheWalletTickets,
  formatCollegeTime,
  formatRupees,
  loadCachedWalletTickets,
} from '../api/client';
import { QrCodeSvg } from '../components/QrCodeSvg';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

const STATUS_STYLE: Record<string, { bg: string; label: string }> = {
  valid: { bg: '#059669', label: 'VALID PASS' },
  used: { bg: '#0284C7', label: 'USED · CHECKED IN' },
  cancelled: { bg: '#64748B', label: 'CANCELLED' },
  refunded: { bg: '#D97706', label: 'REFUNDED' },
  pending_payment: { bg: '#7C3AED', label: 'PAYMENT PENDING' },
};

export const WalletScreen: React.FC<{ refreshTick: number }> = ({ refreshTick }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [tickets, setTickets] = useState<any[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const tz = user?.college_timezone || 'Asia/Kolkata';

  const loadTickets = useCallback(async () => {
    setRefreshing(true);
    try {
      if (user?.role !== 'student') {
        setTickets([]);
        setOfflineMode(false);
        return;
      }
      const fresh = await apiRequest<any[]>('/wallet/tickets?include_inactive=true');
      const list = Array.isArray(fresh) ? fresh : [];
      setTickets(list);
      setOfflineMode(false);
      await cacheWalletTickets(list);
      setSavedAt(new Date().toISOString());
      if (list.length > 0 && !expandedId) {
        setExpandedId(list[0].registration_id);
      }
    } catch {
      const cached = await loadCachedWalletTickets();
      setTickets(cached.tickets);
      setSavedAt(cached.savedAt);
      setOfflineMode(true);
    } finally {
      setRefreshing(false);
    }
  }, [expandedId, user?.role]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets, refreshTick]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={loadTickets} />}
    >
      <View style={styles.header}>
        <View>
          <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.3 }}>
            BOARDING PASSES & QR
          </Text>
          <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text }}>Wallet</Text>
        </View>
        <View style={[styles.offlineBadge, { backgroundColor: offlineMode ? '#D97706' : 'rgba(5,150,105,0.16)' }]}>
          <Ionicons name={offlineMode ? 'cloud-offline' : 'shield-checkmark'} size={14} color={offlineMode ? '#FFF' : '#059669'} />
          <Text style={{ color: offlineMode ? '#FFF' : '#059669', fontWeight: '800', fontSize: 11 }}>
            {offlineMode ? 'Offline Cache' : 'Offline Ready'}
          </Text>
        </View>
      </View>

      {savedAt && (
        <Text style={{ fontSize: 11.5, color: theme.textMuted, marginBottom: 14 }}>
          Tickets are cached locally for offline gate scanning. Synced {new Date(savedAt).toLocaleTimeString()}.
        </Text>
      )}

      {user?.role !== 'student' ? (
        <View style={[styles.emptyBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Ionicons name="wallet-outline" size={44} color={theme.textMuted} />
          <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginTop: 10 }}>Student Ticket Wallet</Text>
          <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 4 }}>
            Event tickets and QR passes are issued to registered student accounts.
          </Text>
        </View>
      ) : tickets.length === 0 ? (
        <View style={[styles.emptyBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Ionicons name="wallet-outline" size={44} color={theme.textMuted} />
          <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginTop: 10 }}>No Tickets Yet</Text>
          <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 4 }}>
            Register for an event on the Ferris Wheel to receive your signed QR boarding pass here!
          </Text>
        </View>
      ) : (
        <View style={{ gap: 14 }}>
          {tickets.map((t) => {
            const key = t.registration_id;
            const expanded = expandedId === key;
            const stateKey = t.ticket_state || t.status || 'valid';
            const badge = STATUS_STYLE[stateKey] || STATUS_STYLE.valid;
            const accent = t.accent_color || theme.primary;
            return (
              <TouchableOpacity
                key={key}
                activeOpacity={0.92}
                onPress={() => setExpandedId(expanded ? null : key)}
                style={[styles.passCard, { backgroundColor: theme.card, borderColor: accent }]}
              >
                <View style={[styles.passHeader, { backgroundColor: accent }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 10, fontWeight: '900', letterSpacing: 1 }}>
                      {(t.club_name || 'CLUB').toUpperCase()}
                    </Text>
                    <Text style={{ color: '#FFF', fontSize: 17, fontWeight: '900' }}>{t.event_title}</Text>
                  </View>
                  <View style={[styles.statusPill, { backgroundColor: badge.bg }]}>
                    <Text style={{ color: '#FFF', fontSize: 9.5, fontWeight: '900' }}>{badge.label}</Text>
                  </View>
                </View>

                <View style={{ padding: 16, gap: 6 }}>
                  <Text style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}>
                    {formatCollegeTime(t.start_at, tz, 'full')}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                    {t.venue} · {formatRupees(t.amount_paise)} {t.od_eligible ? (t.od_marked ? '· OD Marked ✓' : '· OD Eligible') : ''}
                  </Text>
                  {expanded && t.qr_payload ? (
                    <View style={styles.qrBox}>
                      <QrCodeSvg value={t.qr_payload} size={184} />
                      <Text style={{ fontSize: 10.5, color: '#475569', fontWeight: '700', marginTop: 8 }}>
                        Signed ticket · show with College ID at gate
                      </Text>
                    </View>
                  ) : (
                    <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800', marginTop: 4 }}>
                      {expanded ? 'No QR payload available' : 'Tap to expand signed QR code'}
                    </Text>
                  )}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 48, paddingBottom: 110, maxWidth: 620, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  offlineBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  emptyBox: { borderRadius: 22, padding: 28, alignItems: 'center', borderWidth: 1, marginTop: 18 },
  passCard: { borderRadius: 22, overflow: 'hidden', borderWidth: 1.5, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 10, elevation: 4 },
  passHeader: { padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  qrBox: { alignItems: 'center', backgroundColor: '#FFFFFF', padding: 16, borderRadius: 16, marginTop: 10 },
});
