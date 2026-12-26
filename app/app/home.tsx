import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  created_at: string;
}

export default function HomeScreen() {
  const { user, accessToken, logout } = useAuth();
  const { palette, resolved, toggle } = useTheme();
  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [reportTarget, setReportTarget] = useState<DirectoryUser | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    if (!accessToken) return;
    const notes = await apiRequest<NotificationRow[]>('/notifications', { token: accessToken });
    setNotifications(notes);
  }, [accessToken]);

  const searchDir = useCallback(async () => {
    if (!accessToken || !user || user.role === 'founder' || user.status !== 'active') return;
    const rows = await apiRequest<DirectoryUser[]>(
      `/directory?q=${encodeURIComponent(query.trim())}`,
      { token: accessToken }
    );
    setDirectory(rows.filter((u) => u.id !== user.id));
  }, [accessToken, query, user]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const submitReport = async () => {
    if (!reportTarget || !accessToken) return;
    setFeedback(null);
    await apiRequest('/reports', {
      method: 'POST',
      token: accessToken,
      body: JSON.stringify({
        target_user_id: reportTarget.id,
        reason: reportReason.trim() || 'Suspected non-college account',
      }),
    });
    setFeedback(`Reported ${reportTarget.name} to founders.`);
    setReportTarget(null);
    setReportReason('');
  };

  if (!user) return null;

  return (
    <Screen>
      <View style={styles.topRow}>
        <Text style={[styles.name, { color: palette.text }]}>Hello, {user.name}</Text>
        <PrimaryButton
          title={resolved === 'dark' ? 'Day Mode' : 'Night Mode'}
          variant="secondary"
          onPress={toggle}
        />
      </View>

      <Card>
        <Text style={[styles.subTitle, { color: palette.text }]}>Verified Account Summary</Text>
        <Text style={{ color: palette.textMuted, fontSize: 13.5, lineHeight: 20 }}>
          Email: {user.email}{'\n'}
          Role: {user.role}{'\n'}
          Status: {user.status}{'\n'}
          {user.college ? `College: ${user.college.name} (${user.college.timezone})` : 'Scope: Platform Founder'}
        </Text>
        {user.student_profile ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>
            {user.student_profile.reg_number} · {user.student_profile.stream} · Batch {user.student_profile.batch}
          </Text>
        ) : null}
        {user.faculty_profile ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>
            {user.faculty_profile.title || ''} {user.faculty_profile.designation} · {user.faculty_profile.department}
          </Text>
        ) : null}
        {user.role === 'founder' ? (
          <PrimaryButton title="Open Founder Dashboard" onPress={() => router.push('/founder')} />
        ) : null}
      </Card>

      {feedback ? <Banner text={feedback} tone="success" /> : null}

      {user.role !== 'founder' && user.status === 'active' ? (
        <Card>
          <Text style={[styles.subTitle, { color: palette.text }]}>CampusLine Hub</Text>
          <PrimaryButton
            title="Explore Clubs Counter"
            onPress={() => router.push('/(student)/clubs')}
          />
          <PrimaryButton
            title="Events Ferris Wheel"
            variant="secondary"
            onPress={() => router.push('/(student)/events')}
          />
          <PrimaryButton
            title="Ticket Wallet & QR Passes"
            variant="secondary"
            onPress={() => router.push('/(student)/wallet')}
          />
          <PrimaryButton
            title="Event Calendar"
            variant="secondary"
            onPress={() => router.push('/(student)/calendar')}
          />
          <PrimaryButton
            title="College Fests & Passes"
            variant="secondary"
            onPress={() => router.push('/(student)/fests')}
          />
          <PrimaryButton
            title="Teammate Finder"
            variant="secondary"
            onPress={() => router.push('/(student)/teammates')}
          />
          <PrimaryButton
            title="Direct Messages"
            variant="secondary"
            onPress={() => router.push('/(student)/messages')}
          />
          <PrimaryButton
            title="My Extended Profile"
            variant="secondary"
            onPress={() => router.push('/(student)/profile')}
          />
          <PrimaryButton
            title="Notifications & Preferences"
            variant="secondary"
            onPress={() => router.push('/(student)/notifications')}
          />
          {user.role === 'faculty_mgmt' ? (
            <>
              <PrimaryButton
                title="Manage Clubs & Handovers"
                variant="secondary"
                onPress={() => router.push('/(manage)/manage-clubs')}
              />
              <PrimaryButton
                title="Manage Events & QR Check-In"
                variant="secondary"
                onPress={() => router.push('/(manage)/manage-events')}
              />
            </>
          ) : null}
        </Card>
      ) : null}

      {user.role !== 'founder' && user.status === 'active' ? (
        <Card>
          <Text style={[styles.subTitle, { color: palette.text }]}>
            College Directory & Safety Reporting
          </Text>
          <Field
            label="Search users in your college"
            value={query}
            onChangeText={setQuery}
            placeholder="Name or college email"
          />
          <PrimaryButton title="Search Directory" variant="secondary" onPress={searchDir} />
          {directory.map((d) => (
            <View key={d.id} style={[styles.row, { borderColor: palette.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: palette.text, fontWeight: '600' }}>{d.name}</Text>
                <Text style={{ color: palette.textMuted, fontSize: 12 }}>
                  {d.email} · {d.role}
                </Text>
              </View>
              <PrimaryButton
                title="Report"
                variant="danger"
                onPress={() => setReportTarget(d)}
              />
            </View>
          ))}
          {reportTarget ? (
            <Card>
              <Text style={{ color: palette.text, fontWeight: '700' }}>
                Report {reportTarget.name}
              </Text>
              <Field
                label="Reason"
                value={reportReason}
                onChangeText={setReportReason}
                placeholder="Suspected not belonging to college"
              />
              <PrimaryButton title="Submit Report to Founders" variant="danger" onPress={submitReport} />
            </Card>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <View style={styles.topRow}>
          <Text style={[styles.subTitle, { color: palette.text, flex: 1 }]}>
            Notifications ({notifications.length})
          </Text>
          {user.role !== 'founder' && user.status === 'active' ? (
            <PrimaryButton
              title="Inbox & Settings"
              variant="secondary"
              onPress={() => router.push('/(student)/notifications')}
            />
          ) : null}
        </View>
        {notifications.length === 0 ? (
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>No notifications yet.</Text>
        ) : (
          notifications.slice(0, 6).map((n) => (
            <View key={n.id} style={[styles.note, { borderColor: palette.border }]}>
              <Text style={{ color: palette.text, fontWeight: '700', fontSize: 13 }}>{n.title}</Text>
              <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>{n.body}</Text>
            </View>
          ))
        )}
      </Card>

      <Banner
        tone="info"
        text="Live modules: Accounts & ID Verification, Clubs Counter & Governance, Open Join & Applications, Student Coordinator Desk, Events Ferris Wheel, Razorpay Test Payments, Waitlists, Wallet & Signed QR Attendance/OD."
      />

      <PrimaryButton
        title="Log Out"
        variant="secondary"
        onPress={async () => {
          await logout();
          router.replace('/');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  name: { fontSize: 22, fontWeight: '800', flex: 1 },
  subTitle: { fontSize: 15, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 10, borderTopWidth: 1 },
  note: { paddingTop: 8, borderTopWidth: 1, gap: 2 },
});
