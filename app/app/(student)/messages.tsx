import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface DmThread {
  id: string;
  peer_id: string;
  peer_name: string;
}

interface DmMsg {
  id: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  created_at: string;
}

interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

export default function MessagesScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [threads, setThreads] = useState<DmThread[]>([]);
  const [selected, setSelected] = useState<DmThread | null>(null);
  const [messages, setMessages] = useState<DmMsg[]>([]);
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<DirectoryUser[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadThreads = useCallback(async () => {
    if (!accessToken) return;
    try {
      setThreads(await apiRequest<DmThread[]>('/social/dm', { token: accessToken }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load direct messages.');
    }
  }, [accessToken]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const openThread = async (t: DmThread) => {
    if (!accessToken) return;
    setSelected(t);
    setError(null);
    try {
      setMessages(await apiRequest<DmMsg[]>(`/social/dm/${t.id}/messages`, { token: accessToken }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open thread.');
    }
  };

  const searchUsers = async () => {
    if (!accessToken) return;
    try {
      const rows = await apiRequest<DirectoryUser[]>(
        `/directory?q=${encodeURIComponent(search.trim())}`,
        { token: accessToken }
      );
      setMatches(rows.filter((r) => r.id !== user?.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Directory search failed.');
    }
  };

  const startDm = async (targetUserId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const t = await apiRequest<DmThread>('/social/dm', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ target_user_id: targetUserId }),
      });
      await loadThreads();
      await openThread(t);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot start direct message.');
    }
  };

  const sendDm = async () => {
    if (!accessToken || !selected || !draft.trim()) return;
    setError(null);
    try {
      const msg = await apiRequest<DmMsg>(`/social/dm/${selected.id}/messages`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          body: draft.trim(),
          client_msg_id: `dm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        }),
      });
      setDraft('');
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send DM.');
    }
  };

  const blockPeer = async () => {
    if (!accessToken || !selected) return;
    try {
      await apiRequest(`/social/blocks/${selected.peer_id}`, { method: 'POST', token: accessToken });
      setFeedback(`Blocked ${selected.peer_name}.`);
      setSelected(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to block user.');
    }
  };

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      <Card>
        <Text style={[styles.title, { color: palette.text }]}>Start Direct Message</Text>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search student or faculty by name/email"
          placeholderTextColor={palette.textMuted}
          style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
        />
        <PrimaryButton title="Search College Users" variant="secondary" onPress={() => void searchUsers()} />
        {matches.map((m) => (
          <View key={m.id} style={[styles.row, { borderColor: palette.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>{m.name}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>{m.email}</Text>
            </View>
            <PrimaryButton title="Message" onPress={() => void startDm(m.id)} />
          </View>
        ))}
      </Card>

      <Card>
        <Text style={[styles.title, { color: palette.text }]}>Conversations ({threads.length})</Text>
        {threads.length === 0 ? (
          <Text style={{ color: palette.textMuted }}>No DM threads yet.</Text>
        ) : (
          threads.map((t) => (
            <Pressable
              key={t.id}
              onPress={() => void openThread(t)}
              style={[
                styles.thread,
                {
                  borderColor: selected?.id === t.id ? palette.primary : palette.border,
                  backgroundColor: palette.surfaceAlt,
                },
              ]}
            >
              <Text style={{ color: palette.text, fontWeight: '700' }}>{t.peer_name}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>Tap to open messages</Text>
            </Pressable>
          ))
        )}
      </Card>

      {selected ? (
        <Card>
          <View style={styles.row}>
            <Text style={[styles.title, { color: palette.text, flex: 1 }]}>Chat with {selected.peer_name}</Text>
            <PrimaryButton title="Block" variant="danger" onPress={() => void blockPeer()} />
          </View>
          {messages.map((m) => {
            const mine = m.sender_user_id === user?.id;
            return (
              <View
                key={m.id}
                style={[
                  styles.bubble,
                  mine
                    ? { alignSelf: 'flex-end', backgroundColor: palette.primary }
                    : { alignSelf: 'flex-start', backgroundColor: palette.surfaceAlt, borderColor: palette.border, borderWidth: 1 },
                ]}
              >
                <Text style={{ color: mine ? palette.primaryText : palette.text }}>{m.body}</Text>
              </View>
            );
          })}
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Write a direct message..."
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]}
          />
          <PrimaryButton title="Send ✈" onPress={() => void sendDm()} />
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8, borderTopWidth: 1 },
  thread: { borderWidth: 1.5, borderRadius: 12, padding: 12, gap: 2 },
  bubble: { maxWidth: '85%', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
});
