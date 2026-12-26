import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice } from '@/types/events';

interface FestPass {
  id: string;
  name: string;
  pass_type: 'common' | 'tier' | 'choose_n';
  tier: string | null;
  max_choices: number | null;
  price_paise: number;
  capacity: number;
}

interface FestItem {
  id: string;
  name: string;
  description: string;
  start_at: string;
  end_at: string;
  od_per_day: boolean;
  passes: FestPass[];
  sub_events: { id: string; title: string; tier: string; start_at: string; end_at: string }[];
}

interface MyPass {
  id: string;
  pass_name: string;
  pass_type: string;
  fest_name: string;
}

export default function FestsScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [fests, setFests] = useState<FestItem[]>([]);
  const [myPasses, setMyPasses] = useState<MyPass[]>([]);
  const [selectedEvents, setSelectedEvents] = useState<Record<string, string[]>>({});
  const [clashes, setClashes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Faculty create fest & pass state
  const [festName, setFestName] = useState('');
  const [festDesc, setFestDesc] = useState('');
  const [passName, setPassName] = useState('');
  const [passPrice, setPassPrice] = useState('0');
  const [passType, setPassType] = useState<'common' | 'tier' | 'choose_n'>('common');
  const [linkEventId, setLinkEventId] = useState('');

  const isStudent = user?.role === 'student';
  const isFaculty = user?.role === 'faculty_mgmt';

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
      const res = await apiRequest<{ id: string; time_clashes: string[] }>(`/fests/passes/${pass.id}/purchase`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ selected_event_ids: selectedEvents[pass.id] || [] }),
      });
      setClashes(res.time_clashes || []);
      setFeedback(`Pass "${pass.name}" confirmed!`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not purchase fest pass.');
    } finally {
      setBusy(false);
    }
  };

  const createFest = async () => {
    if (!accessToken || !festName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const start = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const end = new Date(start.getTime() + 3 * 24 * 60 * 60 * 1000);
      await apiRequest('/fests', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          name: festName.trim(),
          description: festDesc.trim(),
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          od_per_day: true,
        }),
      });
      setFestName('');
      setFestDesc('');
      setFeedback('College fest created!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create fest.');
    } finally {
      setBusy(false);
    }
  };

  const createPass = async (festId: string) => {
    if (!accessToken || !passName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/fests/${festId}/passes`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          name: passName.trim(),
          pass_type: passType,
          max_choices: passType === 'choose_n' ? 3 : null,
          price_paise: Math.max(0, Math.round((parseFloat(passPrice) || 0) * 100)),
          capacity: 200,
        }),
      });
      setPassName('');
      setPassPrice('0');
      setFeedback('Fest pass added.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create fest pass.');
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
      <Screen scroll={false}>
        <View style={styles.center}><ActivityIndicator size="large" color={palette.primary} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}
      {clashes.length > 0 ? (
        <Banner tone="warning" text={`Time-clash warning: ${clashes.join('; ')}`} />
      ) : null}

      {myPasses.length > 0 ? (
        <Card>
          <Text style={[styles.heading, { color: palette.text }]}>My Fest Passes ({myPasses.length})</Text>
          {myPasses.map((mp) => (
            <Text key={mp.id} style={{ color: palette.success, fontWeight: '700', fontSize: 13 }}>
              ✓ {mp.fest_name} — {mp.pass_name} ({mp.pass_type})
            </Text>
          ))}
        </Card>
      ) : null}

      {isFaculty ? (
        <Card>
          <Text style={[styles.heading, { color: palette.text }]}>Create College Fest (Faculty)</Text>
          <TextInput value={festName} onChangeText={setFestName} placeholder="Annual Fest Name" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <TextInput value={festDesc} onChangeText={setFestDesc} placeholder="Description" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <PrimaryButton title="Publish Fest" loading={busy} onPress={() => void createFest()} />
        </Card>
      ) : null}

      {fests.length === 0 ? (
        <Card>
          <Text style={{ color: palette.textMuted }}>No college fests announced yet.</Text>
        </Card>
      ) : (
        fests.map((f) => (
          <Card key={f.id}>
            <Text style={[styles.festTitle, { color: palette.text }]}>{f.name}</Text>
            <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
              {formatTimestampInCollegeTz(f.start_at, user?.college?.timezone)} · {f.od_per_day ? 'OD per day' : 'OD per sub-event'}
            </Text>
            {f.description ? <Text style={{ color: palette.textMuted, fontSize: 13.5 }}>{f.description}</Text> : null}

            {f.passes.map((p) => {
              const picks = selectedEvents[p.id] || [];
              return (
                <View key={p.id} style={[styles.box, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
                  <Text style={{ color: palette.text, fontWeight: '800' }}>
                    {p.name} · {formatPrice(p.price_paise)} ({p.pass_type})
                  </Text>
                  {p.pass_type === 'choose_n' && f.sub_events.length > 0 ? (
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: palette.textMuted, fontSize: 11.5 }}>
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
                              { borderColor: on ? palette.primary : palette.border, backgroundColor: on ? `${palette.primary}18` : palette.surface },
                            ]}
                          >
                            <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: on ? '800' : '500' }}>
                              {on ? '✓ ' : ''}{se.title} ({se.tier})
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {isStudent ? (
                    <PrimaryButton title={`Get ${p.name}`} loading={busy} onPress={() => void buyPass(p)} />
                  ) : null}
                </View>
              );
            })}
            {isFaculty ? (
              <View style={[styles.box, { borderColor: palette.primary }]}>
                <Text style={{ color: palette.text, fontWeight: '700', fontSize: 13 }}>Manage Fest Passes & Sub-Events</Text>
                <TextInput value={passName} onChangeText={setPassName} placeholder="Pass name (e.g., Gold Pass)" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
                <TextInput value={passPrice} onChangeText={setPassPrice} placeholder="Price (INR)" keyboardType="decimal-pad" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  {(['common', 'tier', 'choose_n'] as const).map((pt) => (
                    <Pressable key={pt} onPress={() => setPassType(pt)} style={[styles.subPick, { borderColor: passType === pt ? palette.primary : palette.border }]}>
                      <Text style={{ color: palette.text, fontSize: 11.5, fontWeight: passType === pt ? '800' : '500' }}>{pt}</Text>
                    </Pressable>
                  ))}
                </View>
                <PrimaryButton title="Add Fest Pass" variant="secondary" loading={busy} onPress={() => void createPass(f.id)} />
                <TextInput value={linkEventId} onChangeText={setLinkEventId} placeholder="Event UUID to link as sub-event" autoCapitalize="none" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
                <PrimaryButton title="Link Sub-Event" variant="secondary" loading={busy} onPress={() => void linkSubEvent(f.id)} />
              </View>
            ) : null}
          </Card>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  heading: { fontSize: 15.5, fontWeight: '800' },
  festTitle: { fontSize: 19, fontWeight: '900' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  box: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
  subPick: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 },
});
