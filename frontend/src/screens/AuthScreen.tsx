import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { authApi } from '../api/services/authApi';
import type { PublicDomainOut } from '../api/types';
import { InstitutionOnboardingModal } from '../components/InstitutionOnboardingModal';
import { LondonEye3DView } from '../components/art/LondonEye3DView';
import type { LondonEyeSharedState } from '../graphics3d/scenes/LondonEyeScene';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { parseAuthActionUrl } from '../utils/authDeepLink';

const STREAMS = [
  'CSE', 'AI & DS', 'IoT', 'Cyber Security', 'IT', 'ECE', 'EEE',
  'Mechanical', 'Civil', 'Chemical', 'Biotech', 'Commerce', 'Economics', 'Law', 'Other',
];
const TITLES = ['', 'Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'];
const DESIGNATIONS = [
  'Assistant Professor', 'Associate Professor', 'Professor', 'HoD', 'Dean', 'Registrar', 'Student Affairs', 'Other',
];

type AuthMode = 'login' | 'register' | 'verify' | 'activate' | 'forgot' | 'reset';

export const AuthScreen: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const { login, completeSession, apiBaseUrl, updateApiBaseUrl, resetApiBaseUrl } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [accountType, setAccountType] = useState<'student' | 'faculty'>('student');
  const [domains, setDomains] = useState<PublicDomainOut[]>([]);

  // Common fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');

  // Student fields (Backend V1 StudentRegisterRequest)
  const [regNumber, setRegNumber] = useState('');
  const [batch, setBatch] = useState('2024-2028');
  const [gradYear, setGradYear] = useState('2028');
  const [stream, setStream] = useState('CSE');
  const [streamOther, setStreamOther] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [classSection, setClassSection] = useState('');

  // Faculty fields (Backend V1 FacultyRegisterRequest)
  const [title, setTitle] = useState('Dr.');
  const [employeeId, setEmployeeId] = useState('');
  const [facultyKind, setFacultyKind] = useState<'faculty' | 'management'>('faculty');
  const [department, setDepartment] = useState('');
  const [designation, setDesignation] = useState('Assistant Professor');
  const [designationOther, setDesignationOther] = useState('');

  // Tokens & feedback
  const [verifyToken, setVerifyToken] = useState('');
  const [activateToken, setActivateToken] = useState('');
  const [activatePassword, setActivatePassword] = useState('');
  const [activateConfirm, setActivateConfirm] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // Server settings & Institution onboarding modals
  const [showServerModal, setShowServerModal] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [serverDraft, setServerDraft] = useState(apiBaseUrl);
  const [healthResult, setHealthResult] = useState<string | null>(null);

  const applyIncomingAuthLink = useCallback((rawUrl: string | null | undefined) => {
    const parsed = parseAuthActionUrl(rawUrl);
    if (!parsed) return;
    setError(null);
    if (parsed.mode === 'verify') {
      setVerifyToken(parsed.token);
      setMode('verify');
      setInfo('Confirm your email verification token below.');
    } else if (parsed.mode === 'reset') {
      setResetToken(parsed.token);
      setMode('reset');
      setInfo('Enter a new password to complete your password reset.');
    } else if (parsed.mode === 'activate') {
      setActivateToken(parsed.token);
      setMode('activate');
      setInfo('Choose a password to activate your account.');
    }
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const parsed = parseAuthActionUrl(window.location.href);
      if (parsed) {
        applyIncomingAuthLink(window.location.href);
        try {
          window.history.replaceState({}, document.title, '/');
        } catch {
          // Ignore restricted history environments
        }
      }
      return;
    }

    Linking.getInitialURL()
      .then((initialUrl) => applyIncomingAuthLink(initialUrl))
      .catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => applyIncomingAuthLink(url));
    return () => sub.remove();
  }, [applyIncomingAuthLink]);

  useEffect(() => {
    authApi
      .getPublicDomains()
      .then((rows) => setDomains(Array.isArray(rows) ? rows : []))
      .catch(() => setDomains([]));
  }, [apiBaseUrl]);

  const roleFilteredDomains = useMemo(() => {
    return domains.filter(
      (d) => d.allowed_role === 'both' || d.allowed_role === accountType
    );
  }, [domains, accountType]);

  const handleLogin = async () => {
    if (!email.trim() || !password) {
      setError('Enter your college email and password.');
      return;
    }
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await login(email.trim(), password);
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async () => {
    setError(null);
    setInfo(null);
    if (!name.trim() || !email.trim() || password.length < 8) {
      setError('Full name, college email, and a password (min 8 chars) are required.');
      return;
    }
    setBusy(true);
    try {
      const res =
        accountType === 'student'
          ? await authApi.registerStudent({
              name: name.trim(),
              email: email.trim().toLowerCase(),
              password,
              reg_number: regNumber.trim(),
              batch: batch.trim(),
              grad_year: parseInt(gradYear, 10) || 2028,
              stream,
              stream_other_text: stream === 'Other' ? streamOther.trim() : null,
              specialization: specialization.trim() || null,
              class_section: classSection.trim() || null,
            })
          : await authApi.registerFaculty({
              title: title || null,
              name: name.trim(),
              email: email.trim().toLowerCase(),
              password,
              employee_id: employeeId.trim(),
              kind: facultyKind,
              department: department.trim(),
              designation,
              designation_other_text: designation === 'Other' ? designationOther.trim() : null,
            });

      const hint = res.dev_verification_hint ? `\n${res.dev_verification_hint}` : '';
      setInfo(`${res.message}${hint}`);
      setMode('verify');
    } catch (e: any) {
      setError(e.message || 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email.trim()) {
      setError('Enter your registered college email to resend verification.');
      return;
    }
    setError(null);
    setResending(true);
    try {
      const res = await authApi.resendVerification(email.trim());
      setInfo(res.message || 'Verification email resent.');
    } catch (e: any) {
      setError(e.message || 'Could not resend verification email.');
    } finally {
      setResending(false);
    }
  };

  const handleVerifyEmail = async () => {
    if (verifyToken.trim().length < 16) {
      setError('Paste the verification token from your college email.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.verifyEmail(verifyToken.trim());
      await completeSession(res.access_token, res.refresh_token, res.user);
    } catch (e: any) {
      setError(e.message || 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  const handleActivateAccount = async () => {
    setError(null);
    setInfo(null);
    if (activateToken.trim().length < 16) {
      setError('Enter the activation token from your college onboarding email.');
      return;
    }
    if (activatePassword.length < 8 || activatePassword.length > 128) {
      setError('Password must be between 8 and 128 characters.');
      return;
    }
    if (activatePassword !== activateConfirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await authApi.activateAccount(activateToken.trim(), activatePassword);
      await completeSession(res.access_token, res.refresh_token, res.user);
    } catch (e: any) {
      setError(e.message || 'Account activation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleForgot = async () => {
    if (!email.trim()) {
      setError('Enter your college email address.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.requestPasswordReset(email.trim());
      setInfo(res.message || 'If the account exists, a password reset link has been emailed.');
      setMode('reset');
    } catch (e: any) {
      setError(e.message || 'Failed to send reset link');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    if (resetToken.trim().length < 16 || newPassword.trim().length < 8) {
      setError('Enter a valid reset token and a new password (min 8 non-blank chars).');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.confirmPasswordReset(resetToken.trim(), newPassword);
      setInfo(res.message || 'Password updated. You can log in now.');
      setNewPassword('');
      setResetToken('');
      setMode('login');
    } catch (e: any) {
      setError(e.message || 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  const handleTestServer = async () => {
    setHealthResult('Checking...');
    try {
      const saved = await updateApiBaseUrl(serverDraft);
      setServerDraft(saved);
      const h = await authApi.checkHealth();
      setHealthResult(`Connected (${h?.status || 'ok'})`);
      const list = await authApi.getPublicDomains().catch(() => []);
      setDomains(Array.isArray(list) ? list : []);
    } catch (e: any) {
      setHealthResult(`Unreachable: ${e.message}`);
    }
  };

  const handleResetServer = async () => {
    const def = await resetApiBaseUrl();
    setServerDraft(def);
    setHealthResult(`Reset to default (${def})`);
  };

  const authSceneRef = useRef<LondonEyeSharedState>({
    wheelPos: 0,
    eventCount: 1,
    emptyMode: false,
    zoomProgress: 0,
    activeAccentHex: '#FBBF24',
  });

  useEffect(() => {
    const id = setInterval(() => {
      authSceneRef.current.wheelPos += 0.012;
    }, 50);
    return () => clearInterval(id);
  }, []);

  return (
    <View style={styles.root}>
      <LondonEye3DView isDark={theme.isDark} sharedRef={authSceneRef} paused={showServerModal || showOnboarding} />

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {/* Top Utility Controls */}
        <View style={styles.topActions}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              onPress={() => {
                setServerDraft(apiBaseUrl);
                setHealthResult(null);
                setShowServerModal(true);
              }}
              style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
            >
              <Ionicons name="server-outline" size={16} color={theme.text} />
              <Text style={{ color: theme.text, fontSize: 11, fontWeight: '700' }}>Server</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setShowOnboarding(true)}
              style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
            >
              <Ionicons name="business-outline" size={15} color="#FBBF24" />
              <Text style={{ color: theme.text, fontSize: 11, fontWeight: '700' }}>Onboard College</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            onPress={toggleTheme}
            style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
          >
            <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={16} color={theme.accent} />
          </TouchableOpacity>
        </View>

        {/* Hero Departure Branding */}
        <View style={styles.hero}>
          <View style={styles.brandBadge}>
            <Ionicons name="compass" size={20} color="#FBBF24" />
            <Text style={styles.brandBadgeText}>BOARDING CAMPUS LIFE</Text>
          </View>
          <Text style={styles.heroTitle}>CampusLine</Text>
          <Text style={styles.heroSub}>
            Every club, forum, fest, ticket & OD sheet — unified on one scenic campus express.
          </Text>
        </View>

        {/* Main Liquid Glass Card */}
        <View style={[styles.card, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}>
          {/* Mode Tabs */}
          <View style={styles.tabRow}>
            {(
              [
                { key: 'login', label: 'Log In' },
                { key: 'register', label: 'Register' },
                { key: 'activate', label: 'Activate' },
              ] as const
            ).map((t) => {
              const active =
                mode === t.key || (t.key === 'register' && mode === 'verify');
              return (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => {
                    setMode(t.key);
                    setError(null);
                    setInfo(null);
                  }}
                  style={[styles.tabBtn, active && { backgroundColor: theme.primary }]}
                >
                  <Text style={[styles.tabText, { color: active ? '#FFF' : theme.text }]}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {error ? (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {info ? (
            <View style={styles.infoBanner}>
              <Ionicons name="checkmark-circle" size={16} color="#059669" />
              <Text style={styles.infoText}>{info}</Text>
            </View>
          ) : null}

          {/* LOGIN */}
          {mode === 'login' && (
            <View style={{ gap: 12 }}>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="College Email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder="Password"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={handleLogin}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Board CampusLine</Text>}
              </TouchableOpacity>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, rowGap: 6, paddingHorizontal: 4 }}>
                <TouchableOpacity onPress={() => { setMode('forgot'); setError(null); }}>
                  <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 13 }}>Forgot password?</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => { setMode('activate'); setError(null); }}>
                  <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 13 }}>Have an Activation Code?</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* REGISTER */}
          {mode === 'register' && (
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['student', 'faculty'] as const).map((t) => (
                  <TouchableOpacity
                    key={t}
                    onPress={() => setAccountType(t)}
                    style={[
                      styles.rolePill,
                      {
                        borderColor: accountType === t ? theme.primary : theme.border,
                        backgroundColor: accountType === t ? theme.primarySoft : theme.card,
                      },
                    ]}
                  >
                    <Text style={{ color: accountType === t ? theme.primary : theme.text, fontWeight: '800', fontSize: 13 }}>
                      {t === 'student' ? 'Student' : 'Faculty / Management'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                Eligible {accountType} domains:{' '}
                {roleFilteredDomains.length > 0
                  ? roleFilteredDomains.map((d) => `@${d.domain}`).join(', ')
                  : 'Connect to Backend V1 server to view approved domains'}
              </Text>

              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Full Name (matches College ID)"
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="College Email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder="Password (min 8 chars)"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />

              {accountType === 'student' ? (
                <>
                  <TextInput
                    value={regNumber}
                    onChangeText={setRegNumber}
                    placeholder="Registration Number"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                  />
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TextInput
                      value={batch}
                      onChangeText={setBatch}
                      placeholder="Batch (e.g. 2024-2028)"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                    <TextInput
                      value={gradYear}
                      onChangeText={setGradYear}
                      placeholder="Grad Year"
                      keyboardType="number-pad"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { width: 110, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                  </View>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>STREAM</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {STREAMS.map((s) => (
                      <TouchableOpacity
                        key={s}
                        onPress={() => setStream(s)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: stream === s ? theme.primary : theme.card,
                            borderColor: theme.border,
                          },
                        ]}
                      >
                        <Text style={{ color: stream === s ? '#FFF' : theme.text, fontSize: 12, fontWeight: '700' }}>{s}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  {stream === 'Other' && (
                    <TextInput
                      value={streamOther}
                      onChangeText={setStreamOther}
                      placeholder="Specify Stream"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                  )}
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TextInput
                      value={specialization}
                      onChangeText={setSpecialization}
                      placeholder="Specialization (Optional)"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                    <TextInput
                      value={classSection}
                      onChangeText={setClassSection}
                      placeholder="Class e.g. IOT-B"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { width: 130, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                  </View>
                </>
              ) : (
                <>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>TITLE (OPTIONAL)</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {TITLES.map((t) => (
                      <TouchableOpacity
                        key={t || 'none'}
                        onPress={() => setTitle(t)}
                        style={[
                          styles.chip,
                          { backgroundColor: title === t ? theme.primary : theme.card, borderColor: theme.border },
                        ]}
                      >
                        <Text style={{ color: title === t ? '#FFF' : theme.text, fontSize: 12, fontWeight: '700' }}>
                          {t || 'None'}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TextInput
                      value={employeeId}
                      onChangeText={setEmployeeId}
                      placeholder="Employee ID"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                    <TouchableOpacity
                      onPress={() => setFacultyKind(facultyKind === 'faculty' ? 'management' : 'faculty')}
                      style={[styles.chip, { justifyContent: 'center', borderColor: theme.primary, backgroundColor: theme.primarySoft }]}
                    >
                      <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>
                        Kind: {facultyKind}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    value={department}
                    onChangeText={setDepartment}
                    placeholder="Department (e.g. Computer Science)"
                    placeholderTextColor={theme.textMuted}
                    style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                  />
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>DESIGNATION</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {DESIGNATIONS.map((d) => (
                      <TouchableOpacity
                        key={d}
                        onPress={() => setDesignation(d)}
                        style={[
                          styles.chip,
                          { backgroundColor: designation === d ? theme.primary : theme.card, borderColor: theme.border },
                        ]}
                      >
                        <Text style={{ color: designation === d ? '#FFF' : theme.text, fontSize: 12, fontWeight: '700' }}>{d}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  {designation === 'Other' && (
                    <TextInput
                      value={designationOther}
                      onChangeText={setDesignationOther}
                      placeholder="Specify Designation"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                  )}
                </>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary, marginTop: 6 }]}
                onPress={handleRegister}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Send Verification Email</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setMode('verify')} style={{ alignSelf: 'center', paddingVertical: 4 }}>
                <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '700' }}>
                  Already received a verification token? Enter it here
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* VERIFY EMAIL */}
          {mode === 'verify' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 15 }}>
                Verify Your College Email
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                Paste the single-use verification token emailed to your college inbox. Your account is created only after verification completes.
              </Text>
              <TextInput
                value={verifyToken}
                onChangeText={setVerifyToken}
                placeholder="Email Verification Token"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={handleVerifyEmail}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Verify Email & Continue</Text>}
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handleResendVerification}
                disabled={resending}
                style={[styles.secondaryBtn, { borderColor: theme.border }]}
              >
                {resending ? (
                  <ActivityIndicator size="small" color={theme.primary} />
                ) : (
                  <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 13 }}>
                    Resend Verification Link {email ? `to ${email}` : ''}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* ACCOUNT ACTIVATION (Bulk-Imported Students — I1-C3) */}
          {mode === 'activate' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 15 }}>
                Activate Bulk-Imported Student Account
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                If your College Administrator imported your student record, paste the 72-hour activation token from your college email and choose a password.
              </Text>
              <TextInput
                value={activateToken}
                onChangeText={setActivateToken}
                placeholder="Activation Token"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={activatePassword}
                onChangeText={setActivatePassword}
                placeholder="Choose Password (8–128 chars)"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={activateConfirm}
                onChangeText={setActivateConfirm}
                placeholder="Confirm Password"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={handleActivateAccount}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Activate Account</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* FORGOT PASSWORD */}
          {mode === 'forgot' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 15 }}>Password Reset</Text>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="College Email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={handleForgot}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Email Reset Token</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setMode('reset')} style={{ alignSelf: 'center' }}>
                <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12.5 }}>
                  Already have a reset token? Confirm Reset
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* CONFIRM PASSWORD RESET */}
          {mode === 'reset' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 15 }}>Set New Password</Text>
              <TextInput
                value={resetToken}
                onChangeText={setResetToken}
                placeholder="Reset Token from Email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="New Password (min 8 chars)"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={handleResetPassword}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Confirm New Password</Text>}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </ScrollView>

      {/* Server URL Configuration Modal */}
      <Modal visible={showServerModal} transparent animationType="fade" onRequestClose={() => setShowServerModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalBox, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text, marginBottom: 6 }}>
              Backend V1 API Server URL
            </Text>
            <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
              Enter the deployed HTTPS API URL (e.g. `https://campusline-api.onrender.com/api/v1`) or a local development server URL. Both root and `/api/v1` URLs are normalized automatically.
            </Text>
            <TextInput
              value={serverDraft}
              onChangeText={setServerDraft}
              placeholder="https://campusline-api.onrender.com/api/v1"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card, marginBottom: 10 }]}
            />
            {healthResult ? (
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: '700',
                  color:
                    healthResult.startsWith('Connected') || healthResult.startsWith('Reset')
                      ? '#10B981'
                      : '#EF4444',
                  marginBottom: 10,
                }}
              >
                {healthResult}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity
                onPress={handleTestServer}
                style={[styles.secondaryBtn, { flex: 1, borderColor: theme.primary }]}
              >
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 13 }}>Test /healthz</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={async () => {
                  const saved = await updateApiBaseUrl(serverDraft);
                  setServerDraft(saved);
                  setShowServerModal(false);
                }}
                style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.primary }]}
              >
                <Text style={styles.primaryBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
              <TouchableOpacity onPress={handleResetServer}>
                <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 13 }}>Reset to Default</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setShowServerModal(false)}>
                <Text style={{ color: theme.textMuted, fontWeight: '700', fontSize: 13 }}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <InstitutionOnboardingModal visible={showOnboarding} onClose={() => setShowOnboarding(false)} />
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#070E20' },
  scroll: { padding: 18, paddingTop: 52, paddingBottom: 48, maxWidth: 520, width: '100%', alignSelf: 'center' },
  topActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 },
  iconChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  hero: { alignItems: 'center', marginBottom: 18 },
  brandBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(15,23,42,0.72)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(251,191,36,0.4)' },
  brandBadgeText: { color: '#FDE68A', fontSize: 10, fontWeight: '900', letterSpacing: 1.4 },
  heroTitle: { color: '#FFFFFF', fontSize: 34, fontWeight: '900', marginTop: 8, letterSpacing: -0.5 },
  heroSub: { color: 'rgba(226,232,240,0.9)', fontSize: 13, textAlign: 'center', marginTop: 4, maxWidth: 360 },
  card: { borderRadius: 26, padding: 18, borderWidth: 1.2 },
  tabRow: { flexDirection: 'row', gap: 6, marginBottom: 14, backgroundColor: 'rgba(15,23,42,0.2)', padding: 4, borderRadius: 16 },
  tabBtn: { flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: 'center' },
  tabText: { fontWeight: '800', fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14 },
  primaryBtn: { paddingVertical: 14, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  secondaryBtn: { paddingVertical: 12, borderRadius: 13, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  rolePill: { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 1.2, alignItems: 'center' },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  errorBanner: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: 'rgba(220,38,38,0.12)', borderRadius: 12, padding: 10, marginBottom: 10 },
  errorText: { color: '#EF4444', flex: 1, fontSize: 12.5, fontWeight: '700' },
  infoBanner: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: 'rgba(16,185,129,0.14)', borderRadius: 12, padding: 10, marginBottom: 10 },
  infoText: { color: '#10B981', flex: 1, fontSize: 12.5, fontWeight: '700' },
  domainBox: { padding: 12, borderRadius: 14, borderWidth: 1, marginTop: 4 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.75)', justifyContent: 'center', padding: 20 },
  modalBox: { borderRadius: 24, padding: 20, borderWidth: 1.2, maxWidth: 440, width: '100%', alignSelf: 'center' },
});
