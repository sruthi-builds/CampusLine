import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest } from '../api/client';
import { AuthImage } from '../components/AuthImage';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

export const ProfileScreen: React.FC<{
  viewUserId?: string | null;
  onCloseModal?: () => void;
  onOpenAdmin?: () => void;
}> = ({ viewUserId, onCloseModal, onOpenAdmin }) => {
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();
  const isSelf = !viewUserId || viewUserId === user?.id;

  const [profile, setProfile] = useState<any>(null);
  const [notifPrefs, setNotifPrefs] = useState<any>(null);
  const [editing, setEditing] = useState(false);
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      if (isSelf) {
        const [me, np] = await Promise.all([
          apiRequest<any>('/profile/me'),
          apiRequest<any>('/notifications/preferences').catch(() => null),
        ]);
        setProfile(me);
        setHeadline(me.headline || '');
        setBio(me.bio || '');
        setSkillsText(Array.isArray(me.skills) ? me.skills.join(', ') : '');
        setNotifPrefs(np);
      } else {
        const dir = await apiRequest<any[]>('/directory?q=');
        const match = (Array.isArray(dir) ? dir : []).find((p: any) => p.id === viewUserId);
        setProfile(match || { user_id: viewUserId, name: 'Campus Member', role: 'member' });
      }
    } catch {}
  }, [isSelf, viewUserId]);

  useEffect(() => {
    load();
  }, [load]);

  const saveProfile = async () => {
    const skills = skillsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiRequest<any>('/profile/me', {
      method: 'PUT',
      body: {
        headline,
        bio,
        skills,
        certifications: profile?.certifications || [],
        experience: profile?.experience || [],
        internships: profile?.internships || [],
      },
    });
    setProfile((prev: any) => ({ ...prev, ...res }));
    setEditing(false);
    setSavedBanner('Profile saved!');
    setTimeout(() => setSavedBanner(null), 2500);
  };

  const togglePref = async (key: string, val: boolean) => {
    const next = { ...notifPrefs, [key]: val };
    setNotifPrefs(next);
    try {
      await apiRequest('/notifications/preferences', { method: 'PUT', body: next });
    } catch {}
  };

  const content = !profile ? (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.bg }}>
      <ActivityIndicator size="large" color={theme.primary} />
    </View>
  ) : (
    <ScrollView style={{ flex: 1, backgroundColor: theme.bg }} contentContainerStyle={styles.container}>
      {onCloseModal && (
        <TouchableOpacity onPress={onCloseModal} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 }}>
          <Ionicons name="arrow-back" size={22} color={theme.text} />
          <Text style={{ color: theme.text, fontWeight: '800', fontSize: 15 }}>Back</Text>
        </TouchableOpacity>
      )}

      <View style={[styles.heroCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <View style={[styles.coverBand, { backgroundColor: theme.primary }]} />
        <View style={styles.avatarRow}>
          {profile.has_avatar ? (
            <AuthImage
              path={`/profile/avatar/${profile.user_id || profile.id}`}
              style={[styles.bigAvatar, { borderColor: theme.card }]}
              fallbackIcon="person"
            />
          ) : (
            <View style={[styles.bigAvatar, { backgroundColor: theme.bgElevated, borderColor: theme.card }]}>
              <Text style={{ fontSize: 28, fontWeight: '900', color: theme.primary }}>
                {(profile.name || 'U').slice(0, 1).toUpperCase()}
              </Text>
            </View>
          )}
          {isSelf && (
            <TouchableOpacity
              onPress={() => setEditing((v) => !v)}
              style={[styles.pillBtn, { backgroundColor: theme.primarySoft }]}
            >
              <Ionicons name="create-outline" size={16} color={theme.primary} />
              <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>
                {editing ? 'Cancel' : 'Edit Profile'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={{ padding: 16, paddingTop: 6, gap: 4 }}>
          <Text style={{ fontSize: 22, fontWeight: '900', color: theme.text }}>{profile.name}</Text>
          <Text style={{ fontSize: 12.5, color: theme.primary, fontWeight: '800' }}>
            {(profile.role || '').replace('_', ' ').toUpperCase()} {profile.college?.name ? `· ${profile.college.name}` : ''}
          </Text>
          {profile.email ? <Text style={{ fontSize: 12.5, color: theme.textMuted }}>{profile.email}</Text> : null}
          {profile.headline ? <Text style={{ fontSize: 14, color: theme.text, marginTop: 4, fontWeight: '600' }}>{profile.headline}</Text> : null}
          {profile.bio ? <Text style={{ fontSize: 13, color: theme.textMuted, marginTop: 2 }}>{profile.bio}</Text> : null}
        </View>
      </View>

      {savedBanner ? (
        <Text style={{ color: theme.success, fontWeight: '800', marginTop: 10 }}>{savedBanner}</Text>
      ) : null}

      {isSelf && editing && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
          <TextInput value={headline} onChangeText={setHeadline} placeholder="Headline" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
          <TextInput value={bio} onChangeText={setBio} placeholder="Bio" multiline placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, minHeight: 70 }]} />
          <TextInput value={skillsText} onChangeText={setSkillsText} placeholder="Skills (comma-separated)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border }]} />
          <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary }]} onPress={saveProfile}>
            <Text style={{ color: '#FFF', fontWeight: '800' }}>Save Changes</Text>
          </TouchableOpacity>
        </View>
      )}

      {isSelf && Array.isArray(profile.club_positions) && profile.club_positions.length > 0 && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
          <Text style={{ fontWeight: '900', color: theme.text }}>Active Club Positions</Text>
          {profile.club_positions.map((cp: any, idx: number) => (
            <Text key={`${cp.club_id}-${idx}`} style={{ color: theme.textMuted, fontSize: 13 }}>
              • {cp.club_name} — {cp.custom_title || cp.role.replace(/_/g, ' ')}
            </Text>
          ))}
        </View>
      )}

      {isSelf && Array.isArray(profile.skills) && profile.skills.length > 0 && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
          <Text style={{ fontWeight: '900', color: theme.text }}>Skills</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {profile.skills.map((s: string) => (
              <View key={s} style={[styles.chip, { backgroundColor: theme.primarySoft }]}>
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>{s}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {isSelf && onOpenAdmin && (
        <TouchableOpacity style={[styles.btn, { backgroundColor: '#D97706', marginTop: 12 }]} onPress={onOpenAdmin}>
          <Text style={{ color: '#FFF', fontWeight: '900' }}>Open College Administrator Console</Text>
        </TouchableOpacity>
      )}

      {isSelf && notifPrefs && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
          <Text style={{ fontWeight: '900', color: theme.text }}>Notification Preferences</Text>
          {[
            ['in_app_enabled', 'In-app notifications'],
            ['email_enabled', 'Email notifications'],
            ['event_reminders_enabled', 'Event reminders'],
            ['club_updates_enabled', 'Club updates'],
            ['forum_mentions_enabled', 'Forum mentions'],
          ].map(([k, label]) => (
            <View key={k} style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '600' }}>{label}</Text>
              <Switch value={Boolean(notifPrefs[k])} onValueChange={(v) => togglePref(k, v)} />
            </View>
          ))}
        </View>
      )}

      {isSelf && (
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
          <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]} onPress={toggleTheme}>
            <Text style={{ color: theme.text, fontWeight: '800' }}>{theme.isDark ? 'Light Mode' : 'Dark Mode'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btn, { flex: 1, backgroundColor: '#DC2626' }]} onPress={logout}>
            <Text style={{ color: '#FFF', fontWeight: '800' }}>Log Out</Text>
          </TouchableOpacity>
        </View>
      )}
    </ScrollView>
  );

  if (onCloseModal) {
    return (
      <Modal visible animationType="slide" onRequestClose={onCloseModal}>
        {content}
      </Modal>
    );
  }
  return content;
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 48, paddingBottom: 110, maxWidth: 620, width: '100%', alignSelf: 'center' },
  heroCard: { borderRadius: 22, overflow: 'hidden', borderWidth: 1 },
  coverBand: { height: 74 },
  avatarRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', paddingHorizontal: 16, marginTop: -36 },
  bigAvatar: { width: 76, height: 76, borderRadius: 38, borderWidth: 3, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  pillBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999 },
  card: { borderRadius: 18, padding: 16, borderWidth: 1, marginTop: 12 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  chip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  sRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  btn: { paddingVertical: 13, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
