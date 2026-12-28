import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { RazorpayCheckout, type CheckoutOrder } from '@/components/payments/RazorpayCheckout';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { formatPrice } from '@/types/events';

interface FestPass {
  id: string;
  name: string;
  pass_type: 'common' | 'tier' | 'choose_n';
  tier: string | null;
  max_choices: number | null;
  price_paise: number;
  capacity: number;
  sold_count?: number;
  seats_remaining?: number;
}

interface FestItem {
  id: string;
  name: string;
  description: string;
  start_at: string;
  end_at: string;
  reg_close_at?: string | null;
  od_per_day: boolean;
  passes: FestPass[];
  sub_events: { id: string; title: string; tier: string; start_at: string; end_at: string }[];
}

interface MyPass {
  id: string;
  pass_name: string;
  pass_type: string;
  fest_name: string;
  status?: string;
  amount_paise?: number;
  refund_id?: string | null;
}

export default function FestsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('fests');

  const [fests, setFests] = useState<FestItem[]>([]);
  const [myPasses, setMyPasses] = useState<MyPass[]>([]);
  const [selectedEvents, setSelectedEvents] = useState<Record<string, string[]>>({});
  const [clashes, setClashes] = useState<string[]>([]);
  const [pendingFestOrder, setPendingFestOrder] = useState<{ title: string; order: CheckoutOrder } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Faculty create fest & single-pass state
  const [festName, setFestName] = useState('');
  const [festDesc, setFestDesc] = useState('');
  const [festIsPaid, setFestIsPaid] = useState(false);
  const [festPassPrice, setFestPassPrice] = useState('');
  const [festPassCap, setFestPassCap] = useState('');
  const [festStartDate, setFestStartDate] = useState('');
  const [festStartTime, setFestStartTime] = useState('');
  const [festEndDate, setFestEndDate] = useState('');
  const [festEndTime, setFestEndTime] = useState('');
  const [festRegDate, setFestRegDate] = useState('');
  const [festRegTime, setFestRegTime] = useState('');
  const [festConflicts, setFestConflicts] = useState<{ id: string; kind: string; title: string }[]>([]);
  const [linkEventId, setLinkEventId] = useState('');
  const [analyticsByFest, setAnalyticsByFest] = useState<
    Record<
      string,
      {
        total_registrations: number;
        confirmed_passes: number;
        pending_payments: number;
        refunded_count: number;
      }
    >
  >({});

  const isStudent = user?.role === 'student';
  const isFaculty = user?.role === 'faculty' || user?.role === 'college_admin';

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    try {
      const [fRows, pRows] = await Promise.all([
        apiRequest<FestItem[]>('/fests', { token: accessToken }),
        apiRequest<MyPass[]>('/fests/my-passes', { token: accessToken }),
      ]);
      setFests(fRows);
      setMyPasses(pRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load fests.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSubEvent = (passId: string, eventId: string) => {
    setSelectedEvents((prev) => {
      const curr = prev[passId] || [];
      return {
        ...prev,
        [passId]: curr.includes(eventId) ? curr.filter((x) => x !== eventId) : [...curr, eventId],
      };
    });
  };

  const buyPass = async (pass: FestPass) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    setClashes([]);
    try {
      const res = await apiRequest<{
        id: string;
        status: string;
        time_clashes: string[];
        payment_order?: CheckoutOrder | null;
      }>(`/fests/passes/${pass.id}/purchase`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ selected_event_ids: selectedEvents[pass.id] || [] }),
      });
      setClashes(res.time_clashes || []);
      if (res.status === 'pending_payment' && res.payment_order) {
        setPendingFestOrder({ title: pass.name, order: res.payment_order });
        setFeedback(`Pass "${pass.name}" reserved. Complete payment below to activate it.`);
      } else {
        setFeedback(`Pass "${pass.name}" confirmed!`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not purchase fest pass.');
    } finally {
      setBusy(false);
    }
  };

  const parseLocalDT = (dateStr: string, timeStr: string): Date | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) || !/^\d{2}:\d{2}$/.test(timeStr.trim())) return null;
    const [y, m, d] = dateStr.trim().split('-').map(Number);
    const [hh, mm] = timeStr.trim().split(':').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
    const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };

  const parseFestSchedule = (): { start: Date; end: Date; regClose: Date | null } | null => {
    const start = parseLocalDT(festStartDate, festStartTime);
    const end = parseLocalDT(festEndDate, festEndTime);
    if (!start || !end) {
      setError('Enter Start and End Date (YYYY-MM-DD) and Time (HH:MM).');
      return null;
    }
    if (end <= start) {
      setError('Fest end date/time must be later than start date/time.');
      return null;
    }
    let regClose: Date | null = null;
    if (festRegDate.trim() || festRegTime.trim()) {
      regClose = parseLocalDT(festRegDate, festRegTime);
      if (!regClose) {
        setError('Enter both Registration Deadline Date (YYYY-MM-DD) and Time (HH:MM), or leave both empty.');
        return null;
      }
      if (regClose > end) {
        setError('Registration deadline cannot be after the fest ends.');
        return null;
      }
    }
    return { start, end, regClose };
  };

  const createFest = async () => {
    if (!accessToken || !festName.trim() || busy) return;
    const sched = parseFestSchedule();
    if (!sched) return;
    const parsedCap = parseInt(festPassCap.trim(), 10);
    if (!Number.isFinite(parsedCap) || parsedCap < 1) {
      setError('Enter Maximum Passes Available (minimum 1).');
      return;
    }
    const parsedPrice = festIsPaid ? parseFloat(festPassPrice.trim()) : 0;
    if (festIsPaid && (!Number.isFinite(parsedPrice) || parsedPrice < 1)) {
      setError('Enter a valid Common Pass Price (minimum ₹1) for a paid fest.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/fests', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          name: festName.trim(),
          description: festDesc.trim(),
          start_at: sched.start.toISOString(),
          end_at: sched.end.toISOString(),
          reg_close_at: sched.regClose ? sched.regClose.toISOString() : null,
          od_per_day: true,
          is_paid: festIsPaid,
          pass_price_paise: festIsPaid ? Math.round(parsedPrice * 100) : 0,
          pass_capacity: parsedCap,
          is_published: true,
        }),
      });
      setFestName('');
      setFestDesc('');
      setFestIsPaid(false);
      setFestPassPrice('');
      setFestPassCap('');
      setFestStartDate('');
      setFestStartTime('');
      setFestEndDate('');
      setFestEndTime('');
      setFestRegDate('');
      setFestRegTime('');
      setFestConflicts([]);
      setFeedback('College fest published with single general admission pass!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create fest.');
    } finally {
      setBusy(false);
    }
  };

  const loadFestAnalytics = async (festId: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await apiRequest<(typeof analyticsByFest)[string]>(`/fests/${festId}/analytics`, {
        token: accessToken,
      });
      setAnalyticsByFest((prev) => ({ ...prev, [festId]: data }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load fest analytics.');
    } finally {
      setBusy(false);
    }
  };

  const linkSubEvent = async (festId: string) => {
    if (!accessToken || !linkEventId.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/fests/${festId}/sub-events/${encodeURIComponent(linkEventId.trim())}`, {
        method: 'POST',
        token: accessToken,
      });
      setLinkEventId('');
      setFeedback('Linked event to fest.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not link event.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="fests" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="fests"
      kicker="Festival Pavilion"
      title="College Fests & Passes"
      subtitle="Marquee celebrations, tiered passes, and curated sub-events."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="fests" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="fests" tone="success" text={feedback} /> : null}
      {clashes.length > 0 ? (
        <DestBanner theme="fests" tone="warning" text={`Time-clash warning: ${clashes.join('; ')}`} />
      ) : null}

      {pendingFestOrder && accessToken ? (
        <DestPanel theme="fests">
          <Text style={[styles.heading, { color: t.accent }]}>Complete Payment: {pendingFestOrder.title}</Text>
          <RazorpayCheckout
            theme="fests"
            kind="fest"
            order={pendingFestOrder.order}
            title={pendingFestOrder.title}
            userName={user?.name}
            userEmail={user?.email}
            accessToken={accessToken}
            onConfirmed={async () => {
              setPendingFestOrder(null);
              setFeedback('Fest pass payment confirmed!');
              await load();
            }}
            onFailed={async () => {
              setPendingFestOrder(null);
              setFeedback('Fest pass payment cancelled and seat released.');
              await load();
            }}
            onRefreshStatus={() => load()}
          />
        </DestPanel>
      ) : null}

      {myPasses.length > 0 ? (
        <DestPanel theme="fests">
          <Text style={[styles.heading, { color: t.accent }]}>My Fest Passes ({myPasses.length})</Text>
          {myPasses.map((mp) => (
            <View key={mp.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '700', fontSize: 13, flex: 1 }}>
                  {mp.fest_name} — {mp.pass_name} ({mp.pass_type})
                </Text>
                <DestBadge
                  theme="fests"
                  label={(mp.status || 'confirmed').toUpperCase()}
                  tone={mp.status === 'confirmed' ? 'success' : mp.status === 'pending_payment' ? 'accent' : 'danger'}
                />
              </View>
              {mp.refund_id ? (
                <Text style={{ color: t.textMuted, fontSize: 11.5 }}>Refund: {mp.refund_id}</Text>
              ) : null}
              {isStudent && (mp.status === 'confirmed' || mp.status === 'pending_payment') ? (
                <DestButton
                  theme="fests"
                  title="Cancel Pass"
                  variant="danger"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusy(true);
                    setError(null);
                    try {
                      const out = await apiRequest<{ status: string }>(`/fests/passes/purchases/${mp.id}/cancel`, {
                        method: 'POST',
                        token: accessToken,
                      });
                      setFeedback(`Fest pass ${out.status}.`);
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not cancel fest pass.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              ) : null}
            </View>
          ))}
        </DestPanel>
      ) : null}

      {isFaculty ? (
        <DestPanel theme="fests">
          <Text style={[styles.heading, { color: t.accent }]}>Create College Fest (Faculty)</Text>
          <TextInput
            value={festName}
            onChangeText={setFestName}
            placeholder="Annual Fest Name"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={festDesc}
            onChangeText={setFestDesc}
            placeholder="Description"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
            Fest Schedule ({user?.college?.timezone || 'Asia/Kolkata'})
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Start Date (YYYY-MM-DD)</Text>
              <TextInput
                value={festStartDate}
                onChangeText={setFestStartDate}
                placeholder="2027-02-10"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Start Time (24h HH:MM)</Text>
              <TextInput
                value={festStartTime}
                onChangeText={setFestStartTime}
                placeholder="09:00"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>End Date (YYYY-MM-DD)</Text>
              <TextInput
                value={festEndDate}
                onChangeText={setFestEndDate}
                placeholder="2027-02-12"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>End Time (24h HH:MM)</Text>
              <TextInput
                value={festEndTime}
                onChangeText={setFestEndTime}
                placeholder="18:00"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Reg. Deadline Date (optional)</Text>
              <TextInput
                value={festRegDate}
                onChangeText={setFestRegDate}
                placeholder="2027-02-09"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>Deadline Time (HH:MM)</Text>
              <TextInput
                value={festRegTime}
                onChangeText={setFestRegTime}
                placeholder="23:59"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
            </View>
          </View>
          <DestButton
            theme="fests"
            title="Check Schedule Conflicts"
            variant="secondary"
            onPress={async () => {
              if (!accessToken) return;
              const sched = parseFestSchedule();
              if (!sched) return;
              setError(null);
              try {
                const res = await apiRequest<{ has_conflicts: boolean; conflicts: typeof festConflicts }>(
                  `/fests/check-conflicts?start_at=${encodeURIComponent(sched.start.toISOString())}&end_at=${encodeURIComponent(sched.end.toISOString())}`,
                  { token: accessToken }
                );
                setFestConflicts(res.conflicts || []);
                setFeedback(res.has_conflicts ? `Found ${res.conflicts.length} overlapping item(s).` : 'No schedule conflicts detected.');
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Conflict check failed.');
              }
            }}
          />
          {festConflicts.length > 0 ? (
            <DestBanner
              theme="fests"
              tone="warning"
              text={`Overlaps: ${festConflicts.map((c) => `${c.kind === 'fest' ? 'Fest' : 'Event'}: ${c.title}`).join(' · ')}`}
            />
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {([false, true] as const).map((paid) => (
              <Pressable
                key={String(paid)}
                onPress={() => setFestIsPaid(paid)}
                style={[
                  styles.subPick,
                  {
                    flex: 1,
                    alignItems: 'center',
                    borderColor: festIsPaid === paid ? t.accent : t.border,
                    backgroundColor: festIsPaid === paid ? t.accent : 'transparent',
                  },
                ]}
              >
                <Text style={{ color: festIsPaid === paid ? t.onAccent : t.text, fontWeight: '800', fontSize: 12.5 }}>
                  {paid ? 'PAID (Single Pass)' : 'FREE (Single Pass)'}
                </Text>
              </Pressable>
            ))}
          </View>
          {festIsPaid ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
                Common Pass Price (₹ INR)
              </Text>
              <TextInput
                value={festPassPrice}
                onChangeText={setFestPassPrice}
                placeholder="e.g., 499"
                keyboardType="decimal-pad"
                placeholderTextColor={t.textMuted}
                style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <Text style={{ color: t.textMuted, fontSize: 11 }}>
                One-time fee per student pass in rupees (₹). Choose FREE above for ₹0.
              </Text>
            </View>
          ) : null}
          <View style={{ gap: 4 }}>
            <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
              Maximum Passes Available (Seats)
            </Text>
            <TextInput
              value={festPassCap}
              onChangeText={setFestPassCap}
              placeholder="e.g., 300"
              keyboardType="number-pad"
              placeholderTextColor={t.textMuted}
              style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
            />
            <Text style={{ color: t.textMuted, fontSize: 11 }}>
              Total admission passes that can be issued for this fest.
            </Text>
          </View>
          <DestButton theme="fests" title="Publish Fest" loading={busy} onPress={() => void createFest()} />
        </DestPanel>
      ) : null}

      {fests.length === 0 ? (
        <DestPanel theme="fests">
          <Text style={{ color: t.textMuted }}>No college fests announced yet.</Text>
        </DestPanel>
      ) : (
        fests.map((f) => (
          <DestPanel key={f.id} theme="fests">
            <View style={styles.rowBetween}>
              <Text style={[styles.festTitle, { color: t.text }]}>{f.name}</Text>
              <DestBadge theme="fests" label={f.od_per_day ? 'OD / Day' : 'OD / Event'} tone="secondary" />
            </View>
            <Text style={{ color: t.accent, fontSize: 12.5, fontWeight: '700' }}>
              {formatTimestampInCollegeTz(f.start_at, user?.college?.timezone)} – {formatTimestampInCollegeTz(f.end_at, user?.college?.timezone)}
            </Text>
            {f.reg_close_at ? (
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                Registration closes: {formatTimestampInCollegeTz(f.reg_close_at, user?.college?.timezone)}
              </Text>
            ) : null}
            {f.description ? <Text style={{ color: t.textMuted, fontSize: 13.5 }}>{f.description}</Text> : null}
            {isFaculty ? (
              <DestButton
                theme="fests"
                title="View Details & Edit Schedule"
                variant="secondary"
                onPress={() => router.push(`/(manage)/fest-detail/${f.id}` as never)}
              />
            ) : null}

            {f.passes.map((p) => {
              const picks = selectedEvents[p.id] || [];
              return (
                <View key={p.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                  <View style={styles.rowBetween}>
                    <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
                      {p.name} · {formatPrice(p.price_paise)}
                      {typeof p.seats_remaining === 'number' ? ` · ${p.seats_remaining}/${p.capacity} left` : ''}
                    </Text>
                    <DestBadge theme="fests" label={p.pass_type} tone="accent" />
                  </View>
                  {p.pass_type === 'choose_n' && f.sub_events.length > 0 ? (
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
                        Pick up to {p.max_choices || 'any'} sub-events:
                      </Text>
                      {f.sub_events.map((se) => {
                        const on = picks.includes(se.id);
                        return (
                          <Pressable
                            key={se.id}
                            onPress={() => toggleSubEvent(p.id, se.id)}
                            style={[
                              styles.subPick,
                              {
                                borderColor: on ? t.accent : t.border,
                                backgroundColor: on ? 'rgba(246,196,83,0.18)' : 'rgba(255,255,255,0.04)',
                              },
                            ]}
                          >
                            <Text style={{ color: t.text, fontSize: 12.5, fontWeight: on ? '800' : '500' }}>
                              {on ? '✓ ' : ''}
                              {se.title} ({se.tier})
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {isStudent ? (
                    <DestButton theme="fests" title={`Get ${p.name}`} loading={busy} onPress={() => void buyPass(p)} />
                  ) : null}
                </View>
              );
            })}
            {isFaculty ? (
              <View style={[styles.box, { borderColor: t.accentSecondary }]}>
                <Text style={{ color: t.accentSecondary, fontWeight: '800', fontSize: 13 }}>
                  Manage Fest Analytics & Sub-Events
                </Text>
                <DestButton
                  theme="fests"
                  title="Load Registration Counts"
                  variant="secondary"
                  loading={busy}
                  onPress={() => void loadFestAnalytics(f.id)}
                />
                {analyticsByFest[f.id] ? (
                  <View style={[styles.box, { borderColor: t.accent, backgroundColor: t.surfaceAlt }]}>
                    <Text style={{ color: t.text, fontWeight: '700', fontSize: 12.5 }}>
                      Registrations: {analyticsByFest[f.id].total_registrations} · Confirmed Passes: {analyticsByFest[f.id].confirmed_passes} · Pending: {analyticsByFest[f.id].pending_payments} · Refunded: {analyticsByFest[f.id].refunded_count}
                    </Text>
                  </View>
                ) : null}
                <TextInput
                  value={linkEventId}
                  onChangeText={setLinkEventId}
                  placeholder="Event UUID to link as sub-event"
                  autoCapitalize="none"
                  placeholderTextColor={t.textMuted}
                  style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
                />
                <DestButton theme="fests" title="Link Sub-Event" variant="secondary" loading={busy} onPress={() => void linkSubEvent(f.id)} />
                <DestButton
                  theme="fests"
                  title="Export Fest OD CSV"
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    try {
                      const res = await fetch(`${API_BASE_URL}/fests/${f.id}/od/export`, {
                        headers: { Authorization: `Bearer ${accessToken}` },
                      });
                      if (!res.ok) throw new Error(`Export failed (${res.status})`);
                      const csv = await res.text();
                      if (Platform.OS === 'web' && typeof document !== 'undefined') {
                        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `fest-${f.id}-od.csv`;
                        a.click();
                        URL.revokeObjectURL(url);
                        setFeedback('Downloaded fest OD CSV.');
                      } else {
                        setFeedback(`Fest OD export ready (${Math.max(0, csv.trim().split('\n').length - 1)} rows).`);
                      }
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'OD export failed.');
                    }
                  }}
                />
              </View>
            ) : null}
          </DestPanel>
        ))
      )}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  heading: { fontSize: 16, fontWeight: '800' },
  festTitle: { fontSize: 20, fontWeight: '900', flex: 1 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  box: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 7 },
  subPick: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 },
});
