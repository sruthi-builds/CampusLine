import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  eventId: string | null;
  onClose: () => void;
  onViewProfile: (userId: string) => void;
}

export const TeammatesModal: React.FC<Props> = ({ eventId, onClose, onViewProfile }) => {
  const { theme } = useTheme();
  const { user } = useAuth();

  const [posts, setPosts] = useState<any[]>([]);
  const [incoming, setIncoming] = useState<any[]>([]);
  const [outgoing, setOutgoing] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [title, setTitle] = useState('');
  const [lookingFor, setLookingFor] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    try {
      const [allPosts, reqs] = await Promise.all([
        apiRequest<any[]>('/teammates'),
        apiRequest<any>('/teammates/requests').catch(() => ({ incoming: [], outgoing: [] })),
      ]);
      const list = Array.isArray(allPosts) ? allPosts : [];
      setPosts(list.filter((p) => !p.event_id || p.event_id === eventId));
      setIncoming(Array.isArray(reqs?.incoming) ? reqs.incoming : []);
      setOutgoing(Array.isArray(reqs?.outgoing) ? reqs.outgoing : []);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    if (eventId) {
      setMsg(null);
      load();
    }
  }, [eventId, load]);

  if (!eventId) return null;

  return (
    <Modal visible={Boolean(eventId)} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: '#7C3AED', letterSpacing: 1.2 }}>STUDENTS ONLY</Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Look for Teammates</Text>
          </View>
        </View>

        {loading ? (
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
            <ActivityIndicator size="large" color="#7C3AED" />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.body}>
            {msg && (
              <View style={{ backgroundColor: theme.primarySoft, padding: 10, borderRadius: 12 }}>
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12.5 }}>{msg}</Text>
              </View>
            )}

            <View style={[styles.card, { backgroundColor: theme.card, borderColor: '#7C3AED', borderWidth: 1.5, gap: 8 }]}>
              <Text style={{ fontSize: 11, fontWeight: '900', color: '#7C3AED', letterSpacing: 1 }}>
                POST A TEAMMATE LISTING
              </Text>
              <TextInput value={title} onChangeText={setTitle} placeholder="Listing title (e.g. Need UI/UX + Backend)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={lookingFor} onChangeText={setLookingFor} placeholder="What roles are you looking for?" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={skillsText} onChangeText={setSkillsText} placeholder="Skills (comma-separated)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: '#7C3AED' }]}
                onPress={async () => {
                  if (!title.trim() || !lookingFor.trim()) return;
                  try {
                    await apiRequest('/teammates', {
                      method: 'POST',
                      body: {
                        event_id: eventId,
                        title: title.trim(),
                        looking_for: lookingFor.trim(),
                        skills: skillsText.split(',').map((s) => s.trim()).filter(Boolean),
                      },
                    });
                    setTitle('');
                    setLookingFor('');
                    setSkillsText('');
                    setMsg('Your teammate post is live!');
                    load();
                  } catch (e: any) {
                    setMsg(e.message);
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '800' }}>Publish Listing</Text>
              </TouchableOpacity>
            </View>

            {incoming.length > 0 && (
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.accent, gap: 8 }]}>
                <Text style={{ fontWeight: '900', color: theme.accent, fontSize: 13 }}>INCOMING REQUESTS</Text>
                {incoming.map((r) => (
                  <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '800', color: theme.text }}>{r.requester_name}</Text>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted }}>{r.post_title} · {r.status}</Text>
                    </View>
                    {r.status === 'pending' && (
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                          onPress={async () => {
                            await apiRequest(`/teammates/requests/${r.id}/decision`, {
                              method: 'POST',
                              body: { decision: 'accepted' },
                            });
                            load();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Accept</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: '#DC2626' }]}
                          onPress={async () => {
                            await apiRequest(`/teammates/requests/${r.id}/decision`, {
                              method: 'POST',
                              body: { decision: 'declined' },
                            });
                            load();
                          }}
                        >
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11 }}>Decline</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                ))}
              </View>
            )}

            <Text style={{ fontSize: 11, fontWeight: '900', color: theme.textMuted, letterSpacing: 1 }}>
              OPEN LISTINGS ({posts.length})
            </Text>
            {posts.map((p) => {
              const isMine = p.user_id === user?.id;
              const alreadySent = outgoing.some((o) => o.post_id === p.id);
              return (
                <View key={p.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <TouchableOpacity onPress={() => onViewProfile(p.user_id)}>
                      <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>{p.title}</Text>
                      <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '700' }}>by {p.author_name}</Text>
                    </TouchableOpacity>
                    {isMine ? (
                      <TouchableOpacity
                        style={[styles.miniBtn, { backgroundColor: '#64748B' }]}
                        onPress={async () => {
                          await apiRequest(`/teammates/${p.id}/close`, { method: 'PATCH' });
                          load();
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Close</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        disabled={alreadySent}
                        style={[styles.miniBtn, { backgroundColor: alreadySent ? theme.border : '#7C3AED' }]}
                        onPress={async () => {
                          try {
                            await apiRequest(`/teammates/${p.id}/requests`, {
                              method: 'POST',
                              body: { note: 'Interested in teaming up!' },
                            });
                            setMsg(`Sent request to ${p.author_name}.`);
                            load();
                          } catch (e: any) {
                            setMsg(e.message);
                          }
                        }}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>
                          {alreadySent ? 'Sent' : 'Request'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted }}>{p.looking_for}</Text>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  body: { padding: 16, gap: 12, maxWidth: 620, width: '100%', alignSelf: 'center', paddingBottom: 44 },
  card: { borderRadius: 18, padding: 15, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  primaryBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
});
