import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';
import {
  type NotificationItem,
  resolveNotificationTarget,
  verifyNotificationTargetAccessible,
} from '@/utils/notificationNavigation';

interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

interface NotificationPrefs {
  in_app_enabled: boolean;
  email_enabled: boolean;
  event_reminders_enabled: boolean;
  club_updates_enabled: boolean;
  forum_mentions_enabled: boolean;
}

const PREF_LABELS: { key: keyof NotificationPrefs; label: string; desc: string }[] = [
  { key: 'in_app_enabled', label: 'In-app notifications', desc: 'Show alerts inside CampusLine.' },
  { key: 'email_enabled', label: 'Email notifications', desc: 'Send reminders and updates to your college email.' },
  { key: 'event_reminders_enabled', label: '24-hour event reminders', desc: 'Remind before registered events begin.' },
  { key: 'club_updates_enabled', label: 'Club announcements', desc: 'Application decisions and coordinator updates.' },
  { key: 'forum_mentions_enabled', label: 'Forum alerts', desc: 'Important activity in joined forums.' },
];

/** Administration Building — cream, muted red & navy official campus bulletins. */
export default function NotificationsScreen() {
  const { user, accessToken } = useAuth();
  const t = useDestination('notifications');

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [serverUnreadCount, setServerUnreadCount] = useState(0);
  const [prefs, setPrefs] = useState<NotificationPrefs>({
    in_app_enabled: true,
    email_enabled: true,
    event_reminders_enabled: true,
    club_updates_enabled: true,
    forum_mentions_enabled: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const registerPush = async () => {
    if (!accessToken) return;
    if (Platform.OS === 'web') {
      setPushStatus('Push tokens are supported on physical Android/iOS builds.');
      return;
    }
    try {
      const { status: existing } = await Notifications.getPermissionsAsync();
      let finalStatus = existing;
      if (existing !== 'granted') {
        const req = await Notifications.requestPermissionsAsync();
        finalStatus = req.status;
      }
      if (finalStatus !== 'granted') {
        setPushStatus('Notification permission denied on device.');
        return;
      }
      const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
      if (!projectId) {
        setPushStatus('Device permission granted. Set EAS projectId to obtain remote Expo push tokens.');
        return;
      }
      const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
      await apiRequest('/notifications/push-token', {
        method: 'POST',
        token: accessToken,
        body: JSON.stringify({
          token: tokenResp.data,
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
        }),
      });
      setPushStatus('Device registered for push notifications.');
    } catch {
      setPushStatus('Remote push requires an EAS development/production build (skipped safely in Expo Go).');
    }
  };

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [notes, p, uc] = await Promise.all([
        apiRequest<NotificationItem[]>('/notifications?limit=100', { token: accessToken }),
        apiRequest<NotificationPrefs>('/notifications/preferences', { token: accessToken }),
        apiRequest<{ unread_count: number }>('/notifications/unread-count', { token: accessToken }),
      ]);
      setItems(Array.isArray(notes) ? notes : []);
      setPrefs(p);
      setServerUnreadCount(uc.unread_count);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const [readingIds, setReadingIds] = useState<Record<string, boolean>>({});
  const readingIdsRef = useRef<Set<string>>(new Set());

  const markRead = async (id: string) => {
    if (!accessToken || readingIdsRef.current.has(id)) return;
    const prevItems = items;
    const prevUnread = serverUnreadCount;
    const targetItem = items.find((n) => n.id === id);
    if (targetItem?.read_at) return;

    readingIdsRef.current.add(id);
    setReadingIds((prev) => ({ ...prev, [id]: true }));
    setError(null);

    // Immediate optimistic UI update so the unread indicator & button respond instantly.
    const optimisticIso = new Date().toISOString();
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: optimisticIso } : n)));
    setServerUnreadCount((c) => Math.max(0, c - 1));

    try {
      const res = await apiRequest<{ id: string; read_at: string; unread_count: number }>(
        `/notifications/${id}/read`,
        { method: 'POST', token: accessToken }
      );
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: res.read_at } : n)));
      setServerUnreadCount(res.unread_count);
    } catch (err) {
      // Roll back cleanly if persistence failed.
      setItems(prevItems);
      setServerUnreadCount(prevUnread);
      setError(err instanceof Error ? err.message : 'Could not mark read.');
    } finally {
      readingIdsRef.current.delete(id);
      setReadingIds((prev) => ({ ...prev, [id]: false }));
    }
  };

  const openNotification = async (n: NotificationItem) => {
    setError(null);
    const target = resolveNotificationTarget(n, user?.role);
    if (!n.read_at) {
      void markRead(n.id);
    }
    if (!target) {
      return;
    }
    const check = await verifyNotificationTargetAccessible(target, accessToken);
    if (!check.ok) {
      setError(check.reason || 'This notification destination is no longer available.');
      return;
    }
    router.push({
      pathname: target.pathname,
      params: target.params,
    } as Parameters<typeof router.push>[0]);
  };

  const markAllRead = async () => {
    if (!accessToken || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest<{ marked_read: number; unread_count: number }>('/notifications/read-all', {
        method: 'POST',
        token: accessToken,
      });
      const nowIso = new Date().toISOString();
      setItems((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: nowIso })));
      setServerUnreadCount(res.unread_count ?? 0);
      setFeedback(`Marked ${res.marked_read} notification(s) read.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mark all read.');
    } finally {
      setSaving(false);
    }
  };

  const togglePref = async (key: keyof NotificationPrefs, nextVal: boolean) => {
    if (!accessToken) return;
    const updated = { ...prefs, [key]: nextVal };
    setPrefs(updated);
    setError(null);
    setFeedback(null);
    try {
      const saved = await apiRequest<NotificationPrefs>('/notifications/preferences', {
        method: 'PUT',
        token: accessToken,
        body: JSON.stringify(updated),
      });
      setPrefs(saved);
      setFeedback('Notification preferences saved.');
    } catch (err) {
      setPrefs(prefs);
      setError(err instanceof Error ? err.message : 'Could not save preferences.');
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="notifications" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  const unreadCount = serverUnreadCount;

  return (
    <DestinationScreen
      theme="notifications"
      kicker="Administration Building"
      title="Notices & Announcements"
      subtitle="Official bulletins, event reminders, and alert preferences."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="notifications" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="notifications" tone="success" text={feedback} /> : null}

      <DestPanel theme="notifications">
        <Text style={[styles.heading, { color: t.text, fontFamily: SERIF_FONT }]}>
          Notification Preferences
        </Text>
        {PREF_LABELS.map((item) => (
          <View key={item.key} style={[styles.prefRow, { borderColor: t.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontWeight: '700', fontSize: 13.5 }}>{item.label}</Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>{item.desc}</Text>
            </View>
            <Switch
              value={prefs[item.key]}
              onValueChange={(v) => void togglePref(item.key, v)}
              trackColor={{ true: t.accent, false: t.border }}
            />
          </View>
        ))}
        <DestButton
          theme="notifications"
          title="Enable Device Push Alerts"
          variant="secondary"
          onPress={() => void registerPush()}
        />
        {pushStatus ? (
          <Text style={{ color: t.textMuted, fontSize: 11.5 }}>{pushStatus}</Text>
        ) : null}
      </DestPanel>

      <DestPanel theme="notifications">
        <View style={styles.headerRow}>
          <Text style={[styles.heading, { color: t.text, flex: 1, fontFamily: SERIF_FONT }]}>
            Bulletin Board ({items.length}{unreadCount > 0 ? ` · ${unreadCount} unread` : ''})
          </Text>
          {unreadCount > 0 ? (
            <DestButton
              theme="notifications"
              title="Mark All Read"
              variant="secondary"
              loading={saving}
              onPress={() => void markAllRead()}
            />
          ) : null}
        </View>

        {items.length === 0 ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>No official notices posted yet.</Text>
        ) : (
          items.map((n) => {
            const target = resolveNotificationTarget(n, user?.role);
            return (
              <View
                key={n.id}
                style={[
                  styles.noteBox,
                  {
                    borderColor: n.read_at ? t.border : t.accent,
                    backgroundColor: n.read_at ? t.surfaceAlt : 'rgba(155, 58, 58, 0.08)',
                  },
                ]}
              >
                <Pressable
                  onPress={() => void openNotification(n)}
                  accessibilityRole="button"
                  accessibilityLabel={target ? `${n.title}. ${target.label}` : n.title}
                  style={{ gap: 4 }}
                >
                  <View style={styles.headerRow}>
                    <Text style={{ color: t.text, fontWeight: n.read_at ? '600' : '800', fontSize: 14, flex: 1 }}>
                      {!n.read_at ? '● ' : ''}
                      {n.title}
                    </Text>
                    {!n.read_at ? <DestBadge theme="notifications" label="Unread" tone="accent" /> : null}
                  </View>
                  <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{n.body}</Text>
                  <Text style={{ color: t.textMuted, fontSize: 11 }}>
                    {n.category} · {formatTimestampInCollegeTz(n.created_at, user?.college?.timezone)}
                    {n.read_at ? ' · Read' : ''}
                    {target ? ` · Tap to ${target.label.toLowerCase()}` : ''}
                  </Text>
                </Pressable>
                {!n.read_at ? (
                  <View style={{ marginTop: 6, alignSelf: 'flex-start' }}>
                    <DestButton
                      theme="notifications"
                      title="Mark as Read"
                      variant="secondary"
                      loading={Boolean(readingIds[n.id])}
                      disabled={Boolean(readingIds[n.id])}
                      onPress={() => void markRead(n.id)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  heading: { fontSize: 16.5, fontWeight: '800' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  prefRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8, borderTopWidth: 1 },
  noteBox: { borderWidth: 1.4, borderRadius: 8, padding: 11, gap: 4 },
});
