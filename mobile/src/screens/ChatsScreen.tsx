import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, formatCollegeTime, getAccessToken, getWsBaseUrl } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

/**
 * Direct Messaging wired strictly to /api/v1/dm/* (email-style discovery -> request/accept -> 1:1 chat + WS).
 * Ad-hoc non-club group chats are intentionally handled via Club Forums on the Clubs tab.
 */
export const ChatsScreen: React.FC<{ onViewProfile: (userId: string) => void }> = ({ onViewProfile }) => {
  const { theme } = useTheme();
  const { user } = useAuth();

  const [tab, setTab] = useState<'threads' | 'requests' | 'people'>('threads');
  const [threads, setThreads] = useState<any[]>([]);
  const [incomingReqs, setIncomingReqs] = useState<any[]>([]);
  const [outgoingReqs, setOutgoingReqs] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<any[]>([]);
  const [requestMsgDraft, setRequestMsgDraft] = useState('');

  const [activeThread, setActiveThread] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [draft, setDraft] = useState('');
  const [banner, setBanner] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [th, inc, out] = await Promise.all([
        apiRequest<any[]>('/dm/threads'),
        apiRequest<any[]>('/dm/requests?direction=incoming&status_filter=pending'),
        apiRequest<any[]>('/dm/requests?direction=outgoing&status_filter=pending'),
      ]);
      setThreads(Array.isArray(th) ? th : []);
      setIncomingReqs(Array.isArray(inc) ? inc : []);
      setOutgoingReqs(Array.isArray(out) ? out : []);
    } catch {}
  }, []);

  const searchPeople = useCallback(async () => {
    try {
      const list = await apiRequest<any[]>(`/dm/search?q=${encodeURIComponent(search.trim())}`);
      setPeople(Array.isArray(list) ? list : []);
    } catch {
      setPeople([]);
    }
  }, [search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'people') searchPeople();
  }, [tab, searchPeople]);

  useEffect(() => {
    if (!activeThread) return;
    let active = true;
    (async () => {
      const tok = await getAccessToken();
      if (!tok || !active) return;
      try {
        const ws = new WebSocket(`${getWsBaseUrl()}/ws/dm/${activeThread.id}?token=${encodeURIComponent(tok)}`);
        wsRef.current = ws;
        ws.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data);
            if (payload.id && payload.body) {
              setMessages((prev) => (prev.some((m) => m.id === payload.id) ? prev : [...prev, payload]));
            }
          } catch {}
        };
      } catch {}
    })();
    return () => {
      active = false;
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [activeThread]);

  const openThread = async (th: any) => {
    setActiveThread(th);
    setBanner(null);
    try {
      const msgs = await apiRequest<any[]>(`/dm/threads/${th.id}/messages`);
      setMessages(Array.isArray(msgs) ? msgs : []);
      apiRequest(`/dm/threads/${th.id}/read`, { method: 'POST' }).catch(() => {});
    } catch (e: any) {
      setBanner(e.message);
    }
  };

  const sendMsg = async () => {
    if (!activeThread || !draft.trim()) return;
    const text = draft.trim();
    setDraft('');
    try {
      const m = await apiRequest<any>(`/dm/threads/${activeThread.id}/messages`, {
        method: 'POST',
        body: { body: text, client_msg_id: `dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
      });
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      loadAll();
    } catch (e: any) {
      setBanner(e.message);
    }
  };

  if (activeThread) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={() => { setActiveThread(null); loadAll(); }}>
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <TouchableOpacity style={{ flex: 1 }} onPress={() => activeThread.peer_id && onViewProfile(activeThread.peer_id)}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>{activeThread.peer_name}</Text>
            <Text style={{ fontSize: 11, color: theme.textMuted }}>{activeThread.peer_email || 'Direct Message'}</Text>
          </TouchableOpacity>
          {activeThread.peer_id && (
            <TouchableOpacity
              onPress={async () => {
                try {
                  await apiRequest(`/social/blocks/${activeThread.peer_id}`, { method: 'POST' });
                  setBanner('User blocked. Messaging is now disabled.');
                } catch (e: any) {
                  setBanner(e.message);
                }
              }}
            >
              <Ionicons name="ban-outline" size={20} color="#DC2626" />
            </TouchableOpacity>
          )}
        </View>

        {banner ? (
          <View style={styles.banner}>
            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>{banner}</Text>
          </View>
        ) : null}

        <FlatList
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 14, gap: 8 }}
          renderItem={({ item }) => {
            const mine = item.sender_user_id === user?.id;
            return (
              <View
                style={[
                  styles.bubble,
                  mine
                    ? { alignSelf: 'flex-end', backgroundColor: theme.primary }
                    : { alignSelf: 'flex-start', backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border },
                ]}
              >
                <Text style={{ color: mine ? '#FFF' : theme.text, fontSize: 14 }}>{item.body}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 4 }}>
                  <Text style={{ fontSize: 10, color: mine ? 'rgba(255,255,255,0.8)' : theme.textMuted }}>
                    {formatCollegeTime(item.created_at, user?.college_timezone, 'time')}
                  </Text>
                  {!mine && (
                    <TouchableOpacity
                      onPress={async () => {
                        try {
                          await apiRequest('/reports/message', {
                            method: 'POST',
                            body: { message_id: item.id, reason: 'Inappropriate DM message' },
                          });
                          setBanner('Message reported with snapshot to Founders.');
                        } catch (e: any) {
                          setBanner(e.message);
                        }
                      }}
                    >
                      <Ionicons name="flag-outline" size={13} color={theme.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          }}
        />

        <View style={[styles.composer, { backgroundColor: theme.bgElevated, borderTopColor: theme.border }]}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Write a direct message..."
            placeholderTextColor={theme.textMuted}
            onSubmitEditing={sendMsg}
            style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
          />
          <TouchableOpacity onPress={sendMsg} style={[styles.sendBtn, { backgroundColor: theme.primary }]}>
            <Ionicons name="send" size={18} color="#FFF" />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.bg }} contentContainerStyle={styles.container}>
      <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
        REQUEST-FIRST 1:1 MESSAGING
      </Text>
      <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text, marginBottom: 6 }}>Chats</Text>
      <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
        Send a message request before chatting 1:1. For group chats, use Club Forums under the Clubs tab.
      </Text>

      {banner ? (
        <View style={[styles.banner, { borderRadius: 12, marginBottom: 10 }]}>
          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>{banner}</Text>
        </View>
      ) : null}

      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
        {([
          { k: 'threads', l: `Inbox (${threads.length})` },
          { k: 'requests', l: `Requests (${incomingReqs.length})` },
          { k: 'people', l: 'Find People' },
        ] as const).map((t) => (
          <TouchableOpacity
            key={t.k}
            onPress={() => setTab(t.k)}
            style={[styles.tabPill, { backgroundColor: tab === t.k ? theme.primary : theme.card, borderColor: theme.border }]}
          >
            <Text style={{ color: tab === t.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>{t.l}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {tab === 'threads' && (
        <View style={{ gap: 10 }}>
          {threads.length === 0 ? (
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, alignItems: 'center', padding: 24 }]}>
              <Ionicons name="chatbubbles-outline" size={34} color={theme.textMuted} />
              <Text style={{ color: theme.textMuted, marginTop: 8, fontWeight: '700' }}>No active conversations yet.</Text>
            </View>
          ) : (
            threads.map((th) => (
              <TouchableOpacity
                key={th.id}
                onPress={() => openThread(th)}
                style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 12 }]}
              >
                <View style={[styles.avatar, { backgroundColor: theme.primarySoft }]}>
                  <Text style={{ color: theme.primary, fontWeight: '900' }}>{(th.peer_name || 'U')[0].toUpperCase()}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: theme.text }}>{th.peer_name}</Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted }} numberOfLines={1}>
                    {th.last_message || 'Tap to open conversation'}
                  </Text>
                </View>
                {th.unread_count > 0 && (
                  <View style={styles.unread}>
                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 11 }}>{th.unread_count}</Text>
                  </View>
                )}
              </TouchableOpacity>
            ))
          )}
        </View>
      )}

      {tab === 'requests' && (
        <View style={{ gap: 12 }}>
          <Text style={{ fontWeight: '900', color: theme.text }}>Incoming ({incomingReqs.length})</Text>
          {incomingReqs.map((r) => (
            <View key={r.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>{r.peer_name} ({r.peer_role})</Text>
              {r.initial_message ? <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>{r.initial_message}</Text> : null}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                  onPress={async () => {
                    await apiRequest(`/dm/requests/${r.id}/respond`, { method: 'POST', body: { decision: 'accepted' } });
                    loadAll();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                  onPress={async () => {
                    await apiRequest(`/dm/requests/${r.id}/respond`, { method: 'POST', body: { decision: 'rejected' } });
                    loadAll();
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Reject</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#D97706' }]}
                  onPress={async () => {
                    await apiRequest(`/dm/requests/${r.id}/report`, { method: 'POST', body: { reason: 'Unwanted request' } });
                    setBanner('Request reported to Founders.');
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Report</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}

          <Text style={{ fontWeight: '900', color: theme.text, marginTop: 8 }}>Sent ({outgoingReqs.length})</Text>
          {outgoingReqs.map((r) => (
            <View key={r.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '800', color: theme.text }}>{r.peer_name}</Text>
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>Pending acceptance</Text>
              </View>
              <TouchableOpacity
                style={[styles.miniBtn, { backgroundColor: '#64748B' }]}
                onPress={async () => {
                  await apiRequest(`/dm/requests/${r.id}/cancel`, { method: 'POST' });
                  loadAll();
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      {tab === 'people' && (
        <View style={{ gap: 10 }}>
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search by name or college email..."
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
          />
          <TextInput
            value={requestMsgDraft}
            onChangeText={setRequestMsgDraft}
            placeholder="Optional intro message for request..."
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
          />
          {people.map((p) => (
            <View key={p.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '900', color: theme.text }}>{p.name}</Text>
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{p.email} · {p.role}</Text>
              </View>
              {p.dm_status === 'accepted' && p.thread_id ? (
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                  onPress={() => openThread({ id: p.thread_id, peer_id: p.id, peer_name: p.name, peer_email: p.email })}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Chat</Text>
                </TouchableOpacity>
              ) : p.dm_status === 'none' ? (
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: theme.accent }]}
                  onPress={async () => {
                    try {
                      await apiRequest('/dm/requests', {
                        method: 'POST',
                        body: { recipient_user_id: p.id, initial_message: requestMsgDraft.trim() || null },
                      });
                      setRequestMsgDraft('');
                      setBanner(`Message request sent to ${p.name}.`);
                      searchPeople();
                      loadAll();
                    } catch (e: any) {
                      setBanner(e.message);
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Request</Text>
                </TouchableOpacity>
              ) : (
                <Text style={{ fontSize: 11, fontWeight: '800', color: theme.textMuted }}>{p.dm_status}</Text>
              )}
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 48, paddingBottom: 110, maxWidth: 620, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 48, paddingBottom: 12, paddingHorizontal: 14, borderBottomWidth: 1 },
  banner: { backgroundColor: '#D97706', paddingHorizontal: 14, paddingVertical: 8 },
  tabPill: { flex: 1, paddingVertical: 9, borderRadius: 999, borderWidth: 1, alignItems: 'center' },
  card: { borderRadius: 16, padding: 14, borderWidth: 1 },
  avatar: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  unread: { backgroundColor: '#0284C7', minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  bubble: { maxWidth: '82%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 9 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderTopWidth: 1 },
  input: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, paddingVertical: 10, fontSize: 14 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10 },
});
