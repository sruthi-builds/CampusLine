import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface TeammatePost {
  id: string;
  user_id: string;
  author_name: string;
  title: string;
  looking_for: string;
  skills: string[];
  event_id: string | null;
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

export default function TeammatesScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [posts, setPosts] = useState<TeammatePost[]>([]);
  const [reqs, setReqs] = useState<RequestsResp>({ incoming: [], outgoing: [] });
  const [title, setTitle] = useState('');
  const [lookingFor, setLookingFor] = useState('');
  const [skills, setSkills] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isStudent = user?.role === 'student';

  const load = useCallback(async () => {
    if (!accessToken) return;
    try {
      const pRows = await apiRequest<TeammatePost[]>('/teammates', { token: accessToken });
      setPosts(pRows);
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
          title: title.trim(),
          looking_for: lookingFor.trim(),
          skills: skills.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      setTitle('');
      setLookingFor('');
      setSkills('');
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
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      {isStudent ? (
        <Card>
          <Text style={[styles.heading, { color: palette.text }]}>Post Looking for Team</Text>
          <TextInput value={title} onChangeText={setTitle} placeholder="Hackathon / Event team title" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <TextInput value={lookingFor} onChangeText={setLookingFor} placeholder="Looking for (e.g., 1 Designer + 1 ML Engineer)" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <TextInput value={skills} onChangeText={setSkills} placeholder="Skills (comma-separated)" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
          <PrimaryButton title="Post Teammate Call" loading={busy} onPress={() => void createPost()} />
        </Card>
      ) : null}

      {isStudent && reqs.incoming.length > 0 ? (
        <Card>
          <Text style={[styles.heading, { color: palette.text }]}>Incoming Requests ({reqs.incoming.length})</Text>
          {reqs.incoming.map((r) => (
            <View key={r.id} style={[styles.box, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>
                {r.requester_name} → {r.post_title} [{r.status}]
              </Text>
              {r.note ? <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>{r.note}</Text> : null}
              {r.status === 'pending' ? (
                <View style={styles.btnRow}>
                  <PrimaryButton title="Accept" loading={busy} onPress={() => void decide(r.id, 'accepted')} />
                  <PrimaryButton title="Decline" variant="danger" loading={busy} onPress={() => void decide(r.id, 'declined')} />
                </View>
              ) : null}
            </View>
          ))}
        </Card>
      ) : null}

      <Card>
        <Text style={[styles.heading, { color: palette.text }]}>Open Teammate Posts ({posts.length})</Text>
        {isStudent ? (
          <TextInput value={note} onChangeText={setNote} placeholder="Optional intro note before tapping Request" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />
        ) : null}
        {posts.length === 0 ? (
          <Text style={{ color: palette.textMuted }}>No open posts yet.</Text>
        ) : (
          posts.map((p) => (
            <View key={p.id} style={[styles.box, { borderColor: palette.border, backgroundColor: palette.surfaceAlt }]}>
              <Text style={{ color: palette.text, fontWeight: '800', fontSize: 15 }}>{p.title}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>By {p.author_name} · {p.looking_for}</Text>
              {p.skills.length > 0 ? (
                <Text style={{ color: palette.primary, fontSize: 12, fontWeight: '700' }}>{p.skills.join(' · ')}</Text>
              ) : null}
              {isStudent && p.user_id !== user?.id ? (
                <PrimaryButton title="Request to Join Team" variant="secondary" loading={busy} onPress={() => void sendReq(p.id)} />
              ) : null}
            </View>
          ))
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 15.5, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  box: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});
