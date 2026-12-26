import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { BookingConfirmedOverlay } from '@/components/events/BookingConfirmedOverlay';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice, type EventItem, type EventRegistration, type TeamItem } from '@/types/events';

export default function EventDetailScreen() {
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [ev, setEv] = useState<EventItem | null>(null);
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [pendingOrder, setPendingOrder] = useState<{ orderId: string; regId: string; amount: number } | null>(null);
  const [teamName, setTeamName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [showBookingAnim, setShowBookingAnim] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || !eventId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<EventItem>(`/events/${eventId}`, { token: accessToken });
      setEv(detail);
      if (detail.is_team_event) {
        setTeams(await apiRequest<TeamItem[]>(`/events/${eventId}/teams`, { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load event.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleBookmark = async () => {
    if (!accessToken || !ev || busy) return;
    setBusy(true);
    try {
      await apiRequest(`/events/${ev.id}/bookmark`, { method: ev.is_bookmarked ? 'DELETE' : 'POST', token: accessToken });
      setEv((p) => (p ? { ...p, is_bookmarked: !p.is_bookmarked } : p));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bookmark failed.');
    } finally {
      setBusy(false);
    }
  };

  const register = async () => {
    if (!accessToken || !ev || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const reg = await apiRequest<EventRegistration>(`/events/${ev.id}/register`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ answers_json: {} }),
      });
      if (reg.status === 'confirmed') {
        setShowBookingAnim(true);
      } else if (reg.status === 'pending_payment' && reg.payment_order) {
        setPendingOrder({ orderId: reg.payment_order.provider_order_id, regId: reg.id, amount: reg.amount_paise });
        setFeedback('Seat held for 10 minutes. Complete Razorpay test payment below to confirm your ticket.');
      } else {
        setFeedback(`Registration status: ${reg.status}`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const failTestPayment = async () => {
    if (!accessToken || !pendingOrder || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/payments/fail', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ provider_order_id: pendingOrder.orderId, reason: 'user_cancelled_test' }),
      });
      setPendingOrder(null);
      setFeedback('Payment failed/cancelled — seat released and waitlist notified.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not release payment.');
    } finally {
      setBusy(false);
    }
  };

  const cancelReg = async () => {
    if (!accessToken || !ev?.my_registration_id || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<EventRegistration>(`/events/${ev.id}/registrations/${ev.my_registration_id}/cancel`, {
        method: 'POST',
        token: accessToken,
      });
      setFeedback(`Registration marked ${r.status}.`);
      setPendingOrder(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancellation failed.');
    } finally {
      setBusy(false);
    }
  };

  const acceptWaitlist = async () => {
    if (!accessToken || !ev || busy) return;
    setBusy(true);
    setError(null);
    try {
      const reg = await apiRequest<EventRegistration>(`/events/${ev.id}/waitlist/accept`, { method: 'POST', token: accessToken });
      if (reg.status === 'confirmed') setShowBookingAnim(true);
      else if (reg.payment_order) setPendingOrder({ orderId: reg.payment_order.provider_order_id, regId: reg.id, amount: reg.amount_paise });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept waitlist offer.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Screen scroll={false}>
        <View style={styles.center}><ActivityIndicator size="large" color={palette.primary} /></View>
      </Screen>
    );
  }
  if (!ev) {
    return (
      <Screen>
        <Card><Banner tone="error" text={error || 'Event not found.'} /></Card>
      </Screen>
    );
  }

  return (
    <Screen>
      <Card>
        <Text style={[styles.title, { color: palette.text }]}>{ev.title}</Text>
        <Text style={{ color: palette.textMuted, fontSize: 13 }}>
          {ev.club_name || 'Club'} · {ev.category} · {ev.venue}
        </Text>
        <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
          {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)} → {formatTimestampInCollegeTz(ev.end_at, user?.college?.timezone)}
        </Text>
        <Text style={{ color: palette.text, fontWeight: '800', fontSize: 14 }}>
          {formatPrice(ev.price_paise, ev.currency)} · {ev.seats_remaining}/{ev.capacity} seats left
          {ev.od_eligible ? ' · OD Eligible' : ''}
        </Text>
        <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>{ev.description}</Text>
        <PrimaryButton title={ev.is_bookmarked ? '★ Bookmarked' : '☆ Bookmark Event'} variant="secondary" loading={busy} onPress={() => void toggleBookmark()} />
      </Card>

      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      {user?.role === 'student' ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>Registration</Text>
          {ev.my_registration_status === 'confirmed' ? (
            <View style={{ gap: 8 }}>
              <Banner tone="success" text="You are confirmed! View your signed QR ticket in Wallet." />
              <PrimaryButton title="Open Wallet" onPress={() => router.push('/(student)/wallet')} />
              <PrimaryButton title="Cancel Registration" variant="danger" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : ev.my_registration_status === 'waitlist_offered' ? (
            <View style={{ gap: 8 }}>
              <Banner tone="info" text="A seat opened up for you! Accept before your offer expires." />
              <PrimaryButton title="Accept Waitlist Seat" loading={busy} onPress={() => void acceptWaitlist()} />
              <PrimaryButton title="Decline / Cancel" variant="secondary" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : pendingOrder ? (
            <View style={{ gap: 8 }}>
              <Banner tone="warning" text={`Order ${pendingOrder.orderId} (${formatPrice(pendingOrder.amount)}) awaiting Razorpay server signature confirmation via POST /payments/confirm or webhook.`} />
              <PrimaryButton title="Simulate Failed / Abandoned Payment" variant="danger" loading={busy} onPress={() => void failTestPayment()} />
            </View>
          ) : ev.my_registration_status ? (
            <View style={{ gap: 8 }}>
              <Banner tone="info" text={`Current status: ${ev.my_registration_status}`} />
              <PrimaryButton title="Cancel Registration" variant="danger" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : (
            <PrimaryButton
              title={ev.seats_remaining === 0 ? (ev.waitlist_enabled ? 'Join Waitlist' : 'Event Full') : `Register (${formatPrice(ev.price_paise, ev.currency)})`}
              loading={busy}
              onPress={() => void register()}
            />
          )}
        </Card>
      ) : null}

      {ev.is_team_event && user?.role === 'student' ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>Teams ({ev.team_min_size}–{ev.team_max_size} members)</Text>
          <TextInput value={teamName} onChangeText={setTeamName} placeholder="New team name" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <PrimaryButton
            title="Create Team"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken || !teamName.trim()) return;
              try {
                const t = await apiRequest<TeamItem>(`/events/${ev.id}/teams`, { method: 'POST', token: accessToken, body: JSON.stringify({ name: teamName.trim() }) });
                setTeamName('');
                setFeedback(`Team "${t.name}" created! Invite code: ${t.invite_code}`);
                await load();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Team creation failed.');
              }
            }}
          />
          <TextInput value={inviteCode} onChangeText={setInviteCode} placeholder="Team invite code" placeholderTextColor={palette.textMuted} autoCapitalize="characters" style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <PrimaryButton
            title="Join Team"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken || !inviteCode.trim()) return;
              try {
                const t = await apiRequest<TeamItem>(`/events/${ev.id}/teams/join`, { method: 'POST', token: accessToken, body: JSON.stringify({ invite_code: inviteCode.trim() }) });
                setInviteCode('');
                setFeedback(`Joined team "${t.name}"!`);
                await load();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not join team.');
              }
            }}
          />
          {teams.map((t) => (
            <Text key={t.id} style={{ color: palette.textMuted, fontSize: 12.5 }}>
              • {t.name} ({t.member_ids.length}/{ev.team_max_size}){t.invite_code !== 'HIDDEN' ? ` · Code: ${t.invite_code}` : ''}
            </Text>
          ))}
        </Card>
      ) : null}

      <BookingConfirmedOverlay
        visible={showBookingAnim}
        eventTitle={ev.title}
        onDone={() => {
          setShowBookingAnim(false);
          router.push('/(student)/wallet');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 22, fontWeight: '800' },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5 },
});
