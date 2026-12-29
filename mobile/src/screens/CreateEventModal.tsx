import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, unwrapItems } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  defaultClubId?: string | null;
  onClose: () => void;
  onCreated: () => void;
}

const AUTHORISED_ROLES = ['faculty_coordinator', 'club_head', 'senior_core'];

export const CreateEventModal: React.FC<Props> = ({ visible, defaultClubId, onClose, onCreated }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const [myClubs, setMyClubs] = useState<any[]>([]);
  const [clubId, setClubId] = useState(defaultClubId || '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [venue, setVenue] = useState('Main Auditorium');
  const [category, setCategory] = useState('tech');
  const [partType, setPartType] = useState<'individual' | 'team'>('individual');
  const [teamMin, setTeamMin] = useState('2');
  const [teamMax, setTeamMax] = useState('4');
  const [capacity, setCapacity] = useState('50');
  const [feeRs, setFeeRs] = useState('0');
  const [startAt, setStartAt] = useState(() => new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16) + 'Z');
  const [endAt, setEndAt] = useState(() => new Date(Date.now() + 3 * 86400000 + 3 * 3600000).toISOString().slice(0, 16) + 'Z');
  const [odEligible, setOdEligible] = useState(true);
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [refundAllowed, setRefundAllowed] = useState(true);
  const [overrideReason, setOverrideReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setError(null);
    apiRequest<any>('/clubs?limit=100')
      .then((res) => {
        const list = unwrapItems(res);
        const allowed =
          user?.role === 'college_admin'
            ? list
            : list.filter((c) => Array.isArray(c.my_roles) && c.my_roles.some((r: string) => AUTHORISED_ROLES.includes(r)));
        setMyClubs(allowed);
        if (defaultClubId && allowed.some((c) => c.id === defaultClubId)) setClubId(defaultClubId);
        else if (allowed.length > 0) setClubId(allowed[0].id);
        else setClubId('');
      })
      .catch(() => setMyClubs([]));
  }, [visible, defaultClubId, user?.role]);

  const submit = async (publishNow: boolean) => {
    setError(null);
    if (!clubId) {
      setError('Only authorised club leaders or the College Administrator can create events.');
      return;
    }
    if (title.trim().length < 2) {
      setError('Enter an event title.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/events', {
        method: 'POST',
        body: {
          club_id: clubId,
          title: title.trim(),
          description: description.trim(),
          category,
          venue: venue.trim() || 'Campus Venue',
          delivery_mode: 'offline',
          start_at: new Date(startAt).toISOString(),
          end_at: new Date(endAt).toISOString(),
          capacity: parseInt(capacity, 10) || 50,
          price_paise: Math.round((parseFloat(feeRs) || 0) * 100),
          currency: 'INR',
          is_team_event: partType === 'team',
          team_min_size: parseInt(teamMin, 10) || 2,
          team_max_size: parseInt(teamMax, 10) || 4,
          waitlist_enabled: waitlistEnabled,
          od_eligible: odEligible,
          refund_allowed: refundAllowed,
          refund_cutoff_hours: 24,
          is_published: publishNow,
          tags: [category],
          conflict_override_reason: overrideReason.trim() || null,
        },
      });
      setTitle('');
      setDescription('');
      setOverrideReason('');
      onCreated();
      onClose();
    } catch (e: any) {
      setError(e.message || 'Could not create event');
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Create Event</Text>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          {error && <Text style={{ color: '#DC2626', fontWeight: '800' }}>{error}</Text>}

          <Text style={styles.label}>HOST CLUB</Text>
          {myClubs.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
              You do not currently hold an event-creation role in any club.
            </Text>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {myClubs.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  onPress={() => setClubId(c.id)}
                  style={[styles.chip, { backgroundColor: clubId === c.id ? theme.primary : theme.card, borderColor: theme.border }]}
                >
                  <Text style={{ color: clubId === c.id ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>{c.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          <TextInput value={title} onChangeText={setTitle} placeholder="Event Title" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
          <TextInput value={description} onChangeText={setDescription} placeholder="Description" multiline placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card, minHeight: 74 }]} />
          <TextInput value={venue} onChangeText={setVenue} placeholder="Venue" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />

          <Text style={styles.label}>SCHEDULE (UTC ISO-8601)</Text>
          <TextInput value={startAt} onChangeText={setStartAt} autoCapitalize="none" placeholder="Start ISO (YYYY-MM-DDTHH:MM:00Z)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
          <TextInput value={endAt} onChangeText={setEndAt} autoCapitalize="none" placeholder="End ISO (YYYY-MM-DDTHH:MM:00Z)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />

          <Text style={styles.label}>CATEGORY & PARTICIPATION</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {['tech', 'cultural', 'sports', 'workshop', 'general'].map((c) => (
              <TouchableOpacity
                key={c}
                onPress={() => setCategory(c)}
                style={[styles.chip, { backgroundColor: category === c ? theme.primary : theme.card, borderColor: theme.border }]}
              >
                <Text style={{ color: category === c ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                  {c.charAt(0).toUpperCase() + c.slice(1)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            {(['individual', 'team'] as const).map((p) => (
              <TouchableOpacity
                key={p}
                onPress={() => setPartType(p)}
                style={[styles.chip, { flex: 1, alignItems: 'center', backgroundColor: partType === p ? theme.accent : theme.card, borderColor: theme.border }]}
              >
                <Text style={{ color: partType === p ? '#FFF' : theme.text, fontWeight: '800' }}>{p.toUpperCase()}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {partType === 'team' && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput value={teamMin} onChangeText={setTeamMin} placeholder="Min Team" keyboardType="number-pad" style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <TextInput value={teamMax} onChangeText={setTeamMax} placeholder="Max Team" keyboardType="number-pad" style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
            </View>
          )}

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TextInput value={capacity} onChangeText={setCapacity} placeholder="Capacity" keyboardType="number-pad" style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
            <TextInput value={feeRs} onChangeText={setFeeRs} placeholder="Fee (INR, 0 = Free)" keyboardType="decimal-pad" style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
          </View>

          <TextInput value={overrideReason} onChangeText={setOverrideReason} placeholder="Conflict override reason (only if authorised & overlapping)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />

          <View style={[styles.switchCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>OD Eligible (Signed QR)</Text>
              <Switch value={odEligible} onValueChange={setOdEligible} />
            </View>
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>Waitlist Enabled</Text>
              <Switch value={waitlistEnabled} onValueChange={setWaitlistEnabled} />
            </View>
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>Refunds Allowed</Text>
              <Switch value={refundAllowed} onValueChange={setRefundAllowed} />
            </View>
          </View>

          <View style={{ flexDirection: 'row', gap: 10 }}>
            <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]} onPress={() => submit(false)} disabled={busy}>
              <Text style={{ color: theme.text, fontWeight: '800' }}>Save Draft</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]} onPress={() => submit(true)} disabled={busy}>
              {busy ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '900' }}>Publish to Wheel</Text>}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  body: { padding: 16, gap: 12, maxWidth: 620, width: '100%', alignSelf: 'center', paddingBottom: 50 },
  label: { fontSize: 10.5, fontWeight: '900', color: '#94A3B8', letterSpacing: 1 },
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  switchCard: { borderRadius: 16, padding: 14, borderWidth: 1, gap: 10 },
  sRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  btn: { paddingVertical: 14, borderRadius: 14, alignItems: 'center' },
});
