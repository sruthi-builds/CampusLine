import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface ProfileResp {
  user_id: string;
  name: string;
  email: string;
  role: string;
  headline: string;
  bio: string;
  skills: string[];
  certifications: string[];
  experience: string[];
  events_participated: number;
}

const splitLines = (raw: string) =>
  raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

export default function ProfileScreen() {
  const { accessToken } = useAuth();
  const { palette } = useTheme();

  const [profile, setProfile] = useState<ProfileResp | null>(null);
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');
  const [skills, setSkills] = useState('');
  const [certs, setCerts] = useState('');
  const [exp, setExp] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    try {
      const p = await apiRequest<ProfileResp>('/profile/me', { token: accessToken });
      setProfile(p);
      setHeadline(p.headline);
      setBio(p.bio);
      setSkills(p.skills.join(', '));
      setCerts(p.certifications.join('\n'));
      setExp(p.experience.join('\n'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load profile.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!accessToken || saving) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/profile/me', {
        method: 'PUT',
        token: accessToken,
        body: JSON.stringify({
          headline: headline.trim(),
          bio: bio.trim(),
          skills: splitLines(skills),
          certifications: splitLines(certs),
          experience: splitLines(exp),
        }),
      });
      setFeedback('Profile updated!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Screen scroll={false}>
        <View style={styles.center}><ActivityIndicator size="large" color={palette.primary} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      {error ? <Banner tone="error" text={error} /> : null}
      {feedback ? <Banner tone="success" text={feedback} /> : null}

      {profile ? (
        <Card>
          <Text style={[styles.name, { color: palette.text }]}>{profile.name}</Text>
          <Text style={{ color: palette.primary, fontWeight: '700' }}>
            {profile.headline || 'Add a headline to stand out for teams'}
          </Text>
          <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
            {profile.email} · {profile.role} · {profile.events_participated} confirmed events
          </Text>
        </Card>
      ) : null}

      <Card>
        <Text style={[styles.label, { color: palette.text }]}>Headline</Text>
        <TextInput value={headline} onChangeText={setHeadline} placeholder="CS Sophomore · Full-Stack & ML" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />

        <Text style={[styles.label, { color: palette.text }]}>Bio</Text>
        <TextInput value={bio} onChangeText={setBio} multiline placeholder="Tell teammates about what you love building" placeholderTextColor={palette.textMuted} style={[styles.input, styles.multiline, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />

        <Text style={[styles.label, { color: palette.text }]}>Skills (comma-separated)</Text>
        <TextInput value={skills} onChangeText={setSkills} placeholder="Python, React Native, UI/UX" placeholderTextColor={palette.textMuted} style={[styles.input, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />

        <Text style={[styles.label, { color: palette.text }]}>Certifications (one per line)</Text>
        <TextInput value={certs} onChangeText={setCerts} multiline placeholder="AWS Cloud Practitioner" placeholderTextColor={palette.textMuted} style={[styles.input, styles.multiline, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />

        <Text style={[styles.label, { color: palette.text }]}>Experience (one per line)</Text>
        <TextInput value={exp} onChangeText={setExp} multiline placeholder="Tech Club Hackathon Lead 2026" placeholderTextColor={palette.textMuted} style={[styles.input, styles.multiline, { backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }]} />

        <PrimaryButton title="Save Profile" loading={saving} onPress={() => void save()} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  name: { fontSize: 22, fontWeight: '900' },
  label: { fontSize: 13, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  multiline: { minHeight: 74, textAlignVertical: 'top' },
});
