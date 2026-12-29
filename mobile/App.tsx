import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, formatCollegeTime } from './src/api/client';
import { AuthProvider, isCollegeVerified, useAuth } from './src/context/AuthContext';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { AuthScreen } from './src/screens/AuthScreen';
import { CalendarScreen } from './src/screens/CalendarScreen';
import { ChatsScreen } from './src/screens/ChatsScreen';
import { ClubsTicketCounterScreen } from './src/screens/ClubsTicketCounterScreen';
import { CollegeAdminModal } from './src/screens/CollegeAdminModal';
import { CreateEventModal } from './src/screens/CreateEventModal';
import { EventDetailModal } from './src/screens/EventDetailModal';
import { EventsFerrisWheelScreen } from './src/screens/EventsFerrisWheelScreen';
import { FestsModal } from './src/screens/FestsModal';
import { FounderDashboardScreen } from './src/screens/FounderDashboardScreen';
import { ProfileScreen } from './src/screens/ProfileScreen';
import { TeammatesModal } from './src/screens/TeammatesModal';
import { VerificationScreen } from './src/screens/VerificationScreen';
import { WalletScreen } from './src/screens/WalletScreen';

type MainTab = 'events' | 'clubs' | 'calendar' | 'wallet' | 'chats' | 'profile';

const MainShell: React.FC = () => {
  const { theme } = useTheme();
  const { user, loading } = useAuth();

  const [activeTab, setActiveTab] = useState<MainTab>('events');
  const [clubFilter, setClubFilter] = useState<{ id: string; name: string } | null>(null);
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [teammatesEventId, setTeammatesEventId] = useState<string | null>(null);
  const [viewProfileId, setViewProfileId] = useState<string | null>(null);
  const [showFests, setShowFests] = useState(false);
  const [showCreateEvent, setShowCreateEvent] = useState(false);
  const [createEventClubId, setCreateEventClubId] = useState<string | null>(null);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [showNotifs, setShowNotifs] = useState(false);
  const [notifs, setNotifs] = useState<any[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const openNotifications = async () => {
    setShowNotifs(true);
    try {
      const list = await apiRequest<any[]>('/notifications?limit=50');
      setNotifs(Array.isArray(list) ? list : []);
    } catch {
      setNotifs([]);
    }
  };

  useEffect(() => {
    if (!user) {
      setActiveTab('events');
      setClubFilter(null);
      setOpenEventId(null);
      setShowAdminModal(false);
    }
  }, [user]);

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: theme.bg }]}>
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={{ color: theme.textMuted, marginTop: 10, fontWeight: '700' }}>Boarding CampusLine...</Text>
      </View>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  if (user.role === 'founder') {
    return <FounderDashboardScreen />;
  }

  if (!isCollegeVerified(user) || user.status !== 'active') {
    return <VerificationScreen />;
  }

  const tabs: { key: MainTab; label: string; icon: any }[] = [
    { key: 'events', label: 'Events', icon: 'aperture' },
    { key: 'clubs', label: 'Clubs', icon: 'ticket' },
    { key: 'calendar', label: 'Calendar', icon: 'calendar' },
    { key: 'wallet', label: 'Wallet', icon: 'wallet' },
    { key: 'chats', label: 'Chats', icon: 'chatbubbles' },
    { key: 'profile', label: 'Profile', icon: 'person-circle' },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />

      <View style={{ flex: 1 }}>
        {activeTab === 'events' && (
          <EventsFerrisWheelScreen
            clubFilter={clubFilter}
            onClearClubFilter={() => setClubFilter(null)}
            onOpenEvent={(id) => setOpenEventId(id)}
            onOpenFests={() => setShowFests(true)}
            onOpenNotifications={openNotifications}
            onOpenCreateEvent={() => {
              setCreateEventClubId(clubFilter?.id || null);
              setShowCreateEvent(true);
            }}
            onOpenAdmin={user.role === 'college_admin' ? () => setShowAdminModal(true) : undefined}
            refreshTick={refreshTick}
          />
        )}
        {activeTab === 'clubs' && (
          <ClubsTicketCounterScreen
            onOpenClubEventsOnWheel={(club) => {
              setClubFilter(club);
              setActiveTab('events');
            }}
            onOpenCreateEventForClub={(cid) => {
              setCreateEventClubId(cid);
              setShowCreateEvent(true);
            }}
          />
        )}
        {activeTab === 'calendar' && (
          <CalendarScreen
            onOpenEvent={(id) => setOpenEventId(id)}
            refreshTick={refreshTick}
            onOpenAdmin={user.role === 'college_admin' ? () => setShowAdminModal(true) : undefined}
          />
        )}
        {activeTab === 'wallet' && <WalletScreen refreshTick={refreshTick} />}
        {activeTab === 'chats' && <ChatsScreen onViewProfile={(uid) => setViewProfileId(uid)} />}
        {activeTab === 'profile' && (
          <ProfileScreen
            onOpenAdmin={user.role === 'college_admin' ? () => setShowAdminModal(true) : undefined}
          />
        )}
      </View>

      {/* Floating Scenic Travel Bottom Tab Bar (centered on mobile & desktop) */}
      <View style={styles.tabBarOuter} pointerEvents="box-none">
        <View style={[styles.tabBar, { backgroundColor: theme.tabBar, borderColor: theme.border }]}>
          {tabs.map((t) => {
            const active = activeTab === t.key;
            return (
              <TouchableOpacity
                key={t.key}
                onPress={() => setActiveTab(t.key)}
                style={styles.tabItem}
                accessibilityRole="tab"
                accessibilityLabel={t.label}
              >
                <Ionicons name={t.icon} size={21} color={active ? theme.primary : theme.textMuted} />
                <Text style={{ fontSize: 10, fontWeight: active ? '900' : '700', color: active ? theme.primary : theme.textMuted, marginTop: 2 }}>
                  {t.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Shared Modals */}
      <EventDetailModal
        eventId={openEventId}
        onClose={() => setOpenEventId(null)}
        onOpenTeammates={(eid) => {
          setOpenEventId(null);
          setTeammatesEventId(eid);
        }}
        onOpenWallet={() => {
          setRefreshTick((n) => n + 1);
          setActiveTab('wallet');
        }}
        onChanged={() => setRefreshTick((n) => n + 1)}
      />

      <TeammatesModal
        eventId={teammatesEventId}
        onClose={() => setTeammatesEventId(null)}
        onViewProfile={(uid) => setViewProfileId(uid)}
      />

      <FestsModal
        visible={showFests}
        onClose={() => setShowFests(false)}
        onOpenEvent={(eid) => setOpenEventId(eid)}
      />

      <CreateEventModal
        visible={showCreateEvent}
        defaultClubId={createEventClubId}
        onClose={() => setShowCreateEvent(false)}
        onCreated={() => setRefreshTick((n) => n + 1)}
      />

      <CollegeAdminModal
        visible={showAdminModal}
        onClose={() => {
          setShowAdminModal(false);
          setRefreshTick((n) => n + 1);
        }}
      />

      {viewProfileId && (
        <ProfileScreen viewUserId={viewProfileId} onCloseModal={() => setViewProfileId(null)} />
      )}

      {/* Notifications Inbox Modal */}
      <Modal visible={showNotifs} transparent animationType="slide" onRequestClose={() => setShowNotifs(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.notifCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Notifications Inbox</Text>
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <TouchableOpacity
                  onPress={async () => {
                    try {
                      await apiRequest('/notifications/read-all', { method: 'POST' });
                      setNotifs((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
                    } catch {}
                  }}
                >
                  <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Mark all read</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setShowNotifs(false)}>
                  <Ionicons name="close" size={22} color={theme.textMuted} />
                </TouchableOpacity>
              </View>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {notifs.length === 0 ? (
                <Text style={{ color: theme.textMuted, paddingVertical: 20, textAlign: 'center' }}>
                  You’re all caught up!
                </Text>
              ) : (
                notifs.map((n) => {
                  const isRead = Boolean(n.read_at);
                  return (
                    <TouchableOpacity
                      key={n.id}
                      onPress={async () => {
                        if (!isRead) {
                          try {
                            await apiRequest(`/notifications/${n.id}/read`, { method: 'POST' });
                            setNotifs((prev) =>
                              prev.map((item) => (item.id === n.id ? { ...item, read_at: new Date().toISOString() } : item))
                            );
                          } catch {}
                        }
                      }}
                      style={[
                        styles.notifRow,
                        { borderColor: theme.border, backgroundColor: isRead ? 'transparent' : theme.primarySoft },
                      ]}
                    >
                      <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13.5 }}>{n.title}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 2 }}>{n.body}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 10.5, marginTop: 4 }}>
                        {formatCollegeTime(n.created_at, user.college_timezone)}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
};

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <MainShell />
      </AuthProvider>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  tabBarOuter: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    alignItems: 'center',
  },
  tabBar: {
    width: '100%',
    maxWidth: 560,
    height: 62,
    borderRadius: 22,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 6,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 12,
  },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 6 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'flex-end' },
  notifCard: { borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, borderTopWidth: 1, maxWidth: 540, width: '100%', alignSelf: 'center' },
  notifRow: { padding: 12, borderRadius: 12, borderBottomWidth: 1, marginBottom: 6 },
});
