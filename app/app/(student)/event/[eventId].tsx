import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
import { RazorpayCheckout, type CheckoutOrder } from '@/components/payments/RazorpayCheckout';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { BookingConfirmedOverlay } from '@/components/events/BookingConfirmedOverlay';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { formatPrice, type EventItem, type EventRegistration, type TeamItem } from '@/types/events';

export default function EventDetailScreen() {
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('events');

  const [ev, setEv] = useState<EventItem | null>(null);
  const [posterUri, setPosterUri] = useState<string | null>(null);
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [pendingOrder, setPendingOrder] = useState<CheckoutOrder | null>(null);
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
      if (detail.has_poster) {
        fetchAuthorizedImageDataUrl(`/events/${eventId}/poster`, accessToken)
          .then(setPosterUri)
          .catch(() => setPosterUri(null));
      } else {
        setPosterUri(null);
      }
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
        setPendingOrder({
          provider: reg.payment_order.provider,
          provider_order_id: reg.payment_order.provider_order_id,
          amount_paise: reg.amount_paise,
          currency: reg.payment_order.currency,
          razorpay_key_id: reg.payment_order.razorpay_key_id,
        });
        setFeedback('Seat held for 10 minutes. Complete Razorpay checkout below to confirm your ticket.');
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

  const leaveTeam = async (teamId: string) => {
    if (!accessToken || !ev || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/events/${ev.id}/teams/${teamId}/leave`, { method: 'DELETE', token: accessToken });
      setFeedback('You left the team.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not leave team.');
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
      else if (reg.payment_order) {
        setPendingOrder({
          provider: reg.payment_order.provider,
          provider_order_id: reg.payment_order.provider_order_id,
          amount_paise: reg.amount_paise,
          currency: reg.payment_order.currency,
          razorpay_key_id: reg.payment_order.razorpay_key_id,
        });
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept waitlist offer.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="events" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }
  if (!ev) {
    return (
      <DestinationScreen theme="events" kicker="Riverside Amusement Park" title="Event Details">
        <DestPanel theme="events">
          <DestBanner theme="events" tone="error" text={error || 'Event not found.'} />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen theme="events" refreshing={loading} onRefresh={() => void load()}>
      <DestPanel theme="events">
        {posterUri ? (
          <Image source={{ uri: posterUri }} style={styles.poster} resizeMode="cover" />
        ) : null}
        <View style={styles.badgeRow}>
          <DestBadge theme="events" label={ev.category} tone="secondary" />
          <DestBadge theme="events" label={formatPrice(ev.price_paise, ev.currency)} tone="accent" />
          {ev.delivery_mode ? (
            <DestBadge
              theme="events"
              label={ev.delivery_mode.charAt(0).toUpperCase() + ev.delivery_mode.slice(1)}
              tone="secondary"
            />
          ) : null}
          {ev.od_eligible ? <DestBadge theme="events" label="OD Eligible" tone="success" /> : null}
          {(ev.tags || []).map((tag) => (
            <DestBadge key={tag} theme="events" label={`#${tag}`} tone="secondary" />
          ))}
        </View>
        <Text style={[styles.title, { color: t.text }]}>{ev.title}</Text>
        <Text style={{ color: t.accent, fontSize: 13, fontWeight: '700' }}>
          {ev.club_name || 'Club'} · {ev.venue}
        </Text>
        <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
          {formatTimestampInCollegeTz(ev.start_at, user?.college?.timezone)} →{' '}
          {formatTimestampInCollegeTz(ev.end_at, user?.college?.timezone)}
        </Text>
        {ev.reg_open_at || ev.reg_close_at ? (
          <Text style={{ color: t.textMuted, fontSize: 11.5 }}>
            Registration window:{' '}
            {ev.reg_open_at ? formatTimestampInCollegeTz(ev.reg_open_at, user?.college?.timezone) : 'Now'} →{' '}
            {ev.reg_close_at ? formatTimestampInCollegeTz(ev.reg_close_at, user?.college?.timezone) : 'Event start'}
          </Text>
        ) : null}
        <Text style={{ color: t.text, fontWeight: '800', fontSize: 14 }}>
          {ev.seats_remaining}/{ev.capacity} seats left
        </Text>
        {ev.description ? (
          <Text style={{ color: t.textMuted, fontSize: 13.5, lineHeight: 20 }}>{ev.description}</Text>
        ) : null}
        {ev.eligibility_text ? (
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: t.surfaceAlt, borderWidth: 1, borderColor: t.border }}>
            <Text style={{ color: t.accent, fontSize: 11.5, fontWeight: '800' }}>ELIGIBILITY</Text>
            <Text style={{ color: t.text, fontSize: 13 }}>{ev.eligibility_text}</Text>
          </View>
        ) : null}
        {ev.external_reg_url ? (
          <DestButton
            theme="events"
            title="Open External Registration Link"
            variant="secondary"
            onPress={() => void Linking.openURL(ev.external_reg_url!)}
          />
        ) : null}
        <DestButton
          theme="events"
          title={ev.is_bookmarked ? '★ Bookmarked' : '☆ Bookmark Event'}
          variant="secondary"
          loading={busy}
          onPress={() => void toggleBookmark()}
        />
      </DestPanel>

      {error ? <DestBanner theme="events" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="events" tone="success" text={feedback} /> : null}

      {user?.role === 'student' ? (
        <DestPanel theme="events">
          <Text style={[styles.sectionTitle, { color: t.accent }]}>Event Pass & Registration</Text>
          {ev.my_registration_status === 'confirmed' ? (
            <View style={{ gap: 8 }}>
              <DestBanner theme="events" tone="success" text="You are confirmed! View your signed QR ticket in Wallet." />
              <DestButton theme="events" title="Open Wallet" onPress={() => router.push('/(student)/wallet')} />
              <DestButton theme="events" title="Cancel Registration" variant="danger" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : ev.my_registration_status === 'waitlist_offered' ? (
            <View style={{ gap: 8 }}>
              <DestBanner theme="events" tone="info" text="A seat opened up for you! Accept before your offer expires." />
              <DestButton theme="events" title="Accept Waitlist Seat" loading={busy} onPress={() => void acceptWaitlist()} />
              <DestButton theme="events" title="Decline / Cancel" variant="secondary" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : pendingOrder && accessToken ? (
            <RazorpayCheckout
              theme="events"
              kind="event"
              order={pendingOrder}
              title={ev.title}
              userName={user?.name}
              userEmail={user?.email}
              accessToken={accessToken}
              onConfirmed={async () => {
                setPendingOrder(null);
                setShowBookingAnim(true);
                await load();
              }}
              onFailed={async () => {
                setPendingOrder(null);
                setFeedback('Payment cancelled — seat released and waitlist notified.');
                await load();
              }}
              onRefreshStatus={() => load()}
            />
          ) : ev.my_registration_status ? (
            <View style={{ gap: 8 }}>
              <DestBanner theme="events" tone="info" text={`Current status: ${ev.my_registration_status}`} />
              <DestButton theme="events" title="Cancel Registration" variant="danger" loading={busy} onPress={() => void cancelReg()} />
            </View>
          ) : (
            <DestButton
              theme="events"
              title={
                ev.seats_remaining === 0
                  ? ev.waitlist_enabled
                    ? 'Join Waitlist'
                    : 'Event Full'
                  : `Register (${formatPrice(ev.price_paise, ev.currency)})`
              }
              loading={busy}
              onPress={() => void register()}
            />
          )}
        </DestPanel>
      ) : user?.role === 'faculty' || user?.role === 'college_admin' ? (
        <DestPanel theme="events">
          <DestBanner
            theme="events"
            tone="info"
            text="Faculty accounts can view event details and analytics, but cannot register or participate as students."
          />
          <DestButton theme="events" title="Open Manage Events & Analytics" variant="secondary" onPress={() => router.push('/(manage)/manage-events')} />
        </DestPanel>
      ) : null}

      {ev.is_team_event && user?.role === 'student' ? (
        <DestPanel theme="events">
          <Text style={[styles.sectionTitle, { color: t.accent }]}>
            Teams ({ev.team_min_size}–{ev.team_max_size} members)
          </Text>
          <TextInput
            value={teamName}
            onChangeText={setTeamName}
            placeholder="New team name"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <DestButton
            theme="events"
            title="Create Team"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken || !teamName.trim()) return;
              try {
                const tm = await apiRequest<TeamItem>(`/events/${ev.id}/teams`, {
                  method: 'POST',
                  token: accessToken,
                  body: JSON.stringify({ name: teamName.trim() }),
                });
                setTeamName('');
                setFeedback(`Team "${tm.name}" created! Invite code: ${tm.invite_code}`);
                await load();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Team creation failed.');
              }
            }}
          />
          <TextInput
            value={inviteCode}
            onChangeText={setInviteCode}
            placeholder="Team invite code"
            placeholderTextColor={t.textMuted}
            autoCapitalize="characters"
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <DestButton
            theme="events"
            title="Join Team"
            variant="secondary"
            loading={busy}
            onPress={async () => {
              if (!accessToken || !inviteCode.trim()) return;
              try {
                const tm = await apiRequest<TeamItem>(`/events/${ev.id}/teams/join`, {
                  method: 'POST',
                  token: accessToken,
                  body: JSON.stringify({ invite_code: inviteCode.trim() }),
                });
                setInviteCode('');
                setFeedback(`Joined team "${tm.name}"!`);
                await load();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not join team.');
              }
            }}
          />
          {teams.map((tm) => {
            const isMember = Boolean(user?.id && tm.member_ids.includes(user.id));
            return (
              <View key={tm.id} style={styles.teamRow}>
                <Text style={{ color: t.textMuted, fontSize: 12.5, flex: 1 }}>
                  • {tm.name} ({tm.member_ids.length}/{ev.team_max_size})
                  {tm.invite_code !== 'HIDDEN' ? ` · Code: ${tm.invite_code}` : ''}
                </Text>
                {isMember ? (
                  <DestButton theme="events" title="Leave" variant="danger" loading={busy} onPress={() => void leaveTeam(tm.id)} />
                ) : null}
              </View>
            );
          })}
        </DestPanel>
      ) : null}

      <BookingConfirmedOverlay
        visible={showBookingAnim}
        eventTitle={ev.title}
        onDone={() => {
          setShowBookingAnim(false);
          router.push('/(student)/wallet');
        }}
      />
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  title: { fontSize: 23, fontWeight: '900' },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5 },
  poster: { width: '100%', height: 190, borderRadius: 12 },
  teamRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
});
