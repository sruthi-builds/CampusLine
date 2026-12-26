import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest, fetchAuthorizedImageDataUrl } from '@/api/client';
import { pickAndUploadImage } from '@/utils/mediaUpload';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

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
  internships?: string[];
  has_avatar?: boolean;
  events_participated: number;
}

const splitLines = (raw: string) =>
  raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Student Library & Passport Office — passport blue, cream, terracotta & embossed gold. */
export default function ProfileScreen() {
  const { accessToken } = useAuth();
  const t = useDestination('profile');

  const [profile, setProfile] = useState<ProfileResp | null>(null);
  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');
  const [skills, setSkills] = useState('');
  const [certs, setCerts] = useState('');
  const [exp, setExp] = useState('');
  const [internships, setInternships] = useState('');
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
      setInternships((p.internships || []).join('\n'));
      if (p.has_avatar) {
        fetchAuthorizedImageDataUrl(`/profile/avatar/${p.user_id}`, accessToken)
          .then(setAvatarUri)
          .catch(() => setAvatarUri(null));
      } else {
        setAvatarUri(null);
      }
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
          internships: splitLines(internships),
        }),
      });
      setFeedback('Passport updated!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <DestinationScreen theme="profile" scroll={false}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={t.accent} />
        </View>
      </DestinationScreen>
    );
  }

  return (
    <DestinationScreen
      theme="profile"
      kicker="Student Library & Passport Office"
      title="Campus Passport"
      subtitle="Your verified academic identity, skills, and stamped event journey."
      refreshing={loading}
      onRefresh={() => void load()}
    >
      {error ? <DestBanner theme="profile" tone="error" text={error} /> : null}
      {feedback ? <DestBanner theme="profile" tone="success" text={feedback} /> : null}

      {profile ? (
        <DestPanel theme="profile">
          <View style={styles.avatarRow}>
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatar} />
            ) : (
              <View style={[styles.avatarPlaceholder, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
                <Text style={{ color: t.accent, fontWeight: '900', fontSize: 22 }}>
                  {(profile.name || 'U').slice(0, 1).toUpperCase()}
                </Text>
              </View>
            )}
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.name, { color: t.text, fontFamily: SERIF_FONT }]}>{profile.name}</Text>
              <DestBadge theme="profile" label={`${profile.events_participated} Stamps`} tone="secondary" />
            </View>
          </View>
          <DestButton
            theme="profile"
            title="Upload Profile Photo"
            variant="secondary"
            loading={saving}
            onPress={async () => {
              if (!accessToken) return;
              setSaving(true);
              setError(null);
              try {
                const up = await pickAndUploadImage('/profile/avatar', accessToken, [1, 1]);
                if (up) {
                  setFeedback('Profile photo updated (EXIF stripped & encrypted).');
                  await load();
                }
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Photo upload failed.');
              } finally {
                setSaving(false);
              }
            }}
          />
          <Text style={{ color: t.accent, fontWeight: '700', fontSize: 14 }}>
            {profile.headline || 'Add a headline to stand out for teams'}
          </Text>
          <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
            {profile.email} · {profile.role}
          </Text>
        </DestPanel>
      ) : null}

      <DestPanel theme="profile">
        <Text style={[styles.label, { color: t.accent }]}>Headline</Text>
        <TextInput
          value={headline}
          onChangeText={setHeadline}
          placeholder="CS Sophomore · Full-Stack & ML"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <Text style={[styles.label, { color: t.accent }]}>Bio</Text>
        <TextInput
          value={bio}
          onChangeText={setBio}
          multiline
          placeholder="Tell teammates about what you love building"
          placeholderTextColor={t.textMuted}
          style={[styles.input, styles.multiline, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <Text style={[styles.label, { color: t.accent }]}>Skills (comma-separated)</Text>
        <TextInput
          value={skills}
          onChangeText={setSkills}
          placeholder="Python, React Native, UI/UX"
          placeholderTextColor={t.textMuted}
          style={[styles.input, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <Text style={[styles.label, { color: t.accent }]}>Certifications (one per line)</Text>
        <TextInput
          value={certs}
          onChangeText={setCerts}
          multiline
          placeholder="AWS Cloud Practitioner"
          placeholderTextColor={t.textMuted}
          style={[styles.input, styles.multiline, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <Text style={[styles.label, { color: t.accent }]}>Experience (one per line)</Text>
        <TextInput
          value={exp}
          onChangeText={setExp}
          multiline
          placeholder="Tech Club Hackathon Lead 2026"
          placeholderTextColor={t.textMuted}
          style={[styles.input, styles.multiline, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <Text style={[styles.label, { color: t.accent }]}>Internships (one per line)</Text>
        <TextInput
          value={internships}
          onChangeText={setInternships}
          multiline
          placeholder="Software Engineering Intern — Acme Corp (Summer 2026)"
          placeholderTextColor={t.textMuted}
          style={[styles.input, styles.multiline, { backgroundColor: t.surfaceAlt, borderColor: t.border, color: t.text }]}
        />

        <DestButton theme="profile" title="Save Passport" loading={saving} onPress={() => void save()} />
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  name: { fontSize: 23, fontWeight: '900' },
  label: { fontSize: 12.5, fontWeight: '800', letterSpacing: 0.4 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  multiline: { minHeight: 74, textAlignVertical: 'top' },
  avatarRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 64, height: 64, borderRadius: 32 },
  avatarPlaceholder: { width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
