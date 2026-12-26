import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

interface ChatMsg {
  id: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  created_at: string;
}

/** Real-time WebSocket + REST forum chat styled as Editorial Newspaper dispatches. */
export default function ForumChatScreen() {
  const { forumId, title } = useLocalSearchParams<{ forumId: string; title?: string }>();
  const { user, accessToken } = useAuth();
  const t = useDestination('forums');

  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const planeAnim = useRef(new Animated.Value(0)).current;
  const listRef = useRef<FlatList<ChatMsg>>(null);
  const pendingClientIdRef = useRef<string | null>(null);

  const loadMessages = useCallback(async () => {
    if (!accessToken || !forumId) return;
    try {
      const rows = await apiRequest<ChatMsg[]>(`/forums/${forumId}/messages`, { token: accessToken });
      setMessages(rows);
      void apiRequest(`/forums/${forumId}/read`, { method: 'POST', token: accessToken }).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load messages.');
    }
  }, [accessToken, forumId]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    if (!accessToken || !forumId || typeof WebSocket === 'undefined') return;
    const wsUrl = `${API_BASE_URL.replace(/^http/, 'ws')}/ws/forums/${forumId}?token=${encodeURIComponent(accessToken)}`;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => setWsConnected(false);
      ws.onerror = () => setWsConnected(false);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as ChatMsg;
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        } catch {
          // ignore malformed payload
        }
      };
    } catch {
      setWsConnected(false);
    }
    return () => {
      try {
        ws?.close();
      } catch {
        // ignore close error
      }
    };
  }, [accessToken, forumId]);

  const firePlane = () => {
    planeAnim.setValue(0);
    Animated.timing(planeAnim, {
      toValue: 1,
      duration: 520,
      useNativeDriver: true,
    }).start(() => planeAnim.setValue(0));
  };

  const sendMessage = async () => {
    const body = draft.trim();
    if (!accessToken || !forumId || !body || sending) return;
    setSending(true);
    setError(null);
    const clientMsgId = pendingClientIdRef.current || `cl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    pendingClientIdRef.current = clientMsgId;
    try {
      const sent = await apiRequest<ChatMsg>(`/forums/${forumId}/messages`, {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ body, client_msg_id: clientMsgId }),
      });
      pendingClientIdRef.current = null;
      setDraft('');
      firePlane();
      setMessages((prev) => (prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]));
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message failed. Tap send to retry safely.');
    } finally {
      setSending(false);
    }
  };

  const blockUser = async (targetUserId: string, name: string) => {
    if (!accessToken || targetUserId === user?.id) return;
    try {
      await apiRequest(`/social/blocks/${targetUserId}`, { method: 'POST', token: accessToken });
      setMessages((prev) => prev.filter((m) => m.sender_user_id !== targetUserId));
      setFeedback(`Blocked ${name}. Their messages are now hidden.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not block user.');
    }
  };

  const reportMessage = async (msgId: string, senderUserId: string, name: string) => {
    if (!accessToken || senderUserId === user?.id) return;
    try {
      await apiRequest('/reports/message', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ message_id: msgId, reason: 'Inappropriate forum message' }),
      });
      setFeedback(`Reported message from ${name} (snapshot sent to founders).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report.');
    }
  };

  const planeTx = planeAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 72] });
  const planeTy = planeAnim.interpolate({ inputRange: [0, 1], outputRange: [0, -48] });
  const planeOpacity = planeAnim.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 1, 0] });

  return (
    <DestinationScreen theme="forums" scroll={false} edges={['left', 'right', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.topBar, { borderColor: t.border, borderBottomColor: t.accent, backgroundColor: t.surface }]}>
          <Text style={{ color: t.text, fontWeight: '900', fontSize: 16, flex: 1, fontFamily: SERIF_FONT }} numberOfLines={1}>
            {title || 'Forum Dispatch'}
          </Text>
          <DestBadge theme="forums" label={wsConnected ? 'Live Wire' : 'Sync'} tone={wsConnected ? 'success' : 'secondary'} />
        </View>

        {error ? <DestBanner theme="forums" tone="error" text={error} /> : null}
        {feedback ? <DestBanner theme="forums" tone="success" text={feedback} /> : null}

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={{ color: t.textMuted, textAlign: 'center', paddingVertical: 24, fontStyle: 'italic' }}>
              No dispatches yet. Launch the first paper plane!
            </Text>
          }
          renderItem={({ item }) => {
            const mine = item.sender_user_id === user?.id;
            return (
              <View
                style={[
                  styles.bubble,
                  mine
                    ? [styles.mine, { backgroundColor: t.accent }]
                    : [styles.theirs, { backgroundColor: t.surface, borderColor: t.border, borderLeftColor: t.accentSecondary }],
                ]}
              >
                {!mine ? (
                  <Text style={{ color: t.accent, fontSize: 11, fontWeight: '900', fontFamily: SERIF_FONT }}>
                    {item.sender_name}
                  </Text>
                ) : null}
                <Text style={{ color: mine ? t.onAccent : t.text, fontSize: 14.5, lineHeight: 20 }}>
                  {item.body}
                </Text>
                {!mine ? (
                  <View style={styles.msgActions}>
                    <Pressable onPress={() => void reportMessage(item.id, item.sender_user_id, item.sender_name)}>
                      <Text style={{ color: t.accent, fontSize: 10.5, fontWeight: '800' }}>Report</Text>
                    </Pressable>
                    <Pressable onPress={() => void blockUser(item.sender_user_id, item.sender_name)}>
                      <Text style={{ color: t.danger, fontSize: 10.5, fontWeight: '800' }}>Block</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          }}
        />

        <View style={[styles.composer, { backgroundColor: t.surface, borderColor: t.border }]}>
          <TextInput
            value={draft}
            onChangeText={(txt) => {
              setDraft(txt);
              pendingClientIdRef.current = null;
            }}
            placeholder="Write a dispatch..."
            placeholderTextColor={t.textMuted}
            style={[styles.input, { backgroundColor: t.surfaceAlt, color: t.text, borderColor: t.border }]}
          />
          <View style={styles.sendWrap}>
            <View pointerEvents="none" style={styles.planeWrap}>
              <Animated.Text
                style={[
                  styles.plane,
                  { color: t.accent, opacity: planeOpacity, transform: [{ translateX: planeTx }, { translateY: planeTy }, { rotate: '-20deg' }] },
                ]}
              >
                ✈
              </Animated.Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send message"
              onPress={() => void sendMessage()}
              disabled={sending || !draft.trim()}
              style={[
                styles.sendBtn,
                { backgroundColor: t.accent, opacity: sending || !draft.trim() ? 0.5 : 1 },
              ]}
            >
              <Text style={{ color: t.onAccent, fontSize: 17, fontWeight: '900' }}>✈</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 6, borderWidth: 1, borderBottomWidth: 2.5, gap: 8 },
  list: { paddingVertical: 10, gap: 8 },
  bubble: { maxWidth: '84%', borderRadius: 8, paddingHorizontal: 13, paddingVertical: 9, gap: 3 },
  mine: { alignSelf: 'flex-end', borderBottomRightRadius: 2 },
  theirs: { alignSelf: 'flex-start', borderWidth: 1, borderLeftWidth: 3.5, borderBottomLeftRadius: 2 },
  msgActions: { flexDirection: 'row', gap: 12, marginTop: 2 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, borderRadius: 8, borderWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  sendWrap: { position: 'relative' },
  planeWrap: { position: 'absolute', top: 4, left: 10, zIndex: 10 },
  plane: { fontSize: 22 },
  sendBtn: { width: 44, height: 42, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
});
