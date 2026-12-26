import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';

interface DmThread {
  id: string;
  peer_id: string;
  peer_name: string;
  unread_count?: number;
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

interface BlockedUser {
  blocked_user_id: string;
  name: string;
  email: string;
}

/** Campus Post Office — powder blue, coral, ivory & ink navy postcard correspondence. */
export default function MessagesScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('messages');

  const [threads, setThreads] = useState<DmThread[]>([]);
  const [blocked, setBlocked] = useState<BlockedUser[]>([]);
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
      const [ts, bs] = await Promise.all([
        apiRequest<DmThread[]>('/social/dm', { token: accessToken }),
        apiRequest<BlockedUser[]>('/social/blocks', { token: accessToken }).catch(() => [] as BlockedUser[]),
      ]);
      setThreads(ts);
      setBlocked(bs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load direct messages.');
    }
  }, [accessToken]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const openThread = async (th: DmThread) => {
    if (!accessToken) return;
    setSelected(th);
    setError(null);
    try {
      const msgs = await apiRequest<DmMsg[]>(`/social/dm/${th.id}/messages`, { token: accessToken });
      setMessages(msgs);
      void apiRequest(`/social/dm/${th.id}/read`, { method: 'POST', token: accessToken }).catch(() => undefined);
      setThreads((prev) => prev.map((x) => (x.id === th.id ? { ...x, unread_count: 0 } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open thread.');
    }
  };

  useEffect(() => {
    if (!accessToken || !selected?.id || typeof WebSocket === 'undefined') return;
    const wsUrl = `${API_BASE_URL.replace(/^http/, 'ws')}/ws/dm/${selected.id}?token=${encodeURIComponent(accessToken)}`;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as DmMsg;
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        } catch {
          // ignore malformed payload
        }
      };
    } catch {
      // ignore ws init failure
    }
    return () => {
      try {
        ws?.close();
      } catch {
        // ignore close error
      }
    };
  }, [accessToken, selected?.id]);

  const reportDmMessage = async (msgId: string, senderName: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiRequest('/reports/message', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ message_id: msgId, reason: 'Inappropriate direct message' }),
      });
      setFeedback(`Reported message from ${senderName} (snapshot sent to founders).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not report message.');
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
      const th = await apiRequest<DmThread>('/social/dm', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ target_user_id: targetUserId }),
      });
      await loadThreads();
      await openThread(th);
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

  const isFaculty = user?.role === 'faculty_mgmt';

  if (isFaculty) {
    return (
      <DestinationScreen
        theme="messages"
        kicker="Campus Post Office"
        title="Student Direct Messages"
        subtitle="Faculty communication uses dedicated Club & College Forums."
      >
        <DestPanel theme="messages">
          <DestBanner
            theme="messages"
            tone="info"
            text="Direct messages are student-only. Faculty coordinators communicate through club and college-level forums."
          />
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="messages"
      kicker="Campus Post Office · Air Mail"
      title="Postcards & Messages"
      subtitle="Send direct notes and correspondence across your verified campus."
      onRefresh={() => void loadThreads()}
    >
      {error ? <DestBanner theme="messages" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="messages" tone="success" text={feedback} /> : null}

      <DestPanel theme="messages">
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: t.text }]}>Write a New Postcard</Text>
          <DestBadge theme="messages" label="Air Mail" tone="accent" />
        </View>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search student or faculty by name/email"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />
        <DestButton theme="messages" title="Search College Users" variant="secondary" onPress={() => void searchUsers()} />
        {matches.map((m) => (
          <View key={m.id} style={[styles.row, { borderColor: t.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontWeight: '800' }}>{m.name}</Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>{m.email}</Text>
            </View>
            <DestButton theme="messages" title="Message" onPress={() => void startDm(m.id)} />
          </View>
        ))}
      </DestPanel>

      <DestPanel theme="messages">
        <Text style={[styles.title, { color: t.text }]}>Inbox Pigeonholes ({threads.length})</Text>
        {threads.length === 0 ? (
          <Text style={{ color: t.textMuted }}>No postcard conversations yet.</Text>
        ) : (
          threads.map((th) => (
            <Pressable
              key={th.id}
              onPress={() => void openThread(th)}
              style={[
                styles.thread,
                {
                  borderColor: selected?.id === th.id ? t.accent : t.border,
                  backgroundColor: t.surfaceAlt,
                },
              ]}
            >
              <View style={styles.titleRow}>
                <Text style={{ color: t.text, fontWeight: '800', fontSize: 14.5 }}>{th.peer_name}</Text>
                <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                  {(th.unread_count ?? 0) > 0 ? (
                    <DestBadge theme="messages" label={`${th.unread_count} new`} tone="accent" />
                  ) : null}
                  <DestBadge theme="messages" label={selected?.id === th.id ? 'Open' : 'Letter'} tone="secondary" />
                </View>
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>Tap to read correspondence</Text>
            </Pressable>
          ))
        )}
      </DestPanel>

      {selected ? (
        <DestPanel theme="messages">
          <View style={styles.titleRow}>
            <Text style={[styles.title, { color: t.text, flex: 1 }]}>To: {selected.peer_name}</Text>
            <DestButton theme="messages" title="Block" variant="danger" onPress={() => void blockPeer()} />
          </View>
          <View style={{ gap: 8 }}>
            {messages.map((m) => {
              const mine = m.sender_user_id === user?.id;
              return (
                <View
                  key={m.id}
                  style={[
                    styles.bubble,
                    mine
                      ? { alignSelf: 'flex-end', backgroundColor: t.accent }
                      : { alignSelf: 'flex-start', backgroundColor: t.surfaceAlt, borderColor: t.border, borderWidth: 1 },
                  ]}
                >
                  <Text style={{ color: mine ? t.onAccent : t.text, fontSize: 14 }}>{m.body}</Text>
                  {!mine ? (
                    <Pressable onPress={() => void reportDmMessage(m.id, m.sender_name)} style={{ marginTop: 4 }}>
                      <Text style={{ color: t.danger, fontSize: 10.5, fontWeight: '800' }}>Report</Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Write your postcard note..."
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          <DestButton theme="messages" title="Send Postcard ✈" onPress={() => void sendDm()} />
        </DestPanel>
      ) : null}

      {blocked.length > 0 ? (
        <DestPanel theme="messages">
          <Text style={[styles.title, { color: t.text }]}>Blocked Users ({blocked.length})</Text>
          {blocked.map((b) => (
            <View key={b.blocked_user_id} style={[styles.row, { borderColor: t.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text, fontWeight: '700' }}>{b.name}</Text>
                <Text style={{ color: t.textMuted, fontSize: 12 }}>{b.email}</Text>
              </View>
              <DestButton
                theme="messages"
                title="Unblock"
                variant="secondary"
                onPress={async () => {
                  if (!accessToken) return;
                  await apiRequest(`/social/blocks/${b.blocked_user_id}`, { method: 'DELETE', token: accessToken });
                  setFeedback(`Unblocked ${b.name}.`);
                  await loadThreads();
                }}
              />
            </View>
          ))}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 16, fontWeight: '800' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8, borderTopWidth: 1 },
  thread: { borderWidth: 1.5, borderRadius: 12, padding: 12, gap: 3 },
  bubble: { maxWidth: '85%', borderRadius: 12, paddingHorizontal: 13, paddingVertical: 9 },
});
