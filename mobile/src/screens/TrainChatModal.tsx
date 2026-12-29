import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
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
import { apiRequest, formatCollegeTime, getAccessToken, getWsBaseUrl } from '../api/client';
import { PaperAeroplaneFlight, TrainCarriageBackdrop } from '../components/art/TrainCarriageArt';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  forumMeta: any | null;
  clubMembers: any[];
  onClose: () => void;
}

export const TrainChatModal: React.FC<Props> = ({ forumMeta, clubMembers, onClose }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const forumId = forumMeta?.id || null;

  const [messages, setMessages] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [draft, setDraft] = useState('');
  const [planeTick, setPlaneTick] = useState(0);
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [reportBanner, setReportBanner] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const loadMessages = useCallback(async () => {
    if (!forumId) return;
    try {
      const msgs = await apiRequest<any[]>(`/forums/${forumId}/messages`);
      setMessages((Array.isArray(msgs) ? msgs : []).map((m) => ({ ...m, delivery: 'delivered' })));
      setRevokedReason(null);
      apiRequest(`/forums/${forumId}/read`, { method: 'POST' }).catch(() => {});
    } catch (e: any) {
      setRevokedReason(e.message || 'Access unavailable');
    }
  }, [forumId]);

  useEffect(() => {
    if (!forumId) return;
    loadMessages();

    let active = true;
    (async () => {
      const tok = await getAccessToken();
      if (!tok || !active) return;
      try {
        const ws = new WebSocket(`${getWsBaseUrl()}/ws/forums/${forumId}?token=${encodeURIComponent(tok)}`);
        wsRef.current = ws;
        ws.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data);
            if (payload.type === 'access_revoked') {
              setRevokedReason(payload.reason || 'You were removed from this forum.');
              ws.close();
            } else if (payload.id && payload.body) {
              setMessages((prev) => {
                if (prev.some((m) => m.id === payload.id)) return prev;
                return [...prev, { ...payload, delivery: 'delivered' }];
              });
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
  }, [forumId, loadMessages]);

  const sendMessage = async (retryMsg?: any) => {
    if (!forumId) return;
    const text = retryMsg ? retryMsg.body : draft.trim();
    if (!text) return;
    const clientId = retryMsg ? retryMsg.client_msg_id : `cm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (!retryMsg) {
      setDraft('');
      setMessages((prev) => [
        ...prev,
        {
          id: clientId,
          client_msg_id: clientId,
          sender_user_id: user?.id,
          sender_name: user?.name,
          body: text,
          created_at: new Date().toISOString(),
          delivery: 'sending',
        },
      ]);
      setPlaneTick((t) => t + 1);
    }

    try {
      const saved = await apiRequest<any>(`/forums/${forumId}/messages`, {
        method: 'POST',
        body: { body: text, client_msg_id: clientId },
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.client_msg_id === clientId || m.id === clientId
            ? { ...saved, client_msg_id: clientId, delivery: 'delivered' }
            : m
        )
      );
    } catch (e: any) {
      setReportBanner(e.message);
      setMessages((prev) =>
        prev.map((m) => (m.client_msg_id === clientId ? { ...m, delivery: 'failed' } : m))
      );
    }
  };

  if (!forumId) return null;

  return (
    <Modal visible={Boolean(forumId)} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ flex: 1 }}>
          <TrainCarriageBackdrop isDark={theme.isDark} />
          <View style={[styles.header, { backgroundColor: theme.isDark ? 'rgba(11,17,32,0.92)' : 'rgba(255,252,245,0.94)', borderBottomColor: theme.border }]}>
            <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
              <Ionicons name="arrow-back" size={22} color={theme.text} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 10, fontWeight: '900', color: '#F59E0B', letterSpacing: 1 }}>
                {(forumMeta?.visibility || 'forum').replace('_', ' ').toUpperCase()}
              </Text>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }} numberOfLines={1}>
                {forumMeta?.name || 'Forum'}
              </Text>
            </View>
            <TouchableOpacity
              onPress={async () => {
                setShowSettings(true);
                try {
                  const list = await apiRequest<any[]>(`/forums/${forumId}/members`);
                  setMembers(Array.isArray(list) ? list : []);
                } catch {}
              }}
              style={{ padding: 6 }}
            >
              <Ionicons name="people-outline" size={22} color={theme.text} />
            </TouchableOpacity>
          </View>

          {reportBanner ? (
            <View style={styles.banner}>
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>{reportBanner}</Text>
            </View>
          ) : null}

          {revokedReason ? (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 }}>
              <Ionicons name="lock-closed" size={38} color="#F59E0B" />
              <Text style={{ color: theme.text, fontWeight: '900', fontSize: 17, marginTop: 10 }}>Access Unavailable</Text>
              <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 6 }}>{revokedReason}</Text>
            </View>
          ) : (
            <>
              <FlatList
                data={messages}
                keyExtractor={(item) => item.id}
                contentContainerStyle={{ padding: 14, gap: 8, paddingBottom: 20 }}
                renderItem={({ item }) => {
                  const mine = item.sender_user_id === user?.id;
                  return (
                    <View
                      style={[
                        styles.bubble,
                        mine
                          ? { alignSelf: 'flex-end', backgroundColor: theme.primary }
                          : { alignSelf: 'flex-start', backgroundColor: theme.cardGlass, borderColor: theme.border, borderWidth: 1 },
                      ]}
                    >
                      {!mine && (
                        <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, marginBottom: 2 }}>
                          {item.sender_name || 'Member'}
                        </Text>
                      )}
                      <Text style={{ color: mine ? '#FFF' : theme.text, fontSize: 14 }}>{item.body}</Text>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 4 }}>
                        <Text style={{ fontSize: 10, color: mine ? 'rgba(255,255,255,0.8)' : theme.textMuted }}>
                          {formatCollegeTime(item.created_at, user?.college_timezone, 'time')}
                        </Text>
                        {mine && item.delivery === 'failed' && (
                          <TouchableOpacity onPress={() => sendMessage(item)}>
                            <Text style={{ color: '#FEF08A', fontSize: 10.5, fontWeight: '900' }}>Retry</Text>
                          </TouchableOpacity>
                        )}
                        {!mine && (
                          <TouchableOpacity
                            onPress={async () => {
                              try {
                                await apiRequest('/reports/message', {
                                  method: 'POST',
                                  body: { message_id: item.id, reason: 'Inappropriate message' },
                                });
                                setReportBanner('Message reported with snapshot to CampusLine Founders.');
                              } catch (e: any) {
                                setReportBanner(e.message);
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

              <PaperAeroplaneFlight launchKey={planeTick} />

              <View style={[styles.composer, { backgroundColor: theme.isDark ? 'rgba(11,17,32,0.95)' : 'rgba(255,252,245,0.96)', borderTopColor: theme.border }]}>
                <TextInput
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="Write a message on the carriage..."
                  placeholderTextColor={theme.textMuted}
                  onSubmitEditing={() => sendMessage()}
                  style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
                />
                <TouchableOpacity onPress={() => sendMessage()} style={[styles.sendBtn, { backgroundColor: theme.primary }]}>
                  <Ionicons name="paper-plane" size={18} color="#FFF" />
                </TouchableOpacity>
              </View>
            </>
          )}

          {/* Members & Admin Modal */}
          <Modal visible={showSettings} transparent animationType="slide" onRequestClose={() => setShowSettings(false)}>
            <View style={styles.modalBackdrop}>
              <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>
                    Forum Members ({members.length})
                  </Text>
                  <TouchableOpacity onPress={() => setShowSettings(false)}>
                    <Ionicons name="close" size={22} color={theme.textMuted} />
                  </TouchableOpacity>
                </View>
                <ScrollView style={{ maxHeight: 340 }}>
                  {members.map((m) => (
                    <View key={m.user_id} style={[styles.memberRow, { borderBottomColor: theme.border }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontWeight: '800', color: theme.text }}>{m.name}</Text>
                        <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{m.role}</Text>
                      </View>
                      {forumMeta?.is_admin && m.user_id !== user?.id && (
                        <TouchableOpacity
                          onPress={async () => {
                            await apiRequest(`/forums/${forumId}/members/${m.user_id}`, { method: 'DELETE' });
                            setMembers((prev) => prev.filter((x) => x.user_id !== m.user_id));
                          }}
                          style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#DC2626' }}
                        >
                          <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '800' }}>Remove</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ))}
                  {forumMeta?.is_admin && clubMembers.length > 0 && (
                    <View style={{ marginTop: 12, gap: 6 }}>
                      <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent }}>INVITE CLUB MEMBER</Text>
                      {clubMembers
                        .filter((cm) => !members.some((m) => m.user_id === cm.user_id))
                        .slice(0, 10)
                        .map((cm) => (
                          <TouchableOpacity
                            key={cm.user_id}
                            style={[styles.memberRow, { borderBottomColor: theme.border }]}
                            onPress={async () => {
                              try {
                                await apiRequest(`/forums/${forumId}/invitations`, {
                                  method: 'POST',
                                  body: { target_user_id: cm.user_id, ttl_hours: 72 },
                                });
                                setReportBanner(`Invitation sent to ${cm.user_name || cm.user_email}.`);
                                setShowSettings(false);
                              } catch (e: any) {
                                setReportBanner(e.message);
                              }
                            }}
                          >
                            <Text style={{ color: theme.text, fontWeight: '700', flex: 1 }}>
                              {cm.user_name || cm.user_email}
                            </Text>
                            <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 12 }}>Invite</Text>
                          </TouchableOpacity>
                        ))}
                    </View>
                  )}
                </ScrollView>
              </View>
            </View>
          </Modal>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 48, paddingBottom: 12, paddingHorizontal: 14, borderBottomWidth: 1 },
  banner: { backgroundColor: '#D97706', paddingHorizontal: 14, paddingVertical: 8 },
  bubble: { maxWidth: '82%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 9 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderTopWidth: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'center', padding: 20 },
  modalCard: { borderRadius: 22, padding: 18, borderWidth: 1, maxWidth: 460, width: '100%', alignSelf: 'center' },
  memberRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1 },
});
