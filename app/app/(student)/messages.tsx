import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

type DmTab = 'Chats' | 'Requests' | 'Find People';

interface DmThread {
  id: string;
  peer_id: string;
  peer_name: string;
  peer_email: string;
  peer_role: string;
  peer_active: boolean;
  is_blocked: boolean;
  last_message: string | null;
  last_message_at: string;
  last_sender_id: string | null;
  unread_count: number;
}

interface DmMsg {
  id: string;
  thread_id: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

interface DmRequestRow {
  id: string;
  direction: 'incoming' | 'outgoing';
  peer_id: string;
  peer_name: string;
  peer_email: string;
  peer_role: string;
  peer_active: boolean;
  initial_message: string | null;
  status: string;
  thread_id: string | null;
  created_at: string;
}

interface PersonResult {
  id: string;
  name: string;
  email: string;
  role: string;
  has_avatar: boolean;
  dm_status: 'none' | 'pending_sent' | 'pending_received' | 'accepted' | 'blocked';
  thread_id: string | null;
  request_id: string | null;
}

function buildWsUrl(threadId: string, token: string): string {
  const base = API_BASE_URL.replace(/^http/i, (m: string) => (m.toLowerCase() === 'https' ? 'wss' : 'ws'));
  return `${base}/ws/dm/${encodeURIComponent(threadId)}?token=${encodeURIComponent(token)}`;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/** Town Post Office — Direct Messaging with email-style contact discovery, request inbox & live 1:1 chat. */
export default function MessagesScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('messages');

  const [tab, setTab] = useState<DmTab>('Chats');
  const [threads, setThreads] = useState<DmThread[]>([]);
  const [threadSearch, setThreadSearch] = useState('');
  const [incomingReqs, setIncomingReqs] = useState<DmRequestRow[]>([]);
  const [outgoingReqs, setOutgoingReqs] = useState<DmRequestRow[]>([]);
  const [peopleQuery, setPeopleQuery] = useState('');
  const [peopleResults, setPeopleResults] = useState<PersonResult[]>([]);
  const [selectedPerson, setSelectedPerson] = useState<PersonResult | null>(null);
  const [initialMessage, setInitialMessage] = useState('');

  // Active 1:1 conversation
  const [activeThread, setActiveThread] = useState<DmThread | null>(null);
  const [messages, setMessages] = useState<DmMsg[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [wsStatus, setWsStatus] = useState<'disconnected' | 'connected' | 'reconnecting'>('disconnected');

  const loadInbox = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [thRows, inRows, outRows] = await Promise.all([
        apiRequest<DmThread[]>(
          `/dm/threads${threadSearch.trim() ? `?q=${encodeURIComponent(threadSearch.trim())}` : ''}`,
          { token: accessToken }
        ),
        apiRequest<DmRequestRow[]>('/dm/requests?direction=incoming&status_filter=pending', {
          token: accessToken,
        }),
        apiRequest<DmRequestRow[]>('/dm/requests?direction=outgoing&status_filter=pending', {
          token: accessToken,
        }),
      ]);
      setThreads(Array.isArray(thRows) ? thRows : []);
      setIncomingReqs(Array.isArray(inRows) ? inRows : []);
      setOutgoingReqs(Array.isArray(outRows) ? outRows : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load messages.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, threadSearch]);

  const searchPeople = useCallback(
    async (q: string) => {
      if (!accessToken) return;
      try {
        const rows = await apiRequest<PersonResult[]>(
          `/dm/search?q=${encodeURIComponent(q.trim())}`,
          { token: accessToken }
        );
        setPeopleResults(Array.isArray(rows) ? rows : []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Search failed.');
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  useEffect(() => {
    if (tab !== 'Find People') return;
    const timer = setTimeout(() => {
      void searchPeople(peopleQuery);
    }, 220);
    return () => clearTimeout(timer);
  }, [peopleQuery, searchPeople, tab]);

  const openThread = useCallback(
    async (th: DmThread) => {
      if (!accessToken) return;
      setActiveThread(th);
      setError(null);
      try {
        const msgs = await apiRequest<DmMsg[]>(`/dm/threads/${th.id}/messages`, {
          token: accessToken,
        });
        setMessages(Array.isArray(msgs) ? msgs : []);
        await apiRequest(`/dm/threads/${th.id}/read`, {
          method: 'POST',
          token: accessToken,
        }).catch(() => {});
        setThreads((prev) => prev.map((x) => (x.id === th.id ? { ...x, unread_count: 0 } : x)));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to open conversation.');
      }
    },
    [accessToken]
  );

  // Live WebSocket subscription with exponential backoff reconnect for the open 1:1 thread
  useEffect(() => {
    if (!activeThread || !accessToken || activeThread.is_blocked) {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
      setWsStatus('disconnected');
      return;
    }

    let cancelled = false;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const ws = new WebSocket(buildWsUrl(activeThread.id, accessToken));
      wsRef.current = ws;
      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        attempt = 0;
        setWsStatus('connected');
      };
      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(String(evt.data));
          if (data?.type === 'read_receipt' && data.user_id !== user?.id) {
            setMessages((prev) =>
              prev.map((m) => (m.sender_user_id === user?.id ? { ...m, is_read: true } : m))
            );
          } else if (data?.id && data?.body) {
            setMessages((prev) => (prev.some((m) => m.id === data.id) ? prev : [...prev, data as DmMsg]));
            if (data.sender_user_id !== user?.id) {
              void apiRequest(`/dm/threads/${activeThread.id}/read`, {
                method: 'POST',
                token: accessToken,
              }).catch(() => {});
            }
          }
        } catch {
          // Ignore non-JSON frames
        }
      };
      ws.onclose = (ev) => {
        if (cancelled) return;
        // Never spin-reconnect on auth/forbidden/missing close codes.
        if (ev.code === 4401 || ev.code === 4403 || ev.code === 4404) {
          setWsStatus('disconnected');
          return;
        }
        setWsStatus('reconnecting');
        const delay = Math.min(15000, 1000 * Math.pow(2, attempt));
        attempt += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
      setWsStatus('disconnected');
    };
  }, [accessToken, activeThread, user?.id]);

  const sendMessage = async () => {
    if (!accessToken || !activeThread || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const msg = await apiRequest<DmMsg>(`/dm/threads/${activeThread.id}/messages`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          body: draft.trim(),
          client_msg_id: `dm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        }),
      });
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message failed to send.');
    } finally {
      setSending(false);
    }
  };

  const sendDmRequest = async () => {
    if (!accessToken || !selectedPerson || busyId) return;
    setBusyId(selectedPerson.id);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/dm/requests', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          recipient_user_id: selectedPerson.id,
          initial_message: initialMessage.trim() || null,
        }),
      });
      setFeedback(`Message request sent to ${selectedPerson.name}.`);
      setSelectedPerson(null);
      setInitialMessage('');
      await Promise.all([loadInbox(), searchPeople(peopleQuery)]);
      setTab('Requests');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send message request.');
    } finally {
      setBusyId(null);
    }
  };

  const respondRequest = async (req: DmRequestRow, decision: 'accepted' | 'rejected') => {
    if (!accessToken || busyId) return;
    setBusyId(req.id);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest<{ thread_id: string | null }>(`/dm/requests/${req.id}/respond`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ decision }),
      });
      setFeedback(
        decision === 'accepted'
          ? `Accepted request from ${req.peer_name}. Conversation is now active.`
          : `Declined request from ${req.peer_name}.`
      );
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not respond to request.');
    } finally {
      setBusyId(null);
    }
  };

  const blockUser = async (peerId: string, name: string) => {
    if (!accessToken || busyId) return;
    setBusyId(peerId);
    setError(null);
    try {
      await apiRequest(`/social/blocks/${peerId}`, { method: 'POST', token: accessToken });
      setFeedback(`Blocked ${name}.`);
      setActiveThread(null);
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Block failed.');
    } finally {
      setBusyId(null);
    }
  };

  const reportRequest = async (req: DmRequestRow) => {
    if (!accessToken || busyId) return;
    setBusyId(req.id);
    setError(null);
    try {
      await apiRequest(`/dm/requests/${req.id}/report`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ reason: 'Unwanted or inappropriate message request' }),
      });
      setFeedback('Request reported to founders for review.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Report failed.');
    } finally {
      setBusyId(null);
    }
  };

  const reportMsg = async (msg: DmMsg) => {
    if (!accessToken) return;
    try {
      await apiRequest('/reports/message', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ message_id: msg.id, reason: 'Inappropriate direct message' }),
      });
      setFeedback('Message snapshot reported to founders.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not report message.');
    }
  };

  if (activeThread) {
    return (
      <DestinationScreen
        theme="messages"
        kicker="Town Post Office · Private 1:1"
        title={activeThread.peer_name}
        subtitle={`${activeThread.peer_email} · ${activeThread.peer_role}`}
      >
        {error ? <DestBanner theme="messages" tone="error" text={error} /> : null}
        {feedback ? <DestBanner theme="messages" tone="success" text={feedback} /> : null}

        <View style={styles.rowWrap}>
          <DestButton
            theme="messages"
            title="Back to Inbox"
            variant="secondary"
            onPress={() => {
              setActiveThread(null);
              void loadInbox();
            }}
          />
          <DestBadge
            theme="messages"
            label={wsStatus === 'connected' ? 'Live' : wsStatus === 'reconnecting' ? 'Reconnecting...' : 'Offline'}
            tone={wsStatus === 'connected' ? 'success' : wsStatus === 'reconnecting' ? 'accent' : 'secondary'}
          />
          <DestButton
            theme="messages"
            title={activeThread.is_blocked ? 'Blocked' : 'Block User'}
            variant="danger"
            disabled={activeThread.is_blocked || busyId === activeThread.peer_id}
            onPress={() => void blockUser(activeThread.peer_id, activeThread.peer_name)}
          />
        </View>

        <DestPanel theme="messages">
          {messages.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 13 }}>
              No messages yet. Say hello to start the conversation!
            </Text>
          ) : (
            <View style={{ gap: 8 }}>
              {messages.map((m) => {
                const isMine = m.sender_user_id === user?.id;
                return (
                  <View
                    key={m.id}
                    style={[
                      styles.bubble,
                      {
                        alignSelf: isMine ? 'flex-end' : 'flex-start',
                        backgroundColor: isMine ? t.accent : t.surfaceAlt,
                        borderColor: t.border,
                      },
                    ]}
                  >
                    <Text style={{ color: isMine ? t.onAccent : t.text, fontSize: 14 }}>{m.body}</Text>
                    <View style={styles.bubbleMeta}>
                      <Text style={{ color: isMine ? t.onAccent : t.textMuted, fontSize: 10.5, opacity: 0.85 }}>
                        {formatTime(m.created_at)}
                        {isMine ? (m.is_read ? '  ✓✓' : '  ✓') : ''}
                      </Text>
                      {!isMine ? (
                        <Pressable onPress={() => void reportMsg(m)}>
                          <Text style={{ color: t.danger, fontSize: 10.5, fontWeight: '700' }}>Report</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </DestPanel>

        <DestPanel theme="messages">
          {activeThread.is_blocked ? (
            <DestBanner theme="messages" tone="info" text="Messaging is disabled because a block is active." />
          ) : !activeThread.peer_active ? (
            <DestBanner theme="messages" tone="info" text="This account is no longer active." />
          ) : (
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <TextInput
                value={draft}
                onChangeText={setDraft}
                placeholder="Write a message..."
                placeholderTextColor={t.textMuted}
                style={[styles.input, { flex: 1, backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
              />
              <DestButton
                theme="messages"
                title="Send"
                loading={sending}
                disabled={!draft.trim() || sending}
                onPress={() => void sendMessage()}
              />
            </View>
          )}
        </DestPanel>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="messages"
      kicker="Town Post Office"
      title="Direct Messages"
      subtitle="Search your college directory, send a message request, and chat privately after acceptance."
      refreshing={loading}
      onRefresh={() => void loadInbox()}
    >
      {error ? <DestBanner theme="messages" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="messages" tone="success" text={feedback} /> : null}

      <DestChipRow
        theme="messages"
        options={['Chats', 'Requests', 'Find People']}
        value={tab}
        onSelect={(v) => setTab(v as DmTab)}
      />

      {loading ? <ActivityIndicator color={t.accent} style={{ marginVertical: 8 }} /> : null}

      {tab === 'Chats' ? (
        <DestPanel theme="messages">
          <TextInput
            value={threadSearch}
            onChangeText={setThreadSearch}
            placeholder="Search conversations by name or email..."
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />
          {threads.length === 0 ? (
            <Text style={{ color: t.textMuted, fontSize: 13 }}>
              No active conversations yet. Use &quot;Find People&quot; to send a direct message request.
            </Text>
          ) : (
            threads.map((th) => (
              <Pressable
                key={th.id}
                onPress={() => void openThread(th)}
                style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}
              >
                <View style={styles.rowBetween}>
                  <Text style={{ color: t.text, fontWeight: '800', fontSize: 14.5, flex: 1 }}>
                    {th.peer_name}
                  </Text>
                  {th.unread_count > 0 ? (
                    <DestBadge theme="messages" label={`${th.unread_count} new`} tone="accent" />
                  ) : null}
                  {th.is_blocked ? <DestBadge theme="messages" label="Blocked" tone="danger" /> : null}
                </View>
                <Text style={{ color: t.textMuted, fontSize: 12 }} numberOfLines={1}>
                  {th.last_message || 'Conversation active — tap to chat'}
                </Text>
                <Text style={{ color: t.textMuted, fontSize: 11 }}>
                  {th.peer_role} · {formatTime(th.last_message_at)}
                </Text>
              </Pressable>
            ))
          )}
        </DestPanel>
      ) : null}

      {tab === 'Requests' ? (
        <>
          <DestPanel theme="messages">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              Incoming Requests ({incomingReqs.length})
            </Text>
            {incomingReqs.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No pending message requests.</Text>
            ) : (
              incomingReqs.map((r) => (
                <View key={r.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                  <Text style={{ color: t.text, fontWeight: '800' }}>{r.peer_name}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {r.peer_email} · {r.peer_role}
                  </Text>
                  {r.initial_message ? (
                    <Text style={{ color: t.text, fontSize: 13, fontStyle: 'italic' }}>
                      &ldquo;{r.initial_message}&rdquo;
                    </Text>
                  ) : null}
                  <View style={styles.rowWrap}>
                    <DestButton
                      theme="messages"
                      title="Accept"
                      loading={busyId === r.id}
                      onPress={() => void respondRequest(r, 'accepted')}
                    />
                    <DestButton
                      theme="messages"
                      title="Decline"
                      variant="secondary"
                      disabled={busyId === r.id}
                      onPress={() => void respondRequest(r, 'rejected')}
                    />
                    <DestButton
                      theme="messages"
                      title="Block"
                      variant="danger"
                      disabled={busyId === r.peer_id}
                      onPress={() => void blockUser(r.peer_id, r.peer_name)}
                    />
                    <DestButton
                      theme="messages"
                      title="Report"
                      variant="secondary"
                      disabled={busyId === r.id}
                      onPress={() => void reportRequest(r)}
                    />
                  </View>
                </View>
              ))
            )}
          </DestPanel>

          <DestPanel theme="messages">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              Sent Requests ({outgoingReqs.length})
            </Text>
            {outgoingReqs.length === 0 ? (
              <Text style={{ color: t.textMuted, fontSize: 13 }}>No pending sent requests.</Text>
            ) : (
              outgoingReqs.map((r) => (
                <View key={r.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
                  <View style={styles.rowBetween}>
                    <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>{r.peer_name}</Text>
                    <DestBadge theme="messages" label="Pending" tone="secondary" />
                  </View>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>{r.peer_email}</Text>
                  {r.initial_message ? (
                    <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                      &ldquo;{r.initial_message}&rdquo;
                    </Text>
                  ) : null}
                  <DestButton
                    theme="messages"
                    title="Cancel Request"
                    variant="danger"
                    disabled={busyId === r.id}
                    onPress={async () => {
                      if (!accessToken) return;
                      setBusyId(r.id);
                      try {
                        await apiRequest(`/dm/requests/${r.id}/cancel`, {
                          method: 'POST',
                          token: accessToken,
                        });
                        setFeedback('Request cancelled.');
                        await loadInbox();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Cancel failed.');
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  />
                </View>
              ))
            )}
          </DestPanel>
        </>
      ) : null}

      {tab === 'Find People' ? (
        <DestPanel theme="messages">
          <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
            Search registered members of your college by name or official email. Searching never creates a chat.
          </Text>
          <TextInput
            value={peopleQuery}
            onChangeText={setPeopleQuery}
            placeholder="Type name or college email..."
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
          />

          {selectedPerson ? (
            <View style={[styles.itemBox, { borderColor: t.accent, backgroundColor: t.surfaceAlt }]}>
              <Text style={{ color: t.text, fontWeight: '800' }}>
                Send request to {selectedPerson.name}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>
                {selectedPerson.email} · {selectedPerson.role}
              </Text>
              <TextInput
                value={initialMessage}
                onChangeText={setInitialMessage}
                placeholder="Optional initial message..."
                placeholderTextColor={t.textMuted}
                multiline
                style={[styles.input, { backgroundColor: t.surface, borderColor: t.border, color: t.text, minHeight: 60 }]}
              />
              <View style={styles.rowWrap}>
                <DestButton
                  theme="messages"
                  title="Send Message Request"
                  loading={busyId === selectedPerson.id}
                  onPress={() => void sendDmRequest()}
                />
                <DestButton
                  theme="messages"
                  title="Cancel"
                  variant="secondary"
                  onPress={() => {
                    setSelectedPerson(null);
                    setInitialMessage('');
                  }}
                />
              </View>
            </View>
          ) : null}

          {peopleResults.map((p) => (
            <View key={p.id} style={[styles.itemBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontWeight: '800' }}>{p.name}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 12 }}>
                    {p.email} · {p.role}
                  </Text>
                </View>
                {p.dm_status === 'none' ? (
                  <DestButton
                    theme="messages"
                    title="Request"
                    variant="secondary"
                    onPress={() => setSelectedPerson(p)}
                  />
                ) : p.dm_status === 'accepted' && p.thread_id ? (
                  <DestBadge theme="messages" label="Connected" tone="success" />
                ) : p.dm_status === 'pending_sent' ? (
                  <DestBadge theme="messages" label="Requested" tone="secondary" />
                ) : p.dm_status === 'pending_received' ? (
                  <DestBadge theme="messages" label="Check Inbox" tone="accent" />
                ) : (
                  <DestBadge theme="messages" label="Blocked" tone="danger" />
                )}
              </View>
            </View>
          ))}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 16, fontWeight: '900' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  itemBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  bubble: { maxWidth: '82%', borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  bubbleMeta: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
});
