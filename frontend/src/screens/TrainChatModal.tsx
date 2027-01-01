import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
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
import type { DirectoryUserOut, ForumMemberOut, ForumMessageOut, ForumOut } from '../api/types';
import { ReconnectingWsClient, WsConnectionState } from '../api/wsClient';
import { PaperAeroplaneFlight, TrainCarriageBackdrop } from '../components/art/TrainCarriageArt';
import { useAuth } from '../context/AuthContext';
import { useGraphicsSettings } from '../context/GraphicsSettingsContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

interface UiForumMessage extends ForumMessageOut {
  client_msg_id?: string;
  delivery: 'sending' | 'delivered' | 'failed';
}

interface Props {
  forum: ForumOut | null;
  /** When launched from the Clubs departure board, share its single active 3D carriage backdrop (I1-D2). */
  renderOwnBackdrop?: boolean;
  onPlaneLaunch?: () => void;
  onClose: () => void;
}

/**
 * 3D Train Carriage Forum Chat (Backend V1 Native — I1-B11, I1-D2, I1-E6).
 * - Connects via ReconnectingWsClient to `/api/v1/ws/forums/{forum_id}` handling raw V1 frames.
 * - Uses `body` & `sender_user_id`, marks read via `POST /forums/{id}/read`.
 * - Launches PaperAeroplaneFlight STRICTLY on `POST` `201` confirmation (never on failure!).
 * - Replaces deprecated 410 shareable invite links with Targeted User Invitations.
 */
export const TrainChatModal: React.FC<Props> = ({
  forum,
  renderOwnBackdrop = true,
  onPlaneLaunch,
  onClose,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { soundEnabled, setSoundEnabled } = useGraphicsSettings();
  const insets = useSafeAreaInsets();
  const tz = getUserTimezone(user);

  const [keyboardVisible, setKeyboardVisible] = useState(false);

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

  const [messages, setMessages] = useState<UiForumMessage[]>([]);
  const [members, setMembers] = useState<ForumMemberOut[]>([]);
  const [draft, setDraft] = useState('');
  const [planeTick, setPlaneTick] = useState(0);
  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [reportBanner, setReportBanner] = useState<string | null>(null);

  // Targeted invitation directory picker
  const [inviteQuery, setInviteQuery] = useState('');
  const debouncedInviteQuery = useDebouncedValue(inviteQuery, 250);
  const [inviteResults, setInviteResults] = useState<DirectoryUserOut[]>([]);
  const dirCtrl = useLatestAsyncController();
  const wsRef = useRef<ReconnectingWsClient | null>(null);

  const forumId = forum?.id || null;

  const loadMessagesAndMembers = useCallback(async () => {
    if (!forumId) return;
    try {
      const msgs = await forumsDmApi.listForumMessages(forumId);
      setMessages(msgs.map((m) => ({ ...m, delivery: 'delivered' })));
      setRevokedReason(null);
      void forumsDmApi.markForumRead(forumId).catch(() => {});
      forumsDmApi
        .listForumMembers(forumId)
        .then(setMembers)
        .catch(() => {});
    } catch (e: any) {
      setRevokedReason(e.message || 'Access unavailable');
    }
  }, [forumId]);

  useEffect(() => {
    if (!forumId) return;
    setRevokedReason(null);
    setReportBanner(null);
    void loadMessagesAndMembers();

    const ws = new ReconnectingWsClient({
      path: `/ws/forums/${forumId}`,
      onStateChange: setWsState,
      onReconnect: () => {
        void loadMessagesAndMembers();
      },
      onRevoked: (_code, reason) => {
        setRevokedReason(reason || 'Your access to this forum was revoked.');
      },
      onMessage: (frame: any) => {
        // Backend V1 `/ws/forums/{id}` broadcasts raw message objects (no `type` envelope!)
        if (!frame || typeof frame.body !== 'string' || !frame.id) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === frame.id)) return prev;
          return [...prev, { ...frame, delivery: 'delivered' }];
        });
        void forumsDmApi.markForumRead(forumId).catch(() => {});
      },
    });
    wsRef.current = ws;
    ws.connect();

    return () => {
      ws.disconnect();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [forumId, loadMessagesAndMembers]);

  useEffect(() => {
    if (!showSettings || debouncedInviteQuery.trim().length < 2) {
      setInviteResults([]);
      return;
    }
    const { signal, isLatest } = dirCtrl.next();
    forumsDmApi
      .searchDirectory(debouncedInviteQuery, signal)
      .then((rows) => {
        if (isLatest()) setInviteResults(rows);
      })
      .catch(() => {});
  }, [showSettings, debouncedInviteQuery]);

  const sendMessage = async (retryMsg?: UiForumMessage) => {
    if (!forumId) return;
    const text = retryMsg ? retryMsg.body : draft.trim();
    if (!text) return;
    const clientId =
      retryMsg?.client_msg_id || `cm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (!retryMsg) {
      setDraft('');
      setMessages((prev) => [
        ...prev,
        {
          id: clientId,
          client_msg_id: clientId,
          sender_user_id: user?.id || '',
          sender_name: user?.name || 'You',
          body: text,
          created_at: new Date().toISOString(),
          delivery: 'sending',
        },
      ]);
    } else {
      setMessages((prev) =>
        prev.map((m) => (m.client_msg_id === clientId ? { ...m, delivery: 'sending' } : m))
      );
    }

    try {
      const saved = await forumsDmApi.postForumMessage(forumId, text, clientId);
      // Launch origami paper aeroplane STRICTLY after Backend V1 201 persistence!
      setPlaneTick((n) => n + 1);
      onPlaneLaunch?.();
      setMessages((prev) => {
        const replaced = prev.map((m) =>
          m.client_msg_id === clientId ? { ...saved, client_msg_id: clientId, delivery: 'delivered' as const } : m
        );
        // Dedupe if WS echo arrived simultaneously
        const seen = new Set<string>();
        return replaced.filter((m) => {
          if (seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
      });
    } catch {
      // Failed send -> NO plane launch, show Retry!
      setMessages((prev) =>
        prev.map((m) => (m.client_msg_id === clientId ? { ...m, delivery: 'failed' } : m))
      );
    }
  };

  const handleReportMessage = async (msg: UiForumMessage) => {
    try {
      await forumsDmApi.reportMessage(msg.id, 'Inappropriate forum message');
      setReportBanner('Reported this message to Founders for review.');
      setTimeout(() => setReportBanner(null), 3200);
    } catch (e: any) {
      setReportBanner(e.message || 'Could not report message.');
    }
  };

  if (!forum) return null;

  const canPost = forum.posting_policy === 'everyone' || forum.is_admin;

  const content = (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {renderOwnBackdrop && (
        <TrainCarriageBackdrop
          isDark={theme.isDark}
          planeLaunchKey={planeTick}
          forumVisibility={forum.visibility}
        />
      )}

      {/* Train Carriage Header */}
      <View
        style={[
          styles.header,
          { backgroundColor: theme.isDark ? 'rgba(11,17,32,0.92)' : 'rgba(92,58,33,0.92)' },
        ]}
      >
        <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
          <Ionicons name="arrow-back" size={22} color="#FEF3C7" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#FDE68A', fontSize: 10, fontWeight: '900', letterSpacing: 1.2 }}>
            CARRIAGE · {forum.forum_type.replace(/_/g, ' ').toUpperCase()} · {wsState === 'connected' ? 'LIVE' : wsState.toUpperCase()}
          </Text>
          <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '900' }} numberOfLines={1}>
            {forum.name}
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => setSoundEnabled(!soundEnabled)}
          style={{ padding: 6 }}
          accessibilityLabel={soundEnabled ? 'Mute spatial railway audio' : 'Enable spatial railway audio'}
        >
          <Ionicons name={soundEnabled ? 'volume-high' : 'volume-mute-outline'} size={20} color={soundEnabled ? '#FBBF24' : '#CBD5E1'} />
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setShowSettings(true)} style={{ padding: 6 }}>
          <Ionicons name="people-outline" size={22} color="#FDE68A" />
        </TouchableOpacity>
      </View>

      {reportBanner && (
        <View style={{ backgroundColor: '#059669', padding: 8, alignItems: 'center' }}>
          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>{reportBanner}</Text>
        </View>
      )}

      {revokedReason ? (
        <View style={styles.revokedBox}>
          <Ionicons name="lock-closed" size={40} color="#F87171" />
          <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 17, marginTop: 10 }}>Access Unavailable</Text>
          <Text style={{ color: '#CBD5E1', textAlign: 'center', marginTop: 4 }}>{revokedReason}</Text>
        </View>
      ) : (
        <>
          <FlatList
            data={messages}
            keyExtractor={(m) => m.id || m.client_msg_id || String(Math.random())}
            contentContainerStyle={{ padding: 14, paddingBottom: 24, gap: 10 }}
            ListEmptyComponent={
              <Text style={{ color: '#CBD5E1', textAlign: 'center', marginTop: 28, fontWeight: '700' }}>
                No messages in this carriage yet. Say hello!
              </Text>
            }
            renderItem={({ item }) => {
              const mine = item.sender_user_id === user?.id;
              return (
                <View style={[styles.bubbleWrap, mine ? styles.bubbleMine : styles.bubbleOther]}>
                  <View
                    style={[
                      styles.bubble,
                      {
                        backgroundColor: mine
                          ? theme.isDark
                            ? '#0369A1'
                            : '#0284C7'
                          : theme.isDark
                            ? 'rgba(15,23,48,0.92)'
                            : 'rgba(255,253,248,0.95)',
                        borderColor: mine ? 'transparent' : theme.border,
                      },
                    ]}
                  >
                    {!mine && (
                      <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, marginBottom: 2 }}>
                        {item.sender_name}
                      </Text>
                    )}
                    <Text style={{ color: mine ? '#FFF' : theme.text, fontSize: 14, lineHeight: 20 }}>
                      {item.body}
                    </Text>
                    <View style={styles.bubbleMeta}>
                      <Text style={{ fontSize: 10, color: mine ? '#BAE6FD' : theme.textMuted }}>
                        {formatCollegeTime(item.created_at, tz, 'time')}
                      </Text>
                      {mine && (
                        <Text
                          style={{
                            fontSize: 10,
                            fontWeight: '800',
                            color: item.delivery === 'failed' ? '#FCA5A5' : '#BAE6FD',
                          }}
                        >
                          {item.delivery === 'sending' ? '⏳' : item.delivery === 'failed' ? 'Failed' : '✓✓'}
                        </Text>
                      )}
                      {!mine && (
                        <TouchableOpacity onPress={() => void handleReportMessage(item)}>
                          <Ionicons name="flag-outline" size={12} color={theme.textMuted} />
                        </TouchableOpacity>
                      )}
                    </View>
                    {item.delivery === 'failed' && (
                      <TouchableOpacity onPress={() => void sendMessage(item)} style={styles.retryBtn}>
                        <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 11 }}>Tap to Retry</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            }}
          />

          <PaperAeroplaneFlight launchKey={planeTick} />

          {canPost ? (
            <View
              style={[
                styles.composer,
                {
                  backgroundColor: theme.bgElevated,
                  borderTopColor: theme.border,
                  paddingBottom:
                    keyboardVisible && Platform.OS !== 'web'
                      ? 10
                      : !renderOwnBackdrop
                        ? Math.max(insets.bottom, Platform.OS === 'ios' ? 14 : 12) + 74
                        : Math.max(insets.bottom + 8, 20),
                },
              ]}
            >
              <TextInput
                value={draft}
                onChangeText={setDraft}
                placeholder="Write a message on the express..."
                placeholderTextColor={theme.textMuted}
                returnKeyType="send"
                blurOnSubmit={false}
                style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
                onSubmitEditing={() => void sendMessage()}
              />
              <TouchableOpacity onPress={() => void sendMessage()} style={styles.sendBtn}>
                <Ionicons name="paper-plane" size={18} color="#FFF" />
              </TouchableOpacity>
            </View>
          ) : (
            <View
              style={[
                styles.composer,
                {
                  backgroundColor: theme.bgElevated,
                  justifyContent: 'center',
                  paddingBottom:
                    !renderOwnBackdrop
                      ? Math.max(insets.bottom, Platform.OS === 'ios' ? 14 : 12) + 74
                      : Math.max(insets.bottom + 8, 20),
                },
              ]}
            >
              <Text style={{ color: theme.textMuted, fontWeight: '700', fontSize: 12.5 }}>
                Only forum admins can post in this carriage (read-only).
              </Text>
            </View>
          )}
        </>
      )}

      {/* Forum Members & Targeted User Invitations (replaces removed 410 invite links) */}
      <Modal visible={showSettings} transparent animationType="slide" onRequestClose={() => setShowSettings(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 }}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>
                Forum Members ({members.length})
              </Text>
              <TouchableOpacity onPress={() => setShowSettings(false)}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 420 }} keyboardShouldPersistTaps="handled">
              {forum.is_admin && (
                <View style={{ marginBottom: 14, gap: 6 }}>
                  <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>
                    Invite College Member (Targeted Invitation)
                  </Text>
                  <TextInput
                    value={inviteQuery}
                    onChangeText={setInviteQuery}
                    placeholder="Search member name or email..."
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { borderRadius: 12, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                  />
                  {inviteResults.map((u) => (
                    <View key={u.id} style={styles.memberRow}>
                      <Text style={{ color: theme.text, flex: 1, fontSize: 12.5 }}>
                        {u.name} ({u.role})
                      </Text>
                      <TouchableOpacity
                        onPress={async () => {
                          try {
                            await forumsDmApi.sendForumInvitation(forum.id, { target_user_id: u.id });
                            setInviteQuery('');
                            setInviteResults([]);
                            setReportBanner(`Sent forum invitation to ${u.name}.`);
                          } catch (e: any) {
                            setReportBanner(e.message);
                          }
                        }}
                      >
                        <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Send Invite</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}

              <Text style={{ fontWeight: '800', color: theme.text, marginBottom: 6 }}>Members</Text>
              {members.map((m) => (
                <View key={m.user_id} style={styles.memberRow}>
                  <Text style={{ color: theme.text, flex: 1, fontSize: 13 }}>
                    {m.name} {m.role === 'admin' ? '★ Admin' : ''}
                  </Text>
                  {forum.is_admin && m.user_id !== user?.id && (
                    <TouchableOpacity
                      onPress={async () => {
                        try {
                          await forumsDmApi.removeForumMember(forum.id, m.user_id);
                          await loadMessagesAndMembers();
                        } catch (e: any) {
                          setReportBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#DC2626', fontWeight: '800', fontSize: 12 }}>Remove</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );

  if (!renderOwnBackdrop) {
    return <View style={StyleSheet.absoluteFill}>{content}</View>;
  }

  return (
    <Modal visible={Boolean(forum)} animationType="slide" onRequestClose={onClose}>
      {content}
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 14 },
  revokedBox: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28 },
  bubbleWrap: { flexDirection: 'row' },
  bubbleMine: { justifyContent: 'flex-end' },
  bubbleOther: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '80%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1 },
  bubbleMeta: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 4 },
  retryBtn: { marginTop: 6, backgroundColor: '#DC2626', paddingVertical: 5, paddingHorizontal: 10, borderRadius: 8, alignSelf: 'flex-end' },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, paddingBottom: 20, borderTopWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10, fontSize: 14 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'center', padding: 18 },
  modalCard: { borderRadius: 22, padding: 18, borderWidth: 1, maxWidth: 480, width: '100%', alignSelf: 'center' },
  memberRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(148,163,184,0.2)' },
});
