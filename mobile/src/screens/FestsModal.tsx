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
import { apiRequest, formatCollegeTime, formatRupees } from '../api/client';
import { PaymentOrderPayload, RazorpayCheckoutModal } from '../components/RazorpayCheckoutModal';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  onClose: () => void;
  onOpenEvent: (eventId: string) => void;
}

export const FestsModal: React.FC<Props> = ({ visible, onClose, onOpenEvent }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = user?.college_timezone || 'Asia/Kolkata';

  const [fests, setFests] = useState<any[]>([]);
  const [selectedFest, setSelectedFest] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [checkoutOrder, setCheckoutOrder] = useState<PaymentOrderPayload | null>(null);
  const [pickedSubEvents, setPickedSubEvents] = useState<string[]>([]);

  // College Admin create fest (explicit dates!)
  const [showCreate, setShowCreate] = useState(false);
  const [festName, setFestName] = useState('');
  const [festDesc, setFestDesc] = useState('');
  const [startAt, setStartAt] = useState(() => new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16) + 'Z');
  const [endAt, setEndAt] = useState(() => new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 16) + 'Z');
  const [regCloseAt, setRegCloseAt] = useState(() => new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 16) + 'Z');
  const [odPerDay, setOdPerDay] = useState(true);

  const loadFests = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiRequest<any[]>('/fests');
      const arr = Array.isArray(list) ? list : [];
      setFests(arr);
      if (arr.length > 0) {
        setSelectedFest((prev: any) => arr.find((f) => f.id === prev?.id) || arr[0]);
      } else {
        setSelectedFest(null);
      }
    } catch {
      setFests([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) {
      setBanner(null);
      setPickedSubEvents([]);
      loadFests();
    }
  }, [visible, loadFests]);

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: '#7C3AED', letterSpacing: 1.2 }}>
              COLLEGE-WIDE FESTS & PASSES
            </Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Fests Hub</Text>
          </View>
          {user?.role === 'college_admin' && (
            <TouchableOpacity onPress={() => setShowCreate((v) => !v)} style={styles.addBtn}>
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>+ Fest</Text>
            </TouchableOpacity>
          )}
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          {banner && (
            <View style={{ backgroundColor: theme.primarySoft, padding: 12, borderRadius: 12 }}>
              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 13 }}>{banner}</Text>
            </View>
          )}

          {showCreate && user?.role === 'college_admin' && (
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: '#7C3AED', gap: 10 }]}>
              <Text style={{ fontWeight: '900', color: theme.text }}>Launch College-Wide Fest</Text>
              <TextInput value={festName} onChangeText={setFestName} placeholder="Fest Name" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={festDesc} onChangeText={setFestDesc} placeholder="Description" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={startAt} onChangeText={setStartAt} autoCapitalize="none" placeholder="Start ISO (UTC)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={endAt} onChangeText={setEndAt} autoCapitalize="none" placeholder="End ISO (UTC)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <TextInput value={regCloseAt} onChangeText={setRegCloseAt} autoCapitalize="none" placeholder="Registration Close ISO (UTC)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {([true, false] as const).map((flag) => (
                  <TouchableOpacity
                    key={String(flag)}
                    onPress={() => setOdPerDay(flag)}
                    style={[styles.chip, { backgroundColor: odPerDay === flag ? '#7C3AED' : theme.bgElevated, borderColor: theme.border }]}
                  >
                    <Text style={{ color: odPerDay === flag ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                      {flag ? 'OD: Per Day' : 'OD: Per Sub-Event'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: '#7C3AED' }]}
                onPress={async () => {
                  if (!festName.trim()) return;
                  try {
                    await apiRequest('/fests', {
                      method: 'POST',
                      body: {
                        name: festName.trim(),
                        description: festDesc.trim(),
                        start_at: new Date(startAt).toISOString(),
                        end_at: new Date(endAt).toISOString(),
                        reg_close_at: regCloseAt.trim() ? new Date(regCloseAt).toISOString() : null,
                        od_per_day: odPerDay,
                        is_paid: false,
                        pass_price_paise: 0,
                        is_published: true,
                      },
                    });
                    setFestName('');
                    setFestDesc('');
                    setShowCreate(false);
                    loadFests();
                  } catch (e: any) {
                    setBanner(e.message);
                  }
                }}
              >
                <Text style={{ color: '#FFF', fontWeight: '900' }}>Create Fest</Text>
              </TouchableOpacity>
            </View>
          )}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {fests.map((f) => (
              <TouchableOpacity
                key={f.id}
                onPress={() => {
                  setSelectedFest(f);
                  setPickedSubEvents([]);
                }}
                style={[
                  styles.chip,
                  { backgroundColor: selectedFest?.id === f.id ? '#7C3AED' : theme.card, borderColor: theme.border },
                ]}
              >
                <Text style={{ color: selectedFest?.id === f.id ? '#FFF' : theme.text, fontWeight: '800' }}>{f.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {loading ? (
            <ActivityIndicator size="large" color="#7C3AED" style={{ marginTop: 30 }} />
          ) : !selectedFest ? (
            <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, alignItems: 'center', padding: 28 }]}>
              <Text style={{ color: theme.textMuted, fontWeight: '700' }}>No fests published yet.</Text>
            </View>
          ) : (
            <View style={{ gap: 14 }}>
              <View style={[styles.card, { backgroundColor: theme.card, borderColor: '#7C3AED' }]}>
                <Text style={{ fontSize: 22, fontWeight: '900', color: theme.text }}>{selectedFest.name}</Text>
                {selectedFest.description ? <Text style={{ color: theme.textMuted, marginTop: 4 }}>{selectedFest.description}</Text> : null}
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#7C3AED', marginTop: 8 }}>
                  {formatCollegeTime(selectedFest.start_at, tz)} → {formatCollegeTime(selectedFest.end_at, tz)}
                </Text>
                {selectedFest.reg_close_at && (
                  <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                    Registration closes: {formatCollegeTime(selectedFest.reg_close_at, tz)}
                  </Text>
                )}
              </View>

              <Text style={[styles.secHead, { color: theme.text }]}>Fest Passes</Text>
              {(selectedFest.passes || []).map((p: any) => (
                <View key={p.id} style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text }}>{p.name}</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#7C3AED' }}>{formatRupees(p.price_paise)}</Text>
                  </View>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 3 }}>
                    {(p.pass_type || 'common').replace('_', ' ')}
                    {p.max_choices ? ` · Pick ${p.max_choices}` : ''} · {p.seats_remaining ?? p.capacity} left
                  </Text>
                  {user?.role === 'student' && (
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: '#7C3AED', marginTop: 10 }]}
                      onPress={async () => {
                        try {
                          const res = await apiRequest<any>(`/fests/passes/${p.id}/purchase`, {
                            method: 'POST',
                            body: { selected_event_ids: pickedSubEvents },
                          });
                          if (res.status === 'confirmed' || res.confirmed) {
                            setBanner(`Acquired ${p.name}!`);
                            loadFests();
                          } else if (res.payment_order || res.provider_order_id) {
                            setCheckoutOrder({
                              id: res.purchase_id || p.id,
                              provider: 'razorpay',
                              provider_order_id: res.payment_order?.provider_order_id || res.provider_order_id,
                              amount_paise: p.price_paise,
                              currency: 'INR',
                              event_title: `${selectedFest.name} · ${p.name}`,
                              kind: 'fest',
                            });
                          }
                        } catch (e: any) {
                          setBanner(e.message);
                        }
                      }}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '800' }}>Get {p.name}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}

              <Text style={[styles.secHead, { color: theme.text }]}>
                Fest Sub-Events ({selectedFest.sub_events?.length || 0})
              </Text>
              {(selectedFest.sub_events || []).map((se: any) => {
                const picked = pickedSubEvents.includes(se.id);
                return (
                  <View key={se.id} style={[styles.card, { backgroundColor: theme.card, borderColor: picked ? '#059669' : theme.border, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
                    {user?.role === 'student' && (
                      <TouchableOpacity
                        onPress={() =>
                          setPickedSubEvents((prev) =>
                            picked ? prev.filter((id) => id !== se.id) : [...prev, se.id]
                          )
                        }
                      >
                        <Ionicons name={picked ? 'checkbox' : 'square-outline'} size={22} color={picked ? '#059669' : theme.textMuted} />
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={{ flex: 1 }}
                      onPress={() => {
                        onClose();
                        onOpenEvent(se.id);
                      }}
                    >
                      <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }}>{se.title}</Text>
                      <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                        {formatCollegeTime(se.start_at, tz)} · Tier: {se.tier || 'General'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>

        <RazorpayCheckoutModal
          visible={Boolean(checkoutOrder)}
          payment={checkoutOrder}
          onClose={() => setCheckoutOrder(null)}
          onSuccess={() => {
            setCheckoutOrder(null);
            setBanner('Fest Pass payment confirmed!');
            loadFests();
          }}
          onFailure={(msg) => {
            setCheckoutOrder(null);
            setBanner(msg);
          }}
        />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  addBtn: { backgroundColor: '#7C3AED', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999 },
  body: { padding: 16, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 48 },
  card: { borderRadius: 18, padding: 16, borderWidth: 1 },
  secHead: { fontSize: 16, fontWeight: '900' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  primaryBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
});
