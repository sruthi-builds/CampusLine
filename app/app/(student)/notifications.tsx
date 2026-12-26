import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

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

export default function NotificationsScreen() {
  const { user, accessToken } = useAuth();
  const { palette } = useTheme();

  const [items, setItems] = useState<NotificationRow[]>([]);
  const [prefs, setPrefs] = useState<NotificationPrefs>({
    in_app_enabled: true,
    email_enabled: true,
    event_reminders_enabled: true,
    club_updates_enabled: true,
    forum_mentions_enabled: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [notes, p] = await Promise.all([
        apiRequest<NotificationRow[]>('/notifications', { token: accessToken }),
        apiRequest<NotificationPrefs>('/notifications/preferences', { token: accessToken }),
      ]);
      setItems(notes);
      setPrefs(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const markRead = async (id: string) => {
    if (!accessToken) return;
    try {
      const res = await apiRequest<{ id: string; read_at: string }>(`/notifications/${id}/read`, {
        method: 'POST',
        token: accessToken,
      });
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: res.read_at } : n)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark read.');
    }
  };

  const markAllRead = async () => {
    if (!accessToken || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest<{ marked_read: number }>('/notifications/read-all', {
        method: 'POST',
        token: accessToken,
      });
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
      <Screen scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      </Screen>
    );
  }

  const unreadCount = items.filter((n) => !n.read_at).length;

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      <Card>
        <Text style={[styles.heading, { color: palette.text }]}>Notification Preferences</Text>
        {PREF_LABELS.map((item) => (
          <View key={item.key} style={[styles.prefRow, { borderColor: palette.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.text, fontWeight: '700', fontSize: 13.5 }}>{item.label}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>{item.desc}</Text>
            </View>
            <Switch
              value={prefs[item.key]}
              onValueChange={(v) => void togglePref(item.key, v)}
              trackColor={{ true: palette.primary, false: palette.border }}
            />
          </View>
        ))}
      </Card>

      <Card>
        <View style={styles.headerRow}>
          <Text style={[styles.heading, { color: palette.text, flex: 1 }]}>
            Inbox ({items.length}{unreadCount > 0 ? ` · ${unreadCount} unread` : ''})
          </Text>
          {unreadCount > 0 ? (
            <PrimaryButton title="Mark All Read" variant="secondary" loading={saving} onPress={() => void markAllRead()} />
          ) : null}
        </View>

        {items.length === 0 ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>No notifications yet.</Text>
        ) : (
          items.map((n) => (
            <Pressable
              key={n.id}
              onPress={() => {
                if (!n.read_at) void markRead(n.id);
              }}
              style={[
                styles.noteBox,
                {
                  borderColor: n.read_at ? palette.border : palette.primary,
                  backgroundColor: n.read_at ? palette.surfaceAlt : `${palette.primary}12`,
                },
              ]}
            >
              <Text style={{ color: palette.text, fontWeight: n.read_at ? '600' : '800', fontSize: 13.5 }}>
                {!n.read_at ? '● ' : ''}{n.title}
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>{n.body}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 11 }}>
                {n.category} · {formatTimestampInCollegeTz(n.created_at, user?.college?.timezone)}
                {n.read_at ? ' · Read' : ' · Tap to mark read'}
              </Text>
            </Pressable>
          ))
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  heading: { fontSize: 16, fontWeight: '800' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  prefRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8, borderTopWidth: 1 },
  noteBox: { borderWidth: 1.5, borderRadius: 12, padding: 11, gap: 4 },
});
