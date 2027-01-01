import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, formatCollegeTime, getUserTimezone } from '../api/http';
import { IMAGE_UPLOAD_RULE, pickLocalFile } from '../api/multipart';
import { festsSocialApi, ProfileMeOut } from '../api/services/festsSocialApi';
import { clubsApi } from '../api/services/clubsApi';
import { notificationsApi } from '../api/services/notificationsApi';
import type { NotificationPreferencesOut, UserStatus } from '../api/types';
import { AuthImage } from '../components/AuthImage';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { QrCodeSvg } from '../components/QrCodeSvg';
import { useAuth } from '../context/AuthContext';
import { useGraphicsSettings } from '../context/GraphicsSettingsContext';
import { useTheme } from '../theme/ThemeContext';

const STATUS_COPY: Record<UserStatus, { label: string; color: string; note: string }> = {
  active: { label: 'Active', color: '#059669', note: 'Your account is fully verified.' },
  pending_id: { label: 'ID required', color: '#D97706', note: 'Upload your college ID to unlock campus features.' },
  id_review: { label: 'ID under review', color: '#0EA5E9', note: 'Your ID is being reviewed by your college.' },
  retake: { label: 'Retake ID photo', color: '#D97706', note: 'Your ID photo needs to be retaken.' },
  rejected: { label: 'ID rejected', color: '#DC2626', note: 'Your ID was rejected. Contact your college administrator.' },
  disabled: { label: 'Disabled', color: '#DC2626', note: 'Your account is disabled.' },
  graduated: { label: 'Graduated', color: '#64748B', note: 'Your account has been archived after graduation.' },
  pending_activation: { label: 'Activation pending', color: '#D97706', note: 'Check your email for the activation link.' },
};

const ROLE_LABEL: Record<string, string> = {
  student: 'Student',
  faculty: 'Faculty / Management',
  college_admin: 'College Administrator',
  founder: 'Founder',
};

const PREF_ROWS: { k: keyof NotificationPreferencesOut; l: string }[] = [
  { k: 'in_app_enabled', l: 'In-app notifications' },
  { k: 'email_enabled', l: 'Email notifications' },
  { k: 'event_reminders_enabled', l: 'Event reminders' },
  { k: 'club_updates_enabled', l: 'Club updates' },
  { k: 'forum_mentions_enabled', l: 'Forum mentions' },
];

const toLines = (v: string[]) => v.join('\n');
const fromLines = (t: string) =>
  t
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * P1 Profile (Backend V1): `GET/PUT /profile/me`, `POST /profile/avatar`, `GET /profile/avatar/{user_id}`,
 * `GET/PUT /notifications/preferences` (5 keys). Plus the existing HIGH/ULTRA 3D graphics controls.
 * Backend V1 exposes NO endpoint to view other users' profiles, so this screen is self-only.
 * `PUT /profile/me` replaces all five lists, so every save sends the full set.
 */
export const ProfileScreen: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const { user, logout, offlineMode, refreshUser } = useAuth();
  const insets = useSafeAreaInsets();
  const {
    profile: gfxProfile,
    shadowSoftness,
    gyroEnabled,
    soundEnabled,
    soundVolume,
    setProfile: setGfxProfile,
    setShadowSoftness,
    setGyroEnabled,
    setSoundEnabled,
    setSoundVolume,
  } = useGraphicsSettings();

  const role = user?.role;
  const tz = getUserTimezone(user);
  const isFounder = role === 'founder';
  const canEditProfile = Boolean(user) && !isFounder && user!.status === 'active';

  const [profile, setProfile] = useState<ProfileMeOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<NotificationPreferencesOut | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [prefsBusy, setPrefsBusy] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');
  const [skills, setSkills] = useState('');
  const [certs, setCerts] = useState('');
  const [exp, setExp] = useState('');
  const [interns, setInterns] = useState('');
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  const [avatarTick, setAvatarTick] = useState(0);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const flash = (ok: boolean, text: string) => {
    setBanner({ ok, text });
    setTimeout(() => setBanner(null), 3500);
  };

  const hydrate = (p: ProfileMeOut) => {
    setHeadline(p.headline || '');
    setBio(p.bio || '');
    setSkills(toLines(p.skills || []));
    setCerts(toLines(p.certifications || []));
    setExp(toLines(p.experience || []));
    setInterns(toLines(p.internships || []));
  };

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setLoadError(null);
    try {
      if (!isFounder) {
        const p = await festsSocialApi.getMyProfile();
        setProfile(p);
        hydrate(p);
      }
      try {
        setPrefs(await notificationsApi.getPreferences());
        setPrefsError(null);
      } catch (e: any) {
        setPrefsError(e?.message || 'Could not load notification preferences.');
      }
    } catch (e: any) {
      setLoadError(
        e instanceof ApiError && e.isNetworkError
          ? 'You appear to be offline. Profile details need a connection.'
          : e?.message || 'Could not load your profile.'
      );
    } finally {
      setLoading(false);
    }
  }, [user, isFounder]);

  useEffect(() => {
    load();
  }, [load]);

  const saveProfile = async () => {
    setSaving(true);
    try {
      await festsSocialApi.updateMyProfile({
        headline: headline.trim().slice(0, 160),
        bio: bio.trim().slice(0, 2000),
        skills: fromLines(skills).slice(0, 30),
        certifications: fromLines(certs).slice(0, 30),
        experience: fromLines(exp).slice(0, 30),
        internships: role === 'college_admin' ? [] : fromLines(interns).slice(0, 30),
      });
      const fresh = await festsSocialApi.getMyProfile();
      setProfile(fresh);
      hydrate(fresh);
      setEditing(false);
      flash(true, 'Profile updated.');
    } catch (e: any) {
      flash(false, e?.message || 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  };

  const changeAvatar = async () => {
    setAvatarBusy(true);
    try {
      const f = await pickLocalFile({
        acceptWeb: 'image/jpeg,image/png,image/webp',
        mimeTypesNative: ['image/jpeg', 'image/png', 'image/webp'],
      });
      if (!f) return;
      if (typeof f.size === 'number' && f.size > IMAGE_UPLOAD_RULE.maxBytes) {
        flash(false, 'Image is larger than the 10 MB limit.');
        return;
      }
      await festsSocialApi.uploadMyAvatar(f);
      const fresh = await festsSocialApi.getMyProfile();
      setProfile(fresh);
      setAvatarTick((n) => n + 1); // forces AuthImage refetch past any cache
      flash(true, 'Profile photo updated. Your college ID photo was not changed.');
    } catch (e: any) {
      const msg =
        e instanceof ApiError && e.status === 401
          ? 'Your session expired. Please sign in again.'
          : e instanceof ApiError && e.status === 403
            ? 'Your account is not allowed to change the photo right now.'
            : e?.message || 'Photo upload failed.';
      flash(false, msg);
    } finally {
      setAvatarBusy(false);
    }
  };

  const togglePref = async (key: keyof NotificationPreferencesOut, val: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    const next = { ...prefs, [key]: val }; // PUT requires all five keys
    setPrefs(next);
    setPrefsBusy(key);
    try {
      setPrefs(await notificationsApi.updatePreferences(next));
      setPrefsError(null);
    } catch (e: any) {
      setPrefs(prev);
      setPrefsError(e?.message || 'Could not save that preference.');
    } finally {
      setPrefsBusy(null);
    }
  };

  const [identityQr, setIdentityQr] = useState<string | null>(null);
  const [identityQrLoading, setIdentityQrLoading] = useState(false);

  const loadIdentityQr = useCallback(async () => {
    if (!user || user.role !== 'student') return;
    setIdentityQrLoading(true);
    try {
      const res = await clubsApi.getMyStudentIdentityQr();
      setIdentityQr(res.qr_payload);
    } catch {
      setIdentityQr(null);
    } finally {
      setIdentityQrLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadIdentityQr();
  }, [loadIdentityQr]);

  const statusInfo = user ? STATUS_COPY[user.status] : null;

  const field = (label: string, value: string, set: (v: string) => void, hint: string, max: number, multiline = true) => (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.textMuted, fontSize: 11.5, fontWeight: '800' }}>
        {label} <Text style={{ fontWeight: '600' }}>({hint})</Text>
      </Text>
      <TextInput
        value={value}
        onChangeText={set}
        maxLength={max}
        multiline={multiline}
        placeholderTextColor={theme.textMuted}
        style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated, minHeight: multiline ? 64 : undefined }]}
      />
    </View>
  );

  const content = !user ? null : (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[
        styles.container,
        {
          paddingTop: Platform.OS === 'web' ? 20 : Math.max(insets.top + 10, 50),
          paddingBottom: Math.max(insets.bottom, 12) + 108,
        },
      ]}
    >
      {offlineMode && (
        <Text style={{ color: theme.warning, fontWeight: '800', fontSize: 12 }}>
          Offline mode — editing is disabled until you reconnect.
        </Text>
      )}
      {banner && (
        <Text style={{ color: banner.ok ? theme.success : theme.danger, fontWeight: '800' }}>{banner.text}</Text>
      )}

      <View style={[styles.heroCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <View style={[styles.coverBand, { backgroundColor: theme.primary }]} />
        <View style={styles.avatarRow}>
          <TouchableOpacity
            disabled={!canEditProfile || avatarBusy || offlineMode || profile?.can_replace_avatar === false}
            onPress={changeAvatar}
            style={[styles.bigAvatar, { backgroundColor: theme.bgElevated, borderColor: theme.card }]}
          >
            {profile?.has_avatar ? (
              <AuthImage
                path={festsSocialApi.getAvatarPath(user.id)}
                cacheKey={`avatar-${avatarTick}`}
                style={{ width: 64, height: 64, borderRadius: 32 }}
              />
            ) : (
              <Text style={{ fontSize: 28, fontWeight: '900', color: theme.primary }}>
                {(user.name || 'U').slice(0, 1).toUpperCase()}
              </Text>
            )}
            {avatarBusy && (
              <View style={styles.avatarBusy}>
                <ActivityIndicator color="#FFF" />
              </View>
            )}
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {canEditProfile && !offlineMode && (
              <TouchableOpacity
                onPress={() => {
                  if (editing && profile) hydrate(profile);
                  setEditing((v) => !v);
                }}
                style={[styles.pillBtn, { backgroundColor: theme.primarySoft }]}
              >
                <Ionicons name="create-outline" size={16} color={theme.primary} />
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>{editing ? 'Cancel' : 'Edit Profile'}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={toggleTheme} style={[styles.pillBtn, { backgroundColor: theme.primarySoft }]}>
              <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={16} color={theme.accent} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={{ paddingHorizontal: 18, paddingBottom: 18 }}>
          <Text style={{ fontSize: 22, fontWeight: '900', color: theme.text }}>{user.name}</Text>
          <Text style={{ fontSize: 13.5, fontWeight: '700', color: theme.primary, marginTop: 2 }}>
            {profile?.headline ||
              (user.student_profile
                ? `${user.student_profile.stream} · Batch ${user.student_profile.batch}`
                : user.faculty_profile
                  ? `${user.faculty_profile.designation} · ${user.faculty_profile.department}`
                  : ROLE_LABEL[user.role])}
          </Text>
          <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 4 }}>
            {user.college?.name ? `${user.college.name} · ` : ''}
            {user.email}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <View style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
              <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 11 }}>
                {ROLE_LABEL[user.role] || user.role}
                {user.is_college_admin && user.role !== 'college_admin' ? ' · Admin' : ''}
              </Text>
            </View>
            {statusInfo && (
              <View style={[styles.badge, { backgroundColor: statusInfo.color + '22' }]}>
                <Text style={{ color: statusInfo.color, fontWeight: '900', fontSize: 11 }}>{statusInfo.label}</Text>
              </View>
            )}
          </View>
          {statusInfo && user.status !== 'active' && (
            <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 8 }}>
              {user.status === 'disabled' && user.disabled_reason ? `${statusInfo.note} Reason: ${user.disabled_reason}` : statusInfo.note}
            </Text>
          )}
          {user.student_profile && (
            <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 8 }}>
              Reg {user.student_profile.reg_number} · Grad {user.student_profile.grad_year}
              {user.student_profile.class_section ? ` · ${user.student_profile.class_section}` : ''}
            </Text>
          )}
          <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 4 }}>
            Member since {formatCollegeTime(user.created_at, tz, 'date')}
          </Text>
          {profile?.id_photo_locked && (
            <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 4 }}>
              Your college ID photo is locked and private. This profile photo is separate.
            </Text>
          )}

          {user.role === 'student' && (
            <View
              style={{
                marginTop: 14,
                padding: 14,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.bg,
                alignItems: 'center',
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  width: '100%',
                }}
              >
                <Text
                  style={{
                    flex: 1,
                    flexShrink: 1,
                    minWidth: 0,
                    fontSize: 12.5,
                    fontWeight: '900',
                    color: theme.text,
                  }}
                >
                  CampusLine Student Identity QR
                </Text>
                <TouchableOpacity
                  onPress={() => void loadIdentityQr()}
                  accessibilityRole="button"
                  accessibilityLabel="Refresh Student Identity QR"
                  hitSlop={6}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    minHeight: 32,
                    borderRadius: 999,
                    backgroundColor: theme.primarySoft,
                    flexShrink: 0,
                  }}
                >
                  <Ionicons name="refresh" size={13} color={theme.primary} />
                  <Text numberOfLines={1} style={{ fontSize: 11.5, fontWeight: '800', color: theme.primary }}>
                    Refresh
                  </Text>
                </TouchableOpacity>
              </View>
              {identityQrLoading ? (
                <ActivityIndicator color={theme.primary} />
              ) : identityQr ? (
                <>
                  <View style={{ padding: 10, borderRadius: 12, backgroundColor: '#FFFFFF' }}>
                    <QrCodeSvg value={identityQr} size={164} />
                  </View>
                  <Text style={{ fontSize: 11, color: theme.textMuted, textAlign: 'center' }}>
                    Show this signed QR to an authorized Club Head for instant identity &amp; college ID verification.
                  </Text>
                </>
              ) : (
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                  Identity QR is available once your student account is active.
                </Text>
              )}
            </View>
          )}

          {profile?.bio && !editing ? (
            <Text style={{ color: theme.text, fontSize: 13.5, marginTop: 10, lineHeight: 20 }}>{profile.bio}</Text>
          ) : null}

          {editing && canEditProfile && (
            <View style={{ gap: 10, marginTop: 12 }}>
              {field('Headline', headline, setHeadline, 'max 160 chars', 160, false)}
              {field('About', bio, setBio, 'max 2000 chars', 2000)}
              {field('Skills', skills, setSkills, 'one per line, up to 30', 400)}
              {field('Certifications', certs, setCerts, 'one per line, up to 30', 1500)}
              {field('Experience', exp, setExp, 'one per line, up to 30', 1500)}
              {role !== 'college_admin' && field('Internships', interns, setInterns, 'one per line, up to 30', 1500)}
              <TouchableOpacity
                disabled={saving}
                style={[styles.saveBtn, { backgroundColor: theme.primary, opacity: saving ? 0.6 : 1 }]}
                onPress={saveProfile}
              >
                {saving ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '800' }}>Save Profile Changes</Text>}
              </TouchableOpacity>
            </View>
          )}
          {!canEditProfile && !isFounder && (
            <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 10 }}>
              Profile editing unlocks once your account is active.
            </Text>
          )}
        </View>
      </View>

      {loading && !profile && !isFounder && <ActivityIndicator color={theme.primary} />}
      {loadError && (
        <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={{ padding: 12, gap: 6 }}>
          <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>{loadError}</Text>
          <TouchableOpacity onPress={load}>
            <Text style={{ color: theme.primary, fontWeight: '900' }}>Retry</Text>
          </TouchableOpacity>
        </LiquidGlassCard>
      )}

      {profile && (
        <>
          {[
            { t: 'Skills', v: profile.skills, icon: '🛠' },
            { t: 'Experience', v: profile.experience, icon: '🚀' },
            ...(role !== 'college_admin' ? [{ t: 'Internships', v: profile.internships, icon: '💼' }] : []),
            { t: 'Certifications', v: profile.certifications, icon: '🏅' },
          ]
            .filter((s) => s.v && s.v.length > 0)
            .map((s) => (
              <View key={s.t} style={[styles.sectionCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 6 }]}>
                <Text style={[styles.secHead, { color: theme.text }]}>{s.t}</Text>
                {s.t === 'Skills' ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {s.v.map((x, i) => (
                      <View key={`${x}-${i}`} style={[styles.skillPill, { backgroundColor: theme.primarySoft }]}>
                        <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>{x}</Text>
                      </View>
                    ))}
                  </View>
                ) : (
                  s.v.map((x, i) => (
                    <Text key={`${x}-${i}`} style={{ color: theme.text, fontSize: 13 }}>
                      {s.icon} {x}
                    </Text>
                  ))
                )}
              </View>
            ))}

          <View style={[styles.sectionCard, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
            <Text style={[styles.secHead, { color: theme.text }]}>Campus Roles &amp; Participation</Text>
            <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
              Events attended (confirmed): {profile.events_participated}
            </Text>
            {profile.active_appointments.map((a) => (
              <Text key={a.id} style={{ color: theme.text, fontSize: 13 }}>
                🏛 {a.position} <Text style={{ color: theme.textMuted }}>({a.status})</Text>
              </Text>
            ))}
            {profile.club_positions.map((r) => (
              <Text key={`${r.club_id}-${r.role}`} style={{ color: theme.text, fontSize: 13 }}>
                🎫 {r.club_name} — <Text style={{ fontWeight: '800', color: theme.primary }}>{r.custom_title || r.role.replace(/_/g, ' ')}</Text>
              </Text>
            ))}
            {profile.vertical_memberships.map((v) => (
              <Text key={v.vertical_id} style={{ color: theme.text, fontSize: 13 }}>
                🧩 {v.club_name} · {v.vertical_name} — <Text style={{ fontWeight: '800' }}>{v.position}</Text>
              </Text>
            ))}
            {profile.active_appointments.length === 0 &&
              profile.club_positions.length === 0 &&
              profile.vertical_memberships.length === 0 && (
                <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No current club roles or appointments.</Text>
              )}
            {(profile.historical_club_positions.length > 0 ||
              profile.historical_vertical_memberships.length > 0 ||
              profile.historical_appointments.length > 0) && (
              <View style={{ marginTop: 6, gap: 4 }}>
                <Text style={{ color: theme.textMuted, fontWeight: '800', fontSize: 11.5 }}>HISTORY</Text>
                {profile.historical_club_positions.map((h, i) => (
                  <Text key={`hc${i}`} style={{ color: theme.textMuted, fontSize: 12 }}>
                    {h.club_name} — {h.custom_title || h.role.replace(/_/g, ' ')}
                    {h.removed_at ? ` · ended ${formatCollegeTime(h.removed_at, tz, 'date')}` : ''}
                  </Text>
                ))}
                {profile.historical_vertical_memberships.map((h, i) => (
                  <Text key={`hv${i}`} style={{ color: theme.textMuted, fontSize: 12 }}>
                    {h.club_name} · {h.vertical_name} — {h.position} ({h.status})
                  </Text>
                ))}
                {profile.historical_appointments.map((h) => (
                  <Text key={h.id} style={{ color: theme.textMuted, fontSize: 12 }}>
                    {h.position} ({h.status})
                  </Text>
                ))}
              </View>
            )}
          </View>
        </>
      )}

      {/* Global 3D Graphics Engine & Appearance Settings (HIGH / ULTRA + Independent PCF + Gyro + Spatial Audio) */}
      {(
        <LiquidGlassCard isDark={theme.isDark} radius={24} contentStyle={{ padding: 16, gap: 12 }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <View style={{ flex: 1, minWidth: 145 }}>
              <Text style={{ fontSize: 10, fontWeight: '900', color: theme.accent, letterSpacing: 1.0 }}>
                APPEARANCE &amp; 3D ENGINE
              </Text>
              <Text style={[styles.secHead, { color: theme.text, marginBottom: 0 }]}>Graphics Quality</Text>
            </View>
            <TouchableOpacity
              onPress={toggleTheme}
              style={[styles.pillBtn, { backgroundColor: theme.primarySoft, flexShrink: 0 }]}
            >
              <Ionicons name={theme.isDark ? 'moon' : 'sunny'} size={15} color={theme.accent} />
              <Text numberOfLines={1} style={{ color: theme.text, fontWeight: '800', fontSize: 11.5 }}>
                {theme.isDark ? 'Night Gold' : 'Morning Silver'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Two Interactive HIGH / ULTRA Selection Cards with Clear Active State (Part 6) */}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {[
              {
                key: 'high' as const,
                title: 'HIGH',
                subtitle: '1024px PCF · Balanced Reflections · 60 FPS Target',
                icon: 'speedometer-outline' as const,
                accent: '#0EA5E9',
              },
              {
                key: 'ultra' as const,
                title: 'ULTRA',
                subtitle: '2048px Soft PCF · Max Reflections · Full Post-FX',
                icon: 'sparkles' as const,
                accent: '#F59E0B',
              },
            ].map((opt) => {
              const active = gfxProfile === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => setGfxProfile(opt.key)}
                  activeOpacity={0.86}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${opt.title} 3D graphics quality`}
                  style={[
                    styles.gfxCard,
                    {
                      backgroundColor: active
                        ? theme.isDark
                          ? 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(2, 132, 199, 0.12)'
                        : theme.bgElevated,
                      borderColor: active ? opt.accent : theme.border,
                      borderWidth: active ? 2 : 1,
                    },
                  ]}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <Ionicons name={opt.icon} size={18} color={active ? opt.accent : theme.textMuted} />
                    {active && (
                      <View style={{ backgroundColor: opt.accent, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 }}>
                        <Text style={{ color: '#0F172A', fontWeight: '900', fontSize: 9 }}>ACTIVE</Text>
                      </View>
                    )}
                  </View>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text, marginTop: 6 }}>{opt.title}</Text>
                  <Text style={{ fontSize: 10.5, color: theme.textMuted, marginTop: 2, lineHeight: 14 }}>
                    {opt.subtitle}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Independent Shadow Softness (PCF Filter Radius) */}
          <View style={[styles.switchRow, { flexWrap: 'wrap' }]}>
            <View style={{ flex: 1, minWidth: 150 }}>
              <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>PCF Shadow Softness</Text>
              <Text style={{ color: theme.textMuted, fontSize: 11 }}>Independent from shadow resolution</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 6, flexShrink: 0 }}>
              {(['soft', 'crisp'] as const).map((mode) => (
                <TouchableOpacity
                  key={mode}
                  onPress={() => setShadowSoftness(mode)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 999,
                    backgroundColor: shadowSoftness === mode ? theme.primary : theme.bgElevated,
                    borderWidth: 1,
                    borderColor: shadowSoftness === mode ? theme.primary : theme.border,
                  }}
                >
                  <Text style={{ color: shadowSoftness === mode ? '#FFF' : theme.text, fontSize: 11, fontWeight: '800' }}>
                    {mode === 'soft' ? 'Soft PCF' : 'Crisp PCF'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          <View style={styles.switchRow}>
            <Text style={{ color: theme.text, fontSize: 13, flex: 1, minWidth: 0 }}>Gyroscope 3D Parallax (≤ 4°)</Text>
            <Switch value={gyroEnabled} onValueChange={setGyroEnabled} />
          </View>

          <View style={styles.switchRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>Spatial Station &amp; Railway Audio</Text>
              <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                {soundEnabled
                  ? `3D Alpine ambience active · Volume ${Math.round(soundVolume * 100)}%`
                  : 'Off · Enable for 3D train, wind, snow & station soundscape'}
              </Text>
            </View>
            <Switch value={soundEnabled} onValueChange={setSoundEnabled} />
          </View>

          {soundEnabled && (
            <View style={{ gap: 8 }}>
              <View style={styles.switchRow}>
                <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '700' }}>Master Volume</Text>
                <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '800' }}>
                  {Math.round(soundVolume * 100)}%
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 6, width: '100%' }}>
                {[0.25, 0.5, 0.75, 1.0].map((v) => {
                  const selected = Math.abs(soundVolume - v) < 0.08;
                  return (
                    <TouchableOpacity
                      key={v}
                      onPress={() => setSoundVolume(v)}
                      accessibilityRole="button"
                      accessibilityLabel={`Set master volume to ${Math.round(v * 100)} percent`}
                      accessibilityState={{ selected }}
                      style={{
                        flex: 1,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 34,
                        paddingHorizontal: 6,
                        paddingVertical: 6,
                        borderRadius: 999,
                        backgroundColor: selected ? theme.primary : theme.bgElevated,
                        borderWidth: 1,
                        borderColor: selected ? theme.primary : theme.border,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ color: selected ? '#FFF' : theme.text, fontSize: 11, fontWeight: '800' }}
                      >
                        {Math.round(v * 100)}%
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
        </LiquidGlassCard>
      )}

      <LiquidGlassCard isDark={theme.isDark} radius={24} contentStyle={{ padding: 16, gap: 10 }}>
        <Text style={[styles.secHead, { color: theme.text }]}>Notification Preferences</Text>
        {prefs ? (
          PREF_ROWS.map((row) => (
            <View key={row.k} style={styles.switchRow}>
              <Text style={{ color: theme.text, fontSize: 13, flex: 1 }}>{row.l}</Text>
              <Switch
                value={Boolean(prefs[row.k])}
                disabled={prefsBusy !== null || offlineMode}
                onValueChange={(v) => togglePref(row.k, v)}
              />
            </View>
          ))
        ) : (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>{prefsError || 'Loading preferences…'}</Text>
        )}
        {prefs && prefsError && <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12 }}>{prefsError}</Text>}

        <TouchableOpacity
          onPress={logout}
          style={[styles.logoutBtn, { borderColor: theme.danger, marginTop: 10 }]}
        >
          <Ionicons name="log-out-outline" size={18} color={theme.danger} />
          <Text style={{ color: theme.danger, fontWeight: '900' }}>Log Out of CampusLine</Text>
        </TouchableOpacity>
      </LiquidGlassCard>
    </ScrollView>
  );

  return content;
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 50, paddingBottom: 110, gap: 14, maxWidth: 620, width: '100%', alignSelf: 'center' },
  heroCard: {
    borderRadius: 26,
    borderWidth: 1.2,
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? { shadowColor: '#020617', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.18, shadowRadius: 20 }
      : { elevation: 8 }),
  },
  coverBand: { height: 84 },
  avatarRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8, paddingHorizontal: 18, marginTop: -36, marginBottom: 10 },
  bigAvatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? { shadowColor: '#020617', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.22, shadowRadius: 12 }
      : { elevation: 6 }),
  },
  avatarBusy: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(2,6,23,0.5)', alignItems: 'center', justifyContent: 'center' },
  pillBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  sectionCard: { borderRadius: 22, padding: 16, borderWidth: 1, shadowColor: '#020617', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.12, shadowRadius: 14, elevation: 5 },
  secHead: { fontSize: 16, fontWeight: '900', marginBottom: 6 },
  skillPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  saveBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  gfxCard: { flex: 1, borderRadius: 18, padding: 12 },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1.5, borderRadius: 16, paddingVertical: 13 },
});
