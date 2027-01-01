import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCollegeTime, getUserTimezone } from '../api/http';
import { forumsDmApi } from '../api/services/forumsDmApi';
import type {
  BlockedUserOut,
  DmMessageOut,
  DmRequestOut,
  DmSearchUserOut,
  DmThreadOut,
} from '../api/types';
import { ReconnectingWsClient, WsConnectionState } from '../api/wsClient';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

/**
 * Rebuilt 2D Liquid Glass Consent-Based DM Hub (Backend V1 Native — I1-B12).
 *
 * - Replaces unsupported standalone Group Chats (I1-E3) & other-user full profile (I1-E4).
 * - 3 Segments: `Chats` (live `/ws/dm/{id}` + read receipts), `Requests` (Incoming/Outgoing),
 *   and `People` (debounced `/dm/search` + consent request composer) + `Blocked Users` drawer.
 * - Enforces BL-03 block guard: closes local DM WebSocket immediately on block.
 */
export const ChatsScreen: React.FC = () => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { domainTicks, bumpDomain } = useSync();
  const insets = useSafeAreaInsets();
  const tz = getUserTimezone(user);

  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const msgListRef = useRef<React.ComponentRef<typeof FlatList<DmMessageOut>> | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const subShow = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const subHide = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, []);

  const [segment, setSegment] = useState<'chats' | 'requests' | 'people'>('chats');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);

  const [threads, setThreads] = useState<DmThreadOut[]>([]);
  const [requests, setRequests] = useState<DmRequestOut[]>([]);
  const [people, setPeople] = useState<DmSearchUserOut[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<BlockedUserOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  // Active DM Thread
  const [activeThread, setActiveThread] = useState<DmThreadOut | null>(null);
  const [messages, setMessages] = useState<DmMessageOut[]>([]);
  const [draft, setDraft] = useState('');
  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');
  const [showMemberCard, setShowMemberCard] = useState(false);
  const wsRef = useRef<ReconnectingWsClient | null>(null);

  // Send DM Request Modal
  const [requestTarget, setRequestTarget] = useState<DmSearchUserOut | null>(null);
  const [initialMsg, setInitialMsg] = useState('');
  const [showBlockedModal, setShowBlockedModal] = useState(false);

  const searchCtrl = useLatestAsyncController();

  const loadThreadsAndRequests = useCallback(async () => {
    const { signal, isLatest } = searchCtrl.next();
    setLoading(true);
    try {
      const [th, reqs] = await Promise.all([
        forumsDmApi.listDmThreads(segment === 'chats' ? debouncedSearch : undefined, signal),
        forumsDmApi.listDmRequests('all'),
      ]);
      if (isLatest()) {
        setThreads(th);
        setRequests(reqs);
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError' && isLatest()) {
        setBanner(e.message || 'Could not load conversations.');
      }
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [debouncedSearch, segment]);

  useEffect(() => {
    void loadThreadsAndRequests();
  }, [loadThreadsAndRequests, domainTicks.dm]);

  useEffect(() => {
    if (segment !== 'people') return;
    const { signal, isLatest } = searchCtrl.next();
    setLoading(true);
    forumsDmApi
      .searchDmUsers(debouncedSearch, signal)
      .then((rows) => {
        if (isLatest()) setPeople(rows);
      })
      .catch((e: any) => {
        if (e?.name !== 'AbortError' && isLatest()) setBanner(e.message);
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [segment, debouncedSearch]);

  // Open live DM WebSocket when a thread is selected
  useEffect(() => {
    if (!activeThread) {
      wsRef.current?.disconnect();
      wsRef.current = null;
      return;
    }
    const threadId = activeThread.id;
    let active = true;
    setBanner(null);

    const loadHistory = async () => {
      try {
        const msgs = await forumsDmApi.listDmMessages(threadId, 100);
        if (active) setMessages(msgs);
        await forumsDmApi.markDmThreadRead(threadId).catch(() => {});
      } catch (e: any) {
        if (active) setBanner(e.message || 'Could not load messages.');
      }
    };
    void loadHistory();

    const ws = new ReconnectingWsClient({
      path: `/ws/dm/${threadId}`,
      onStateChange: setWsState,
      onReconnect: () => {
        void loadHistory();
      },
      onRevoked: () => {
        setBanner('Conversation unavailable (blocked or closed).');
      },
      onMessage: (frame: any) => {
        if (!frame) return;
        if (frame.type === 'message' && frame.id) {
          setMessages((prev) => (prev.some((m) => m.id === frame.id) ? prev : [...prev, frame]));
          if (frame.sender_user_id !== user?.id) {
            void forumsDmApi.markDmThreadRead(threadId).catch(() => {});
          }
        } else if (frame.type === 'read_receipt' && frame.user_id !== user?.id) {
          setMessages((prev) =>
            prev.map((m) => (m.sender_user_id === user?.id ? { ...m, is_read: true } : m))
          );
        }
      },
    });
    wsRef.current = ws;
    ws.connect();

    return () => {
      active = false;
      ws.disconnect();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [activeThread?.id, user?.id]);

  const handleSendDm = async () => {
    if (!activeThread || !draft.trim()) return;
    const text = draft.trim();
    const clientMsgId = `dm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setDraft('');
    try {
      const saved = await forumsDmApi.sendDmMessage(activeThread.id, text, clientMsgId);
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]));
      bumpDomain('dm');
    } catch (e: any) {
      // Preserve draft on failure so user never loses typed text
      setDraft(text);
      setBanner(e.message || 'Message failed to send.');
    }
  };

  const handleBlockActivePeer = async () => {
    if (!activeThread) return;
    try {
      await forumsDmApi.blockUser(activeThread.peer_id);
      // BL-03 safeguard: Backend V1 fails to evict open DM WS post-commit — close locally immediately!
      wsRef.current?.disconnect();
      wsRef.current = null;
      setBanner(`Blocked ${activeThread.peer_name}. Live chat closed.`);
      setActiveThread({ ...activeThread, is_blocked: true });
      bumpDomain('dm');
    } catch (e: any) {
      setBanner(e.message || 'Could not block user.');
    }
  };

  const openBlockedDrawer = async () => {
    setShowBlockedModal(true);
    try {
      const list = await forumsDmApi.listBlockedUsers();
      setBlockedUsers(list);
    } catch {
      setBlockedUsers([]);
    }
  };

  const incomingRequests = requests.filter(
    (r) =>
      r.status === 'pending' &&
      (r.direction === 'incoming' || (!r.direction && r.recipient_user_id === user?.id))
  );
  const outgoingRequests = requests.filter(
    (r) =>
      r.status === 'pending' &&
      (r.direction === 'outgoing' || (!r.direction && r.sender_user_id === user?.id))
  );

  // ---------------- ACTIVE LIVE 1:1 DM THREAD ----------------
  if (activeThread) {
    const tabBarReserve = Math.max(insets.bottom, Platform.OS === 'ios' ? 14 : 12) + 74;
    const composerBottomPad =
      keyboardVisible && Platform.OS !== 'web' ? 10 : tabBarReserve;

    return (
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: theme.bg }}
        behavior={Platform.OS === 'ios' ? 'padding' : Platform.OS === 'android' ? 'height' : undefined}
        keyboardVerticalOffset={0}
      >
        <View
          style={[
            styles.header,
            {
              backgroundColor: theme.bgElevated,
              borderBottomColor: theme.border,
              paddingTop: Platform.OS === 'web' ? 16 : Math.max(insets.top + 8, 48),
            },
          ]}
        >
          <TouchableOpacity
            onPress={() => {
              Keyboard.dismiss();
              setActiveThread(null);
              void loadThreadsAndRequests();
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Back to Direct Messages"
            style={{ padding: 4, flexShrink: 0 }}
          >
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={{ flex: 1, minWidth: 0 }}
            onPress={() => setShowMemberCard((v) => !v)}
          >
            <Text style={{ fontSize: 16.5, fontWeight: '900', color: theme.text }} numberOfLines={1}>
              {activeThread.peer_name}
            </Text>
            <Text style={{ fontSize: 11, color: theme.textMuted }} numberOfLines={1}>
              {activeThread.peer_role} · {wsState === 'connected' ? 'Live' : wsState} · Tap for member card
            </Text>
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 12, flexShrink: 0 }}>
            <TouchableOpacity onPress={() => void handleBlockActivePeer()} hitSlop={8}>
              <Ionicons name="ban-outline" size={20} color="#DC2626" />
            </TouchableOpacity>
            <TouchableOpacity
              hitSlop={8}
              onPress={async () => {
                try {
                  await forumsDmApi.reportAccount(
                    activeThread.peer_id,
                    'Suspected non-college account or harassment'
                  );
                  setBanner('Account reported to Founders.');
                } catch (e: any) {
                  setBanner(e.message);
                }
              }}
            >
              <Ionicons name="flag-outline" size={20} color="#F59E0B" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Compact Member Card (replaces unsupported full other-user profile endpoint I1-E4) */}
        {showMemberCard && (
          <View style={[styles.memberCard, { backgroundColor: theme.card, borderBottomColor: theme.border }]}>
            <Text style={{ color: theme.text, fontWeight: '900', fontSize: 14 }}>{activeThread.peer_name}</Text>
            <Text style={{ color: theme.textMuted, fontSize: 12 }}>
              {activeThread.peer_email} · Role: {activeThread.peer_role}
            </Text>
          </View>
        )}

        {banner && (
          <View style={{ backgroundColor: theme.primarySoft, padding: 10 }}>
            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>{banner}</Text>
          </View>
        )}

        <FlatList
          ref={msgListRef}
          style={{ flex: 1 }}
          data={messages}
          keyExtractor={(m) => m.id}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            if (messages.length > 0) {
              msgListRef.current?.scrollToEnd({ animated: false });
            }
          }}
          contentContainerStyle={{ padding: 14, gap: 8, paddingBottom: 20, flexGrow: 1 }}
          renderItem={({ item }) => {
            const mine = item.sender_user_id === user?.id;
            return (
              <View style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start' }}>
                <View
                  style={[
                    styles.bubble,
                    { backgroundColor: mine ? theme.primary : theme.card, borderColor: theme.border },
                  ]}
                >
                  <Text style={{ color: mine ? '#FFF' : theme.text, fontSize: 14 }}>{item.body}</Text>
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 4 }}>
                    <Text style={{ fontSize: 10, color: mine ? '#BAE6FD' : theme.textMuted }}>
                      {formatCollegeTime(item.created_at, tz, 'time')}
                    </Text>
                    {mine && (
                      <Text style={{ fontSize: 10, color: '#BAE6FD', fontWeight: '800' }}>
                        {item.is_read ? '✓✓' : '✓'}
                      </Text>
                    )}
                    {!mine && (
                      <TouchableOpacity
                        hitSlop={8}
                        onPress={async () => {
                          try {
                            await forumsDmApi.reportMessage(item.id, 'Reported DM message');
                            setBanner('Reported only this message to Founders (other chats remain private).');
                          } catch (e: any) {
                            setBanner(e.message);
                          }
                        }}
                      >
                        <Ionicons name="flag-outline" size={12} color={theme.textMuted} />
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </View>
            );
          }}
        />

        {activeThread.is_blocked ? (
          <View
            style={[
              styles.composer,
              {
                backgroundColor: theme.bgElevated,
                borderTopColor: theme.border,
                justifyContent: 'center',
                paddingBottom: composerBottomPad,
              },
            ]}
          >
            <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>
              Messaging is disabled because a block is active.
            </Text>
          </View>
        ) : (
          <View
            style={[
              styles.composer,
              {
                backgroundColor: theme.bgElevated,
                borderTopColor: theme.border,
                paddingBottom: composerBottomPad,
              },
            ]}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Write a message..."
              placeholderTextColor={theme.textMuted}
              returnKeyType="send"
              blurOnSubmit={false}
              style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
              onSubmitEditing={() => void handleSendDm()}
            />
            <TouchableOpacity
              onPress={() => void handleSendDm()}
              accessibilityRole="button"
              accessibilityLabel="Send message"
              style={styles.sendBtn}
            >
              <Ionicons name="send" size={18} color="#FFF" />
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>
    );
  }

  // ---------------- CONSENT DM HUB ----------------
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[
        styles.container,
        {
          paddingTop: Platform.OS === 'web' ? 20 : Math.max(insets.top + 10, 50),
          paddingBottom: Math.max(insets.bottom, 12) + 104,
        },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.topRow}>
        <View>
          <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
            CONSENT MESSAGING
          </Text>
          <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text }}>Direct Messages</Text>
        </View>
        <TouchableOpacity
          onPress={() => void openBlockedDrawer()}
          style={[styles.blockedBtn, { borderColor: theme.border, backgroundColor: theme.card }]}
        >
          <Ionicons name="shield-outline" size={16} color={theme.text} />
          <Text style={{ color: theme.text, fontWeight: '800', fontSize: 12 }}>Blocked</Text>
        </TouchableOpacity>
      </View>

      <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
        1:1 messages require recipient acceptance. For group discussions, open a Club or Vertical Forum in the Clubs tab.
      </Text>

      {/* 3-Segment Tabs */}
      <View style={styles.segRow}>
        {(
          [
            { k: 'chats', l: `Chats (${threads.length})` },
            { k: 'requests', l: `Requests (${incomingRequests.length})` },
            { k: 'people', l: 'People' },
          ] as const
        ).map((s) => (
          <TouchableOpacity
            key={s.k}
            onPress={() => setSegment(s.k)}
            style={[
              styles.segBtn,
              {
                backgroundColor: segment === s.k ? theme.primary : theme.card,
                borderColor: segment === s.k ? theme.primary : theme.border,
              },
            ]}
          >
            <Text style={{ color: segment === s.k ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
              {s.l}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {banner && <Text style={{ color: theme.primary, fontWeight: '800', marginBottom: 10 }}>{banner}</Text>}

      {/* Debounced Search (Chats & People) */}
      {(segment === 'chats' || segment === 'people') && (
        <View style={[styles.searchBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Ionicons name="search" size={18} color={theme.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={
              segment === 'chats'
                ? 'Filter your conversations...'
                : 'Search students & faculty in your college...'
            }
            placeholderTextColor={theme.textMuted}
            style={{ flex: 1, color: theme.text, paddingVertical: 10, fontSize: 14 }}
          />
        </View>
      )}

      {loading && <ActivityIndicator color={theme.primary} style={{ marginVertical: 14 }} />}

      {/* TAB 1: ACCEPTED DM THREADS */}
      {segment === 'chats' && (
        <View style={{ gap: 10 }}>
          {threads.length === 0 ? (
            <LiquidGlassCard isDark={theme.isDark} radius={20} contentStyle={{ padding: 24, alignItems: 'center' }}>
              <Text style={{ color: theme.text, fontWeight: '800' }}>No active conversations yet</Text>
              <Text style={{ color: theme.textMuted, fontSize: 12.5, textAlign: 'center', marginTop: 4 }}>
                Switch to People to search your college directory and send a DM request.
              </Text>
            </LiquidGlassCard>
          ) : (
            threads.map((t) => (
              <TouchableOpacity
                key={t.id}
                onPress={() => setActiveThread(t)}
                style={[styles.convRow, { backgroundColor: theme.card, borderColor: theme.border }]}
              >
                <View style={[styles.avatar, { backgroundColor: theme.primarySoft }]}>
                  <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 16 }}>
                    {t.peer_name.slice(0, 1).toUpperCase()}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontWeight: '800', color: theme.text, fontSize: 15 }}>{t.peer_name}</Text>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: theme.accent }}>{t.peer_role}</Text>
                  </View>
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }} numberOfLines={1}>
                    {t.is_blocked ? 'Blocked' : t.last_message || 'Tap to chat...'}
                  </Text>
                </View>
                {t.unread_count > 0 && (
                  <View style={styles.unread}>
                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 11 }}>{t.unread_count}</Text>
                  </View>
                )}
              </TouchableOpacity>
            ))
          )}
        </View>
      )}

      {/* TAB 2: INCOMING & OUTGOING CONSENT REQUESTS */}
      {segment === 'requests' && (
        <View style={{ gap: 14 }}>
          <Text style={[styles.secTitle, { color: theme.textMuted }]}>INCOMING ({incomingRequests.length})</Text>
          {incomingRequests.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No pending incoming requests.</Text>
          ) : (
            incomingRequests.map((r) => (
              <View key={r.id} style={[styles.reqCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <Text style={{ fontWeight: '900', color: theme.text }}>
                  {r.peer_name || r.sender_name || 'College Member'} ({r.peer_role || r.sender_role || ''})
                </Text>
                {r.initial_message ? (
                  <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 4 }}>"{r.initial_message}"</Text>
                ) : null}
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                    onPress={async () => {
                      await forumsDmApi.respondDmRequest(r.id, 'accepted');
                      setBanner('Request accepted — chat unlocked.');
                      await loadThreadsAndRequests();
                      setSegment('chats');
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                    onPress={async () => {
                      await forumsDmApi.respondDmRequest(r.id, 'rejected');
                      await loadThreadsAndRequests();
                    }}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Reject</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: 'rgba(245,158,11,0.18)' }]}
                    onPress={async () => {
                      await forumsDmApi.reportDmRequest(r.id, 'Unsolicited or abusive DM request');
                      setBanner('DM request reported to Founders.');
                      await loadThreadsAndRequests();
                    }}
                  >
                    <Text style={{ color: '#D97706', fontWeight: '800', fontSize: 12 }}>Report</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}

          <Text style={[styles.secTitle, { color: theme.textMuted, marginTop: 8 }]}>OUTGOING ({outgoingRequests.length})</Text>
          {outgoingRequests.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No pending outgoing requests.</Text>
          ) : (
            outgoingRequests.map((r) => (
              <View key={r.id} style={[styles.reqCard, { backgroundColor: theme.card, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '800', color: theme.text }}>{r.peer_name || r.recipient_name || 'Member'}</Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12 }}>Pending acceptance</Text>
                </View>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: 'rgba(239,68,68,0.15)' }]}
                  onPress={async () => {
                    await forumsDmApi.cancelDmRequest(r.id);
                    await loadThreadsAndRequests();
                  }}
                >
                  <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 12 }}>Cancel</Text>
                </TouchableOpacity>
              </View>
            ))
          )}
        </View>
      )}

      {/* TAB 3: COLLEGE DIRECTORY SEARCH (`GET /api/v1/dm/search`) */}
      {segment === 'people' && (
        <View style={{ gap: 10 }}>
          {people.map((p) => (
            <View key={p.id} style={[styles.convRow, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <View style={[styles.avatar, { backgroundColor: theme.primarySoft }]}>
                <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 16 }}>
                  {p.name.slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 14.5 }}>{p.name}</Text>
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                  {p.email} · {p.role}
                </Text>
              </View>
              {p.dm_status === 'accepted' && p.thread_id ? (
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                  onPress={() => {
                    const found = threads.find((t) => t.id === p.thread_id);
                    if (found) setActiveThread(found);
                    else {
                      setActiveThread({
                        id: p.thread_id!,
                        peer_id: p.id,
                        peer_name: p.name,
                        peer_email: p.email,
                        peer_role: p.role,
                        peer_active: true,
                        has_avatar: p.has_avatar,
                        is_blocked: false,
                        last_message: null,
                        last_message_at: new Date().toISOString(),
                        last_sender_id: null,
                        unread_count: 0,
                      });
                    }
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Open Chat</Text>
                </TouchableOpacity>
              ) : p.dm_status === 'pending_sent' ? (
                <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 11.5 }}>Requested</Text>
              ) : p.dm_status === 'pending_received' ? (
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                  onPress={() => setSegment('requests')}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Review</Text>
                </TouchableOpacity>
              ) : p.dm_status === 'blocked' ? (
                <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 11.5 }}>Blocked</Text>
              ) : (
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                  onPress={() => {
                    setRequestTarget(p);
                    setInitialMsg('');
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Request DM</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
        </View>
      )}

      {/* Send DM Request Modal */}
      <Modal visible={Boolean(requestTarget)} transparent animationType="fade" onRequestClose={() => setRequestTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>
              Send DM Request to {requestTarget?.name}
            </Text>
            <TextInput
              value={initialMsg}
              onChangeText={setInitialMsg}
              placeholder="Optional intro message (e.g. Hey, collaborating on Hackathon?)"
              multiline
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { minHeight: 74, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity
                style={[styles.btn, { flex: 1, backgroundColor: theme.card }]}
                onPress={() => setRequestTarget(null)}
              >
                <Text style={{ color: theme.text, fontWeight: '700' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]}
                onPress={async () => {
                  if (!requestTarget) return;
                  try {
                    await forumsDmApi.sendDmRequest(requestTarget.id, initialMsg);
                    setBanner(`DM request sent to ${requestTarget.name}.`);
                    setRequestTarget(null);
                    setPeople((prev) =>
                      prev.map((u) => (u.id === requestTarget.id ? { ...u, dm_status: 'pending_sent' } : u))
                    );
                    await loadThreadsAndRequests();
                  } catch (e: any) {
                    setBanner(e.message || 'Could not send request.');
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800' }}>Send Request</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Blocked Users Modal */}
      <Modal visible={showBlockedModal} transparent animationType="slide" onRequestClose={() => setShowBlockedModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, gap: 10 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>Blocked Users</Text>
              <TouchableOpacity onPress={() => setShowBlockedModal(false)}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 320 }}>
              {blockedUsers.length === 0 ? (
                <Text style={{ color: theme.textMuted, paddingVertical: 14 }}>You haven’t blocked anyone.</Text>
              ) : (
                blockedUsers.map((b) => (
                  <View key={b.user_id} style={[styles.convRow, { borderColor: theme.border, marginBottom: 8 }]}>
                    <Text style={{ color: theme.text, fontWeight: '800', flex: 1 }}>{b.name}</Text>
                    <TouchableOpacity
                      style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                      onPress={async () => {
                        await forumsDmApi.unblockUser(b.user_id);
                        setBlockedUsers((prev) => prev.filter((x) => x.user_id !== b.user_id));
                        void loadThreadsAndRequests();
                      }}
                    >
                      <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Unblock</Text>
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 50, paddingBottom: 110, maxWidth: 620, width: '100%', alignSelf: 'center' },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  blockedBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  segRow: { flexDirection: 'row', gap: 6, marginBottom: 14 },
  segBtn: { flex: 1, paddingVertical: 9, borderRadius: 12, borderWidth: 1.2, alignItems: 'center' },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, marginBottom: 14 },
  secTitle: { fontSize: 10.5, fontWeight: '900', letterSpacing: 1.1 },
  avatar: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  convRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13, borderRadius: 18, borderWidth: 1 },
  reqCard: { padding: 14, borderRadius: 18, borderWidth: 1 },
  unread: { backgroundColor: '#0284C7', minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  memberCard: { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1 },
  bubble: { maxWidth: '80%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, paddingBottom: 22, borderTopWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'center', padding: 18 },
  modalCard: { borderRadius: 22, padding: 18, borderWidth: 1, maxWidth: 460, width: '100%', alignSelf: 'center' },
  btn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
});
