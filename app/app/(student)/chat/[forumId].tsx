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
import { Banner, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface ChatMsg {
  id: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  created_at: string;
}

/** Real-time WebSocket + REST forum chat with paper-aeroplane send animation and retry dedup. */
export default function ForumChatScreen() {
  const { forumId, title } = useLocalSearchParams<{ forumId: string; title?: string }>();
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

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

  const reportUser = async (targetUserId: string, name: string) => {
    if (!accessToken || targetUserId === user?.id) return;
    try {
      await apiRequest('/reports', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({ target_user_id: targetUserId, reason: 'Inappropriate forum message' }),
      });
      setFeedback(`Reported ${name} to founders.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report.');
    }
  };

  const planeTx = planeAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 72] });
  const planeTy = planeAnim.interpolate({ inputRange: [0, 1], outputRange: [0, -48] });
  const planeOpacity = planeAnim.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 1, 0] });

  return (
    <Screen scroll={false} edges={['left', 'right', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.topBar, { borderColor: palette.border, backgroundColor: palette.surface }]}>
          <Text style={{ color: palette.text, fontWeight: '800', flex: 1 }} numberOfLines={1}>
            {title || 'Forum Chat'}
          </Text>
          <Text style={{ color: wsConnected ? palette.success : palette.warning, fontSize: 11.5, fontWeight: '700' }}>
            {wsConnected ? '● LIVE' : '○ SYNC'}
          </Text>
        </View>

        {error ? <Banner tone="error" text={error} /> : null}
        {feedback ? <Banner tone="success" text={feedback} /> : null}

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={{ color: palette.textMuted, textAlign: 'center', paddingVertical: 24 }}>
              No messages yet. Launch the first paper plane!
            </Text>
          }
          renderItem={({ item }) => {
            const mine = item.sender_user_id === user?.id;
            return (
              <View
                style={[
                  styles.bubble,
                  mine
                    ? [styles.mine, { backgroundColor: palette.primary }]
                    : [styles.theirs, { backgroundColor: palette.surface, borderColor: palette.border }],
                ]}
              >
                {!mine ? (
                  <Text style={{ color: palette.primary, fontSize: 11, fontWeight: '800' }}>{item.sender_name}</Text>
                ) : null}
                <Text style={{ color: mine ? palette.primaryText : palette.text, fontSize: 14.5, lineHeight: 20 }}>
                  {item.body}
                </Text>
                {!mine ? (
                  <View style={styles.msgActions}>
                    <Pressable onPress={() => void reportUser(item.sender_user_id, item.sender_name)}>
                      <Text style={{ color: palette.warning, fontSize: 10.5, fontWeight: '700' }}>Report</Text>
                    </Pressable>
                    <Pressable onPress={() => void blockUser(item.sender_user_id, item.sender_name)}>
                      <Text style={{ color: palette.danger, fontSize: 10.5, fontWeight: '700' }}>Block</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          }}
        />

        <View style={[styles.composer, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <TextInput
            value={draft}
            onChangeText={(t) => {
              setDraft(t);
              pendingClientIdRef.current = null;
            }}
            placeholder="Write a message..."
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { backgroundColor: palette.surfaceAlt, color: palette.text, borderColor: palette.border }]}
          />
          <View style={styles.sendWrap}>
            <View pointerEvents="none" style={styles.planeWrap}>
              <Animated.Text
                style={[
                  styles.plane,
                  { opacity: planeOpacity, transform: [{ translateX: planeTx }, { translateY: planeTy }, { rotate: '-20deg' }] },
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
                { backgroundColor: palette.primary, opacity: sending || !draft.trim() ? 0.55 : 1 },
              ]}
            >
              <Text style={{ color: palette.primaryText, fontSize: 17, fontWeight: '900' }}>✈</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 12, borderWidth: 1, gap: 8 },
  list: { paddingVertical: 10, gap: 8 },
  bubble: { maxWidth: '82%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 9, gap: 3 },
  mine: { alignSelf: 'flex-end', borderBottomRightRadius: 4 },
  theirs: { alignSelf: 'flex-start', borderWidth: 1, borderBottomLeftRadius: 4 },
  msgActions: { flexDirection: 'row', gap: 12, marginTop: 2 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, borderRadius: 14, borderWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  sendWrap: { position: 'relative' },
  planeWrap: { position: 'absolute', top: 4, left: 10, zIndex: 10 },
  plane: { fontSize: 22, color: '#38BDF8' },
  sendBtn: { width: 44, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
