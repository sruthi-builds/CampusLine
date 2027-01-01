import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCollegeTime, getUserTimezone } from './src/api/http';
import { notificationsApi } from './src/api/services/notificationsApi';
import type { NotificationOut } from './src/api/types';
import { SpatialAudio } from './src/audio/spatialAudio';
import { LiquidGlassCard } from './src/components/LiquidGlass';
import { QrCameraScannerModal } from './src/components/QrCameraScannerModal';
import { preloadCoreModels, preloadCorePmrems } from './src/graphics3d';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { GraphicsSettingsProvider, useGraphicsSettings } from './src/context/GraphicsSettingsContext';
import { SyncProvider, useSync } from './src/context/SyncContext';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { AuthScreen } from './src/screens/AuthScreen';
import { CalendarScreen } from './src/screens/CalendarScreen';
import { ChatsScreen } from './src/screens/ChatsScreen';
import { ClubsTicketCounterScreen } from './src/screens/ClubsTicketCounterScreen';
import { CollegeAdminDashboardScreen } from './src/screens/CollegeAdminDashboardScreen';
import { CreateEventModal } from './src/screens/CreateEventModal';
import { EventDetailModal } from './src/screens/EventDetailModal';
import { EventsFerrisWheelScreen } from './src/screens/EventsFerrisWheelScreen';
import { FacultyWorkspaceScreen } from './src/screens/FacultyWorkspaceScreen';
import { FestsModal } from './src/screens/FestsModal';
import { FounderDashboardScreen } from './src/screens/FounderDashboardScreen';
import { ProfileScreen } from './src/screens/ProfileScreen';
import { TeammatesModal } from './src/screens/TeammatesModal';
import { VerificationScreen } from './src/screens/VerificationScreen';
import { WalletScreen } from './src/screens/WalletScreen';

type MainTab = 'events' | 'clubs' | 'calendar' | 'wallet' | 'admin' | 'faculty' | 'chats' | 'profile';

const MainShell: React.FC = () => {
  const { theme } = useTheme();
  const { user, loading, offlineMode, refreshUser } = useAuth();
  const { soundEnabled, soundVolume, lowFpsAdvisory, setProfile, dismissAdvisory } = useGraphicsSettings();
  const {
    responsibilities,
    unreadNotifications,
    setUnreadNotifications,
    refreshUnreadCount,
    bumpDomain,
  } = useSync();

  const insets = useSafeAreaInsets();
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

  const [activeTab, setActiveTab] = useState<MainTab>('events');
  const [clubFilter, setClubFilter] = useState<{ id: string; name: string } | null>(null);
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [teammatesEventId, setTeammatesEventId] = useState<string | null>(null);
  const [showFests, setShowFests] = useState(false);
  const [showCreateEvent, setShowCreateEvent] = useState(false);
  const [createEventClubId, setCreateEventClubId] = useState<string | null>(null);
  const [showNotifs, setShowNotifs] = useState(false);
  const [notifs, setNotifs] = useState<NotificationOut[]>([]);
  const [scanEvent, setScanEvent] = useState<{ id: string; title: string } | null>(null);
  const [showScanPicker, setShowScanPicker] = useState(false);
  const [eventModalOccluded, setEventModalOccluded] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    preloadCoreModels([
      'london_eye_capsule',
      'pod_student_hoodie',
      'pod_student_kurta',
      'pod_student_jacket',
      'pod_student_cardigan',
      'pod_student_tee',
      'attendant',
      'train_locomotive',
      'passenger',
      'parachutist',
      'alpine_mountains',
      'alpine_trees',
      'alpine_village',
      'alpine_station',
    ]);
    preloadCorePmrems();
  }, []);

  useEffect(() => {
    SpatialAudio.setVolume(soundVolume);
    SpatialAudio.setEnabled(soundEnabled);
  }, [soundEnabled, soundVolume]);

  useEffect(() => {
    if (!user) {
      setActiveTab('events');
      setClubFilter(null);
      setOpenEventId(null);
      setScanEvent(null);
    } else if (user.role === 'college_admin' && (activeTab === 'wallet' || activeTab === 'faculty')) {
      setActiveTab('admin');
    } else if (user.role === 'faculty' && (activeTab === 'wallet' || activeTab === 'admin')) {
      setActiveTab('faculty');
    } else if (user.role === 'student' && (activeTab === 'admin' || activeTab === 'faculty')) {
      setActiveTab('wallet');
    }
  }, [user, activeTab]);

  const openNotifications = async () => {
    setShowNotifs(true);
    try {
      const list = await notificationsApi.list();
      setNotifs(list);
      await refreshUnreadCount();
    } catch {}
  };

  const handleOpenScannerDuty = () => {
    const duties = responsibilities?.event_scanner_duties || [];
    if (duties.length === 1) {
      setScanEvent({ id: duties[0].event_id, title: duties[0].event_title });
    } else if (duties.length > 1) {
      setShowScanPicker(true);
    }
  };

  const tabs = useMemo(() => {
    const base: Array<{ key: MainTab; label: string; icon: any }> = [
      { key: 'events', label: 'Events', icon: 'aperture' },
      { key: 'clubs', label: 'Clubs', icon: 'ticket' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar' },
    ];
    if (user?.role === 'student') {
      base.push({ key: 'wallet', label: 'Wallet', icon: 'wallet' });
    } else if (user?.role === 'college_admin') {
      base.push({ key: 'admin', label: 'Admin', icon: 'shield-checkmark' });
    } else if (user?.role === 'faculty') {
      base.push({ key: 'faculty', label: 'Faculty', icon: 'briefcase' });
    }
    base.push(
      { key: 'chats', label: 'Chats', icon: 'chatbubbles' },
      { key: 'profile', label: 'Profile', icon: 'person-circle' }
    );
    return base;
  }, [user?.role]);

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

  // Primary Role Gate 1: Founders have isolated Governance Console
  if (user.role === 'founder') {
    return <FounderDashboardScreen />;
  }

  // Status Gate: Any non-`active` user (pending_id, id_review, retake, rejected, disabled, graduated, pending_activation)
  if (user.status !== 'active') {
    return <VerificationScreen />;
  }

  const tz = getUserTimezone(user);
  // I1-D2 + §11: Keep LondonEye3DView live behind translucent Open Pod EventDetailModal,
  // pausing only when heavy child overlays (Parachute 3D, Camera QR, Edit Event, Checkout)
  // or other full-screen modals cover the viewport!
  const otherModalOpen = Boolean(
    teammatesEventId ||
      showFests ||
      showCreateEvent ||
      showNotifs ||
      scanEvent ||
      showScanPicker
  );
  const eventsScenePaused = Boolean(otherModalOpen || eventModalOccluded);
  const anyModalOpen = Boolean(openEventId || otherModalOpen);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />

      {offlineMode && (
        <View style={styles.offlineTopBar}>
          <Ionicons name="cloud-offline" size={14} color="#FFF" />
          <Text style={{ color: '#FFF', fontSize: 11.5, fontWeight: '800', flex: 1 }}>
            Offline Mode — cached Wallet passes remain available
          </Text>
          <TouchableOpacity onPress={() => void refreshUser()}>
            <Text style={{ color: '#FDE68A', fontWeight: '900', fontSize: 11.5 }}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.screenHost} collapsable={false}>
        {activeTab === 'events' && (
          <EventsFerrisWheelScreen
            clubFilter={clubFilter}
            onClearClubFilter={() => setClubFilter(null)}
            onOpenEvent={(id) => setOpenEventId(id)}
            onOpenFests={() => setShowFests(true)}
            onOpenNotifications={() => void openNotifications()}
            onOpenCreateEvent={() => {
              setCreateEventClubId(clubFilter?.id || null);
              setShowCreateEvent(true);
            }}
            onOpenScannerDuty={handleOpenScannerDuty}
            unreadCount={unreadNotifications}
            paused={eventsScenePaused}
            podOpen={Boolean(openEventId)}
            refreshTick={refreshTick}
          />
        )}
        {activeTab === 'clubs' && (
          <ClubsTicketCounterScreen
            paused={anyModalOpen}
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
          <CalendarScreen onOpenEvent={(id) => setOpenEventId(id)} onOpenFests={() => setShowFests(true)} refreshTick={refreshTick} />
        )}
        {activeTab === 'wallet' && user.role === 'student' && (
          <WalletScreen refreshTick={refreshTick} />
        )}
        {activeTab === 'admin' && user.role === 'college_admin' && (
          <CollegeAdminDashboardScreen onOpenEvent={(id) => setOpenEventId(id)} />
        )}
        {activeTab === 'faculty' && user.role === 'faculty' && (
          <FacultyWorkspaceScreen
            onOpenEvent={(id) => setOpenEventId(id)}
            onOpenCreateEvent={(cid) => {
              setCreateEventClubId(cid || null);
              setShowCreateEvent(true);
            }}
            onOpenFests={() => setShowFests(true)}
            onOpenClubs={() => setActiveTab('clubs')}
            refreshTick={refreshTick}
          />
        )}
        {activeTab === 'chats' && <ChatsScreen />}
        {activeTab === 'profile' && <ProfileScreen />}
      </View>

      {/* Honest ULTRA Thermal / Low-FPS Advisory Banner */}
      {lowFpsAdvisory && (
        <View style={styles.advisoryWrap} pointerEvents="box-none">
          <LiquidGlassCard isDark={theme.isDark} radius={18} accentBorder="#F59E0B" contentStyle={styles.advisoryInner}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontWeight: '900', fontSize: 12 }}>
                ULTRA running at ~{lowFpsAdvisory.avgFps} FPS
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                Switch to HIGH for smoother frame rate & lower heat?
              </Text>
            </View>
            <TouchableOpacity onPress={() => setProfile('high')} style={styles.advisoryBtn}>
              <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 11 }}>Use HIGH</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={dismissAdvisory} style={{ padding: 4 }}>
              <Ionicons name="close" size={16} color={theme.textMuted} />
            </TouchableOpacity>
          </LiquidGlassCard>
        </View>
      )}

      {/* Floating Apple Liquid Glass Bottom Tab Bar (hidden while native keyboard is open) */}
      {!(keyboardVisible && Platform.OS !== 'web') && (
        <View
          style={[
            styles.tabBarOuter,
            { bottom: Math.max(insets.bottom, Platform.OS === 'ios' ? 14 : 12) },
          ]}
          pointerEvents="box-none"
          collapsable={false}
        >
          <LiquidGlassCard
            isDark={theme.isDark}
            radius={26}
            intensity={50}
            style={styles.tabBarShell}
            contentStyle={styles.tabBar}
          >
            {tabs.map((t) => {
              const active = activeTab === t.key;
              return (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setActiveTab(t.key)}
                  style={styles.tabItem}
                  hitSlop={{ top: 6, bottom: 8, left: 2, right: 2 }}
                  accessibilityRole="tab"
                  accessibilityLabel={t.label}
                  accessibilityState={{ selected: active }}
                >
                  <Ionicons name={t.icon} size={20} color={active ? theme.primary : theme.textMuted} />
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                    style={{
                      fontSize: 9.5,
                      fontWeight: active ? '900' : '700',
                      color: active ? theme.primary : theme.textMuted,
                      marginTop: 2,
                    }}
                  >
                    {t.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </LiquidGlassCard>
        </View>
      )}

      {/* Shared Modals */}
      <EventDetailModal
        eventId={openEventId}
        podGlassMode={activeTab === 'events'}
        onHeavyOverlayChange={setEventModalOccluded}
        onClose={() => setOpenEventId(null)}
        onOpenTeammates={(eid) => {
          setOpenEventId(null);
          setTeammatesEventId(eid);
        }}
        onOpenWallet={() => {
          setRefreshTick((n) => n + 1);
          if (user.role === 'student') setActiveTab('wallet');
        }}
        onChanged={() => {
          setRefreshTick((n) => n + 1);
          bumpDomain('events', 'wallet');
        }}
      />

      <TeammatesModal
        eventId={teammatesEventId}
        onClose={() => setTeammatesEventId(null)}
        onViewProfile={() => {}}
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
        onSaved={() => {
          setRefreshTick((n) => n + 1);
          bumpDomain('events');
        }}
      />

      {/* Live QR Scanner Quick Launcher */}
      <QrCameraScannerModal
        visible={Boolean(scanEvent)}
        eventId={scanEvent?.id || null}
        eventTitle={scanEvent?.title}
        onClose={() => setScanEvent(null)}
      />

      <Modal visible={showScanPicker} transparent animationType="fade" onRequestClose={() => setShowScanPicker(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.notifCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>Select Scanner Duty Event</Text>
              <TouchableOpacity onPress={() => setShowScanPicker(false)}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            {(responsibilities?.event_scanner_duties || []).map((d) => (
              <TouchableOpacity
                key={d.scanner_id}
                onPress={() => {
                  setShowScanPicker(false);
                  setScanEvent({ id: d.event_id, title: d.event_title });
                }}
                style={[styles.notifRow, { borderColor: theme.border }]}
              >
                <Text style={{ fontWeight: '800', color: theme.text }}>{d.event_title}</Text>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                  {d.club_name} · {d.venue} · {formatCollegeTime(d.start_at, tz)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>

      {/* Notifications Inbox Modal (Backend V1 `read_at` + BL-03 unread-count workaround) */}
      <Modal visible={showNotifs} transparent animationType="slide" onRequestClose={() => setShowNotifs(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.notifCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Notifications Inbox</Text>
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <TouchableOpacity
                  onPress={async () => {
                    await notificationsApi.markAllRead();
                    const nowIso = new Date().toISOString();
                    setNotifs((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || nowIso })));
                    setUnreadNotifications(0);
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
                  const isRead = n.read_at !== null;
                  return (
                    <TouchableOpacity
                      key={n.id}
                      onPress={async () => {
                        if (isRead) return;
                        try {
                          const res = await notificationsApi.markRead(n.id);
                          setNotifs((prev) =>
                            prev.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x))
                          );
                          setUnreadNotifications(res.unread_count);
                        } catch {}
                      }}
                      style={[
                        styles.notifRow,
                        { borderColor: theme.border, backgroundColor: isRead ? 'transparent' : theme.primarySoft },
                      ]}
                    >
                      <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13.5 }}>{n.title}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 2 }}>{n.body}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 10.5, marginTop: 4 }}>
                        {formatCollegeTime(n.created_at, tz)}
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
    <SafeAreaProvider>
      <ThemeProvider>
        <GraphicsSettingsProvider>
          <AuthProvider>
            <SyncProvider>
              <MainShell />
            </SyncProvider>
          </AuthProvider>
        </GraphicsSettingsProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  offlineTopBar: {
    backgroundColor: '#B45309',
    paddingTop: Platform.OS === 'ios' ? 46 : 26,
    paddingBottom: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  screenHost: {
    flex: 1,
    position: 'relative',
    zIndex: 0,
    isolation: 'isolate',
  },
  advisoryWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: Platform.OS === 'ios' ? 92 : 84,
    maxWidth: 540,
    alignSelf: 'center',
    zIndex: 190,
    elevation: 20,
  },
  advisoryInner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  advisoryBtn: { backgroundColor: '#F59E0B', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  tabBarOuter: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: Platform.OS === 'ios' ? 18 : 12,
    alignItems: 'center',
    zIndex: 200,
    elevation: 24,
  },
  tabBarShell: { width: '100%', maxWidth: 560 },
  tabBar: { width: '100%', height: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 4 },
  tabItem: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center', paddingVertical: 6, paddingHorizontal: 2 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.74)', justifyContent: 'flex-end' },
  notifCard: { borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 22, borderTopWidth: 1.5, maxWidth: 540, width: '100%', alignSelf: 'center' },
  notifRow: { padding: 13, borderRadius: 14, borderBottomWidth: 1, marginBottom: 6 },
});
