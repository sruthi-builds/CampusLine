import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { router, useLocalSearchParams } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { useSyncRefetch } from '@/context/SyncContext';
import { formatPrice, type EventItem, type EventRegistration } from '@/types/events';

interface EventAnalytics {
  capacity: number;
  is_paid: boolean;
  total_registration_records?: number;
  total_applications: number;
  confirmed_registrations: number;
  attended_count?: number;
  pending_payment_registrations?: number;
  waitlist_offered_registrations?: number;
  waitlisted_registrations: number;
  refunded_registrations: number;
  cancelled_registrations: number;
}

export default function EventSheetScreen() {
  const { eventId } = useLocalSearchParams<{ eventId?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('events');
  const isCollegeAdmin = user?.role === 'college_admin';

  const [ev, setEv] = useState<EventItem | null>(null);
  const [analytics, setAnalytics] = useState<EventAnalytics | null>(null);
  const [regs, setRegs] = useState<EventRegistration[]>([]);
  const [sheetVersions, setSheetVersions] = useState<{ id: string; version_number: number; created_at: string }[]>([]);
  const [search, setSearch] = useState('');
  const [regsRestricted, setRegsRestricted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    const id = typeof eventId === 'string' ? eventId.trim() : '';
    if (!id || !accessToken) {
      setEv(null);
      setRegs([]);
      setLoading(false);
      setError('Invalid event ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setRegsRestricted(false);
    setEv(null);
    setRegs([]);
    setAnalytics(null);
    setSheetVersions([]);
    try {
      const [item, an] = await Promise.all([
        apiRequest<EventItem>(`/events/${encodeURIComponent(id)}`, { token: accessToken }),
        apiRequest<EventAnalytics>(`/events/${encodeURIComponent(id)}/analytics`, { token: accessToken }).catch(() => null),
      ]);
      setEv(item);
      setAnalytics(an);
      try {
        const [rRows, vRows] = await Promise.all([
          apiRequest<EventRegistration[]>(`/events/${encodeURIComponent(id)}/registrations`, { token: accessToken }),
          apiRequest<{ id: string; version_number: number; created_at: string }[]>(`/events/${encodeURIComponent(id)}/sheet/versions`, { token: accessToken }),
        ]);
        setRegs(Array.isArray(rRows) ? rRows : []);
        setSheetVersions(Array.isArray(vRows) ? vRows : []);
      } catch (err) {
        if (isCollegeAdmin && (err as { status?: number })?.status === 403) {
          setRegsRestricted(true);
        } else {
          throw err;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load registration sheet.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, eventId, isCollegeAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  useSyncRefetch(['events'], load);

  const exportFile = async (format: 'csv' | 'xlsx') => {
    if (!ev || !accessToken) return;
    setError(null);
    const path = format === 'csv' ? `/events/${ev.id}/registrations/export` : `/events/${ev.id}/registrations/export.xlsx`;
    const filename = `event-${ev.id}-registrations.${format}`;
    try {
      if (Platform.OS === 'web') {
        const res = await fetch(`${API_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!res.ok) throw new Error(`Export failed (${res.status}).`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const destUri = `${FileSystem.documentDirectory}${filename}`;
        const dl = await FileSystem.downloadAsync(`${API_BASE_URL}${path}`, destUri, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (dl.status !== 200) throw new Error(`Export failed (${dl.status}).`);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(dl.uri);
        } else {
          setFeedback(`Saved export to ${filename}.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const filtered = regs.filter((r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (r.user_name || '').toLowerCase().includes(q) || (r.user_email || '').toLowerCase().includes(q) || r.status.toLowerCase().includes(q);
  });

  return (
    <DestinationScreen
      theme="events"
      kicker="Registration Sheet"
      title={ev ? ev.title : 'Registration Sheet'}
      subtitle={ev ? `${ev.club_name} · ${formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)}` : undefined}
      refreshing={loading}
      onRefresh={() => void load()}
    >
      <DestButton
        theme="events"
        title="← Back"
        variant="secondary"
        onPress={() => (router.canGoBack() ? router.back() : router.replace(ev ? `/(manage)/event-detail/${ev.id}` as never : '/home'))}
      />
      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}
      {loading ? <ActivityIndicator color={t.accent} style={{ marginVertical: 20 }} /> : null}

      {analytics ? (
        <DestPanel theme="events">
          <View style={styles.rowBetween}>
            <Text style={[styles.sectionTitle, { color: t.accent }]}>
              Summary {analytics.is_paid ? '(Paid Event)' : '(Free Event)'}
            </Text>
            <DestBadge theme="events" label={`${analytics.confirmed_registrations}/${analytics.capacity} confirmed`} tone="accent" />
          </View>
          <Text style={{ color: t.text, fontSize: 13 }}>
            Attended: {analytics.attended_count ?? 0}/{analytics.confirmed_registrations} · Pending pay: {analytics.pending_payment_registrations ?? 0} · WL offered: {analytics.waitlist_offered_registrations ?? 0}
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
            Waitlist: {analytics.waitlisted_registrations} · Refunded: {analytics.refunded_registrations} · Cancelled: {analytics.cancelled_registrations} · All records: {analytics.total_registration_records ?? analytics.total_applications}
          </Text>
        </DestPanel>
      ) : null}

      {ev && regsRestricted ? (
        <DestPanel theme="events">
          <DestBanner
            theme="events"
            tone="info"
            text="Aggregate totals are shown above. Individual student registration sheets are accessible to authorised club coordinators and Club Heads."
          />
        </DestPanel>
      ) : null}

      {ev && !regsRestricted ? (
        <DestPanel theme="events">
          <View style={styles.rowWrap}>
            <DestButton theme="events" title="Export CSV" variant="secondary" onPress={() => void exportFile('csv')} />
            <DestButton theme="events" title="Export Excel" variant="secondary" onPress={() => void exportFile('xlsx')} />
            <DestButton
              theme="events"
              title="Save Snapshot"
              variant="secondary"
              loading={busy}
              onPress={async () => {
                if (!accessToken) return;
                setBusy(true);
                try {
                  const v = await apiRequest<{ version_number: number }>(`/events/${ev.id}/sheet/snapshot`, { method: 'POST', token: accessToken });
                  setFeedback(`Saved sheet snapshot v${v.version_number}.`);
                  await load();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Snapshot failed.');
                } finally {
                  setBusy(false);
                }
              }}
            />
          </View>
          {sheetVersions.length > 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 12 }}>
              Saved versions: {sheetVersions.map((v) => `v${v.version_number}`).join(', ')}
            </Text>
          ) : null}
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Filter by name, email, or status..."
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          {filtered.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 13 }}>No matching registrations.</Text>
          ) : (
            filtered.map((r) => (
              <View key={r.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                <Text style={{ color: t.text, fontWeight: '700' }}>
                  {r.user_name || r.user_email} · {r.status}{r.od_marked ? ' · OD ✓' : ''}
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>
                  {r.user_email} · {formatPrice(r.amount_paise)}
                </Text>
                <DestButton
                  theme="events"
                  title={r.od_marked ? 'Unmark OD' : 'Mark OD'}
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusy(true);
                    try {
                      await apiRequest(`/events/${ev.id}/registrations/${r.id}`, {
                        method: 'PATCH',
                        token: accessToken,
                        body: JSON.stringify({ od_marked: !r.od_marked }),
                      });
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not update OD.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </View>
            ))
          )}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 15.5, fontWeight: '800' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  box: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});
