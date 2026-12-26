import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';

interface TeammatePost {
  id: string;
  user_id: string;
  author_name: string;
  title: string;
  looking_for: string;
  skills: string[];
  max_team_size?: number | null;
  event_id: string | null;
}

interface MiniEvent {
  id: string;
  title: string;
}

interface RequestsResp {
  incoming: {
    id: string;
    post_title: string;
    requester_name: string;
    note: string;
    status: string;
  }[];
  outgoing: {
    id: string;
    post_title: string;
    owner_name: string;
    note: string;
    status: string;
  }[];
}

/** Campus Garden — sage green, terracotta & warm white collaborative teammate finder. */
export default function TeammatesScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('teammates');

  const [posts, setPosts] = useState<TeammatePost[]>([]);
  const [events, setEvents] = useState<MiniEvent[]>([]);
  const [reqs, setReqs] = useState<RequestsResp>({ incoming: [], outgoing: [] });
  const [title, setTitle] = useState('');
  const [lookingFor, setLookingFor] = useState('');
  const [skills, setSkills] = useState('');
  const [maxTeamSize, setMaxTeamSize] = useState('4');
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isStudent = user?.role === 'student';

  const load = useCallback(async () => {
    if (!accessToken) return;
    try {
      const [pRows, evRows] = await Promise.all([
        apiRequest<TeammatePost[]>('/teammates', { token: accessToken }),
        apiRequest<MiniEvent[]>('/events', { token: accessToken }).catch(() => [] as MiniEvent[]),
      ]);
      setPosts(pRows);
      setEvents(evRows);
      if (isStudent) {
        setReqs(await apiRequest<RequestsResp>('/teammates/requests', { token: accessToken }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load teammate board.');
    }
  }, [accessToken, isStudent]);

  useEffect(() => {
    void load();
  }, [load]);

  const createPost = async () => {
    if (!accessToken || !title.trim() || !lookingFor.trim() || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/teammates', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          event_id: selectedEventId || null,
          title: title.trim(),
          looking_for: lookingFor.trim(),
          skills: skills.split(',').map((s) => s.trim()).filter(Boolean),
          max_team_size: Math.min(20, Math.max(2, parseInt(maxTeamSize, 10) || 4)),
        }),
      });
      setTitle('');
      setLookingFor('');
      setSkills('');
      setSelectedEventId('');
      setMaxTeamSize('4');
      setFeedback('Published teammate request!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish post.');
    } finally {
      setBusy(false);
    }
  };

  const sendReq = async (postId: string) => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/teammates/${postId}/requests`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ note: note.trim() }),
      });
      setNote('');
      setFeedback('Sent teammate request!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send request.');
    } finally {
      setBusy(false);
    }
  };

  const decide = async (requestId: string, decision: 'accepted' | 'declined') => {
    if (!accessToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/teammates/requests/${requestId}/decision`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ decision }),
      });
      setFeedback(`Request ${decision}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DestinationScreen
      theme="teammates"
      kicker="Campus Garden"
      title="Teammate Finder"
      subtitle="Meet collaborators, form hackathon squads, and grow ideas together."
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="teammates" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="teammates" tone="success" text={feedback} /> : null}

      {isStudent ? (
        <DestPanel theme="teammates">
          <Text style={[styles.heading, { color: t.accentSecondary }]}>Post Looking for Team</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Hackathon / Event team title"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={lookingFor}
            onChangeText={setLookingFor}
            placeholder="Looking for (e.g., 1 Designer + 1 ML Engineer)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={skills}
            onChangeText={setSkills}
            placeholder="Skills (comma-separated)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <TextInput
            value={maxTeamSize}
            onChangeText={setMaxTeamSize}
            keyboardType="number-pad"
            placeholder="Max team size (e.g., 4)"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          {events.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>
                Link Event (optional)
              </Text>
              <View style={styles.btnRow}>
                {events.slice(0, 6).map((ev) => {
                  const active = selectedEventId === ev.id;
                  return (
                    <DestButton
                      key={ev.id}
                      theme="teammates"
                      title={active ? `✓ ${ev.title.slice(0, 18)}` : ev.title.slice(0, 18)}
                      variant={active ? 'primary' : 'secondary'}
                      onPress={() => setSelectedEventId(active ? '' : ev.id)}
                    />
                  );
                })}
              </View>
            </View>
          ) : null}
          <DestButton theme="teammates" title="Post Teammate Call" loading={busy} onPress={() => void createPost()} />
        </DestPanel>
      ) : null}

      {isStudent && reqs.incoming.length > 0 ? (
        <DestPanel theme="teammates">
          <Text style={[styles.heading, { color: t.accentSecondary }]}>
            Incoming Requests ({reqs.incoming.length})
          </Text>
          {reqs.incoming.map((r) => (
            <View key={r.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>
                  {r.requester_name} → {r.post_title}
                </Text>
                <DestBadge theme="teammates" label={r.status} tone={r.status === 'accepted' ? 'success' : 'accent'} />
              </View>
              {r.note ? <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{r.note}</Text> : null}
              {r.status === 'pending' ? (
                <View style={styles.btnRow}>
                  <DestButton theme="teammates" title="Accept" loading={busy} onPress={() => void decide(r.id, 'accepted')} />
                  <DestButton theme="teammates" title="Decline" variant="danger" loading={busy} onPress={() => void decide(r.id, 'declined')} />
                </View>
              ) : null}
            </View>
          ))}
        </DestPanel>
      ) : null}

      {isStudent && reqs.outgoing.length > 0 ? (
        <DestPanel theme="teammates">
          <Text style={[styles.heading, { color: t.accentSecondary }]}>
            Outgoing Requests ({reqs.outgoing.length})
          </Text>
          {reqs.outgoing.map((r) => (
            <View key={r.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '700', flex: 1 }}>
                  {r.post_title} ({r.owner_name})
                </Text>
                <DestBadge theme="teammates" label={r.status} tone={r.status === 'accepted' ? 'success' : r.status === 'declined' ? 'danger' : 'accent'} />
              </View>
              {r.note ? <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{r.note}</Text> : null}
            </View>
          ))}
        </DestPanel>
      ) : null}

      <DestPanel theme="teammates">
        <Text style={[styles.heading, { color: t.accentSecondary }]}>
          Open Teammate Posts ({posts.length})
        </Text>
        {isStudent ? (
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Optional intro note before tapping Request"
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
        ) : null}
        {posts.length === 0 ? (
          <Text style={{ color: t.textMuted }}>No open posts yet.</Text>
        ) : (
          posts.map((p) => (
            <View key={p.id} style={[styles.box, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '800', fontSize: 15.5 }}>{p.title}</Text>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                By {p.author_name} · {p.looking_for}
                {p.max_team_size ? ` · Team size ≤ ${p.max_team_size}` : ''}
              </Text>
              {p.skills.length > 0 ? (
                <View style={styles.btnRow}>
                  {p.skills.map((s) => (
                    <DestBadge key={s} theme="teammates" label={s} tone="secondary" />
                  ))}
                </View>
              ) : null}
              {isStudent && p.user_id !== user?.id ? (
                <DestButton
                  theme="teammates"
                  title="Request to Join Team"
                  variant="secondary"
                  loading={busy}
                  onPress={() => void sendReq(p.id)}
                />
              ) : isStudent && p.user_id === user?.id ? (
                <DestButton
                  theme="teammates"
                  title="Close Listing"
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (!accessToken) return;
                    setBusy(true);
                    try {
                      await apiRequest(`/teammates/${p.id}/close`, { method: 'PATCH', token: accessToken });
                      setFeedback('Teammate listing closed.');
                      await load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not close listing.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              ) : null}
            </View>
          ))
        )}
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  box: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 7 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});
