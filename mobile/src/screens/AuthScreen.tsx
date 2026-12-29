import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest } from '../api/client';
import { CityRiverBackdrop } from '../components/art/CityRiverBackdrop';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

const STREAMS = [
  'CSE', 'AI & DS', 'IoT', 'Cyber Security', 'IT', 'ECE', 'EEE',
  'Mechanical', 'Civil', 'Chemical', 'Biotech', 'Commerce', 'Economics', 'Law', 'Other',
];
const TITLES = ['', 'Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'];
const DESIGNATIONS = [
  'Assistant Professor', 'Associate Professor', 'Professor', 'HoD', 'Dean', 'Registrar', 'Student Affairs', 'Other',
];

export const AuthScreen: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const { login, completeSession, apiBaseUrl, updateApiBaseUrl } = useAuth();

  const [mode, setMode] = useState<'login' | 'register' | 'verify' | 'forgot' | 'reset' | 'activate'>('login');
  const [accountType, setAccountType] = useState<'student' | 'faculty'>('student');
  const [domains, setDomains] = useState<any[]>([]);

  // Common fields (no hardcoded credentials!)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');

  // Student fields
  const [regNumber, setRegNumber] = useState('');
  const [batch, setBatch] = useState('');
  const [gradYear, setGradYear] = useState('');
  const [stream, setStream] = useState('CSE');
  const [streamOther, setStreamOther] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [classSection, setClassSection] = useState('');

  // Faculty fields
  const [title, setTitle] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [facultyKind, setFacultyKind] = useState<'faculty' | 'management'>('faculty');
  const [department, setDepartment] = useState('');
  const [designation, setDesignation] = useState('Assistant Professor');
  const [designationOther, setDesignationOther] = useState('');

  // Tokens & feedback
  const [verifyToken, setVerifyToken] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [activateToken, setActivateToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // Server URL override modal & Institution onboarding modal
  const [showServerModal, setShowServerModal] = useState(false);
  const [serverDraft, setServerDraft] = useState(apiBaseUrl);
  const [showInstModal, setShowInstModal] = useState(false);

  // Institution application form fields
  const [instName, setInstName] = useState('');
  const [instCity, setInstCity] = useState('');
  const [instDomain, setInstDomain] = useState('');
  const [instTz, setInstTz] = useState('Asia/Kolkata');
  const [instDepts, setInstDepts] = useState('CSE, ECE, AI & DS');
  const [appName, setAppName] = useState('');
  const [appEmail, setAppEmail] = useState('');
  const [appPass, setAppPass] = useState('');
  const [appEmpId, setAppEmpId] = useState('');
  const [appDept, setAppDept] = useState('');
  const [appDesig, setAppDesig] = useState('Professor');
  const [instBusy, setInstBusy] = useState(false);
  const [instStatus, setInstStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    apiRequest<any[]>('/auth/domains', { auth: false })
      .then((res) => setDomains(Array.isArray(res) ? res : []))
      .catch(() => setDomains([]));
  }, [apiBaseUrl]);

  const handleLogin = async () => {
    setError(null);
    setInfo(null);
    if (!email.trim() || !password) {
      setError('Enter your official college email and password.');
      return;
    }
    setBusy(true);
    try {
      await login(email, password);
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async () => {
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (accountType === 'student') {
        const res = await apiRequest<any>('/auth/register/student', {
          method: 'POST',
          auth: false,
          body: {
            name: name.trim(),
            email: email.trim().toLowerCase(),
            password,
            reg_number: regNumber.trim(),
            batch: batch.trim(),
            grad_year: parseInt(gradYear, 10) || new Date().getFullYear() + 4,
            stream,
            stream_other_text: stream === 'Other' ? streamOther.trim() || undefined : undefined,
            specialization: specialization.trim() || undefined,
            class_section: classSection.trim() || undefined,
          },
        });
        setInfo(res?.message || 'Verification email queued. Check your college inbox for your verification link or token.');
      } else {
        const res = await apiRequest<any>('/auth/register/faculty', {
          method: 'POST',
          auth: false,
          body: {
            title: title || null,
            name: name.trim(),
            email: email.trim().toLowerCase(),
            password,
            employee_id: employeeId.trim(),
            kind: facultyKind,
            department: department.trim(),
            designation,
            designation_other_text: designation === 'Other' ? designationOther.trim() || undefined : undefined,
          },
        });
        setInfo(res?.message || 'Verification email queued. Check your college inbox for your verification link or token.');
      }
      setMode('verify');
    } catch (e: any) {
      setError(e.message || 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmail = async () => {
    setError(null);
    setInfo(null);
    if (!verifyToken.trim()) {
      setError('Paste the verification token from your email.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<any>('/auth/verify-email', {
        method: 'POST',
        auth: false,
        body: { token: verifyToken.trim() },
      });
      if (res?.access_token && res?.refresh_token && res?.user) {
        await completeSession(res.access_token, res.refresh_token, res.user);
      } else {
        setInfo(res?.message || 'Email verified! You can now log in to complete College ID verification.');
        setMode('login');
      }
    } catch (e: any) {
      setError(e.message || 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  const handleForgot = async () => {
    setError(null);
    setInfo(null);
    if (!email.trim()) {
      setError('Enter your college email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<any>('/auth/password-reset/request', {
        method: 'POST',
        auth: false,
        body: { email: email.trim().toLowerCase() },
      });
      setInfo(res?.message || 'If that email is registered, a password reset link has been sent.');
      setMode('reset');
    } catch (e: any) {
      setError(e.message || 'Failed to request password reset');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    setError(null);
    setInfo(null);
    if (!resetToken.trim() || newPassword.length < 8) {
      setError('Enter the reset token and a new password (at least 8 characters).');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<any>('/auth/password-reset/confirm', {
        method: 'POST',
        auth: false,
        body: { token: resetToken.trim(), new_password: newPassword },
      });
      setInfo(res?.message || 'Password updated! Log in with your new password.');
      setResetToken('');
      setNewPassword('');
      setMode('login');
    } catch (e: any) {
      setError(e.message || 'Password reset failed');
    } finally {
      setBusy(false);
    }
  };

  const handleActivateAccount = async () => {
    setError(null);
    setInfo(null);
    if (!activateToken.trim() || newPassword.length < 8) {
      setError('Enter your activation token and choose a password (at least 8 characters).');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<any>('/auth/activate-account', {
        method: 'POST',
        auth: false,
        body: { token: activateToken.trim(), password: newPassword },
      });
      if (res?.access_token && res?.refresh_token && res?.user) {
        await completeSession(res.access_token, res.refresh_token, res.user);
      } else {
        setInfo(res?.message || 'Account activated! Please log in.');
        setMode('login');
      }
    } catch (e: any) {
      setError(e.message || 'Activation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitInstitution = async () => {
    setInstStatus(null);
    if (!instName.trim() || !instCity.trim() || !instDomain.trim() || !appName.trim() || !appEmail.trim() || appPass.length < 8 || !appEmpId.trim() || !appDept.trim()) {
      setInstStatus({ kind: 'err', text: 'Complete all required institution and applicant fields (password min 8 chars).' });
      return;
    }
    setInstBusy(true);
    try {
      const res = await apiRequest<any>('/institutions/applications', {
        method: 'POST',
        auth: false,
        body: {
          institution_name: instName.trim(),
          city: instCity.trim(),
          timezone: instTz.trim() || 'Asia/Kolkata',
          official_domains: [{ domain: instDomain.trim().toLowerCase().replace(/^@/, ''), allowed_role: 'both' }],
          departments: instDepts.split(',').map((s) => s.trim()).filter(Boolean),
          designations: DESIGNATIONS.filter((d) => d !== 'Other'),
          applicant_name: appName.trim(),
          applicant_email: appEmail.trim().toLowerCase(),
          applicant_password: appPass,
          applicant_employee_id: appEmpId.trim(),
          applicant_department: appDept.trim(),
          applicant_designation: appDesig,
        },
      });
      setInstStatus({
        kind: 'ok',
        text: `Application submitted (status: ${res?.status || 'pending'}). A CampusLine founder will review and approve it before activation.`,
      });
    } catch (e: any) {
      setInstStatus({ kind: 'err', text: e.message || 'Could not submit institution application.' });
    } finally {
      setInstBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <CityRiverBackdrop isDark={theme.isDark} />

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {/* Top Utility Controls */}
        <View style={styles.topActions}>
          <TouchableOpacity
            onPress={() => {
              setServerDraft(apiBaseUrl);
              setShowServerModal(true);
            }}
            style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
          >
            <Ionicons name="server-outline" size={16} color={theme.text} />
            <Text style={{ color: theme.text, fontSize: 11, fontWeight: '700' }}>Server</Text>
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              onPress={() => {
                setInstStatus(null);
                setShowInstModal(true);
              }}
              style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
            >
              <Ionicons name="business-outline" size={15} color={theme.primary} />
              <Text style={{ color: theme.text, fontSize: 11, fontWeight: '700' }}>Register Institution</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={toggleTheme}
              style={[styles.iconChip, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}
            >
              <Ionicons name={theme.isDark ? 'sunny' : 'moon'} size={16} color={theme.accent} />
            </TouchableOpacity>
          </View>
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

        {/* Main Frosted Glass Card */}
        <View style={[styles.card, { backgroundColor: theme.cardGlass, borderColor: theme.border }]}>
          <View style={styles.tabRow}>
            <TouchableOpacity
              onPress={() => { setMode('login'); setError(null); }}
              style={[styles.tabBtn, mode === 'login' && { backgroundColor: theme.primary }]}
            >
              <Text style={[styles.tabText, { color: mode === 'login' ? '#FFF' : theme.text }]}>Log In</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setMode('register'); setError(null); }}
              style={[styles.tabBtn, (mode === 'register' || mode === 'verify') && { backgroundColor: theme.primary }]}
            >
              <Text style={[styles.tabText, { color: mode === 'register' || mode === 'verify' ? '#FFF' : theme.text }]}>
                Register
              </Text>
            </TouchableOpacity>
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
                placeholder="Official College Email"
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

              <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <TouchableOpacity onPress={() => { setError(null); setMode('forgot'); }}>
                  <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12.5 }}>Forgot password?</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => { setError(null); setMode('verify'); }}>
                  <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12.5 }}>Have a verification link?</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => { setError(null); setMode('activate'); }}>
                  <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 12.5 }}>Activate bulk invite</Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                onPress={() => { setInstStatus(null); setShowInstModal(true); }}
                style={[styles.secondaryOutline, { borderColor: theme.border }]}
              >
                <Ionicons name="school-outline" size={16} color={theme.primary} />
                <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13 }}>Register Your Institution</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* REGISTER */}
          {mode === 'register' && (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                Approved domains:{' '}
                {domains.length > 0
                  ? domains.map((d: any) => `@${d.domain || d}`).join(', ')
                  : 'Loading approved institutional domains...'}
              </Text>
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
                      {t === 'student' ? 'Student' : 'Faculty'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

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
                placeholder="Official College Email"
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
                      placeholder="Section (Optional)"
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
                      placeholder="Faculty Employee ID"
                      placeholderTextColor={theme.textMuted}
                      style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
                    />
                    <TouchableOpacity
                      onPress={() => setFacultyKind(facultyKind === 'faculty' ? 'management' : 'faculty')}
                      style={[styles.chip, { justifyContent: 'center', backgroundColor: theme.primarySoft, borderColor: theme.primary }]}
                    >
                      <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>
                        {facultyKind === 'faculty' ? 'Faculty' : 'Management'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    value={department}
                    onChangeText={setDepartment}
                    placeholder="Department"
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
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Send Verification Link</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* EMAIL VERIFY */}
          {mode === 'verify' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16 }}>Verify College Email</Text>
              <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                Check your official college email inbox for the single-use verification link or token.
              </Text>
              <TextInput
                value={verifyToken}
                onChangeText={setVerifyToken}
                placeholder="Paste verification token"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.success }]}
                onPress={handleVerifyEmail}
                disabled={busy}
              >
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Verify Email</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* FORGOT PASSWORD */}
          {mode === 'forgot' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16 }}>Reset Password by Email</Text>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="Your College Email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.primary }]} onPress={handleForgot} disabled={busy}>
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Send Reset Link</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setMode('reset')} style={{ alignSelf: 'center' }}>
                <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12.5 }}>I already have a reset token</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* RESET PASSWORD */}
          {mode === 'reset' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16 }}>Choose New Password</Text>
              <TextInput
                value={resetToken}
                onChangeText={setResetToken}
                placeholder="Reset Token from email"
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
              <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.primary }]} onPress={handleResetPassword} disabled={busy}>
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Update Password</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* ACTIVATE BULK INVITE */}
          {mode === 'activate' && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16 }}>Activate Invited Student Account</Text>
              <TextInput
                value={activateToken}
                onChangeText={setActivateToken}
                placeholder="Activation token from college invite email"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TextInput
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="Set Password (min 8 chars)"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
              <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.accent }]} onPress={handleActivateAccount} disabled={busy}>
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Activate Account</Text>}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </ScrollView>

      {/* Institution Onboarding Application Modal */}
      <Modal visible={showInstModal} animationType="slide" transparent onRequestClose={() => setShowInstModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border, maxHeight: '88%' }]}>
            <View style={styles.modalHead}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>Register Your Institution</Text>
              <TouchableOpacity onPress={() => setShowInstModal(false)}>
                <Ionicons name="close" size={22} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ gap: 9 }}>
              <Text style={{ fontSize: 12, color: theme.textMuted }}>
                New institutions remain pending until a CampusLine Founder approves the institution and appoints its initial Primary College Administrator.
              </Text>
              {instStatus && (
                <View style={instStatus.kind === 'err' ? styles.errorBanner : styles.infoBanner}>
                  <Text style={instStatus.kind === 'err' ? styles.errorText : styles.infoText}>{instStatus.text}</Text>
                </View>
              )}
              <TextInput value={instName} onChangeText={setInstName} placeholder="Institution Name *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={instCity} onChangeText={setInstCity} placeholder="City *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
                <TextInput value={instTz} onChangeText={setInstTz} placeholder="Timezone" placeholderTextColor={theme.textMuted} style={[styles.input, { width: 130, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              </View>
              <TextInput value={instDomain} onChangeText={setInstDomain} placeholder="Official Email Domain (e.g. university.edu.in) *" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <TextInput value={instDepts} onChangeText={setInstDepts} placeholder="Departments (comma-separated)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <Text style={{ fontSize: 11, fontWeight: '900', color: theme.textMuted, marginTop: 4 }}>INITIAL PRIMARY COLLEGE ADMIN APPLICANT</Text>
              <TextInput value={appName} onChangeText={setAppName} placeholder="Full Name *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <TextInput value={appEmail} onChangeText={setAppEmail} placeholder="Official Email *" autoCapitalize="none" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <TextInput value={appPass} onChangeText={setAppPass} placeholder="Password (min 8 chars) *" secureTextEntry placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={appEmpId} onChangeText={setAppEmpId} placeholder="Employee ID *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
                <TextInput value={appDept} onChangeText={setAppDept} placeholder="Department *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]} />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {DESIGNATIONS.filter((d) => d !== 'Other').map((d) => (
                  <TouchableOpacity
                    key={d}
                    onPress={() => setAppDesig(d)}
                    style={[styles.chip, { backgroundColor: appDesig === d ? theme.primary : theme.card, borderColor: theme.border }]}
                  >
                    <Text style={{ color: appDesig === d ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '700' }}>{d}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: theme.primary, marginTop: 4 }]} onPress={handleSubmitInstitution} disabled={instBusy}>
                {instBusy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.primaryBtnText}>Submit Institution Application</Text>}
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Server URL Configuration Modal */}
      <Modal visible={showServerModal} animationType="fade" transparent onRequestClose={() => setShowServerModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: theme.text, marginBottom: 6 }}>Backend API URL</Text>
            <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
              Defaults to https://campusline-api.onrender.com/api/v1. Leave empty to reset to default.
            </Text>
            <TextInput
              value={serverDraft}
              onChangeText={setServerDraft}
              autoCapitalize="none"
              placeholder="https://campusline-api.onrender.com/api/v1"
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]}
                onPress={() => setShowServerModal(false)}
              >
                <Text style={{ color: theme.text, fontWeight: '700' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.primary }]}
                onPress={async () => {
                  await updateApiBaseUrl(serverDraft);
                  setShowServerModal(false);
                }}
              >
                <Text style={styles.primaryBtnText}>Save URL</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 46, paddingBottom: 40, maxWidth: 520, width: '100%', alignSelf: 'center' },
  topActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  iconChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  hero: { alignItems: 'center', marginBottom: 18 },
  brandBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    marginBottom: 8,
  },
  brandBadgeText: { color: '#FDE68A', fontSize: 10, fontWeight: '900', letterSpacing: 1.4 },
  heroTitle: { fontSize: 38, fontWeight: '900', color: '#FFFFFF', textShadowColor: 'rgba(15,23,42,0.55)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 12 },
  heroSub: {
    fontSize: 13,
    color: '#F8FAFC',
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.56)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 14,
    overflow: 'hidden',
  },
  card: { borderRadius: 26, padding: 20, borderWidth: 1.2 },
  tabRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  tabBtn: { flex: 1, paddingVertical: 10, borderRadius: 14, alignItems: 'center' },
  tabText: { fontWeight: '800', fontSize: 14 },
  input: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14 },
  primaryBtn: { borderRadius: 14, paddingVertical: 14, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  secondaryOutline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 4,
  },
  rolePill: { flex: 1, borderWidth: 1.5, borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(220,38,38,0.12)', padding: 10, borderRadius: 12, marginBottom: 10 },
  errorText: { color: '#DC2626', fontSize: 12.5, fontWeight: '700', flex: 1 },
  infoBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(5,150,105,0.12)', padding: 10, borderRadius: 12, marginBottom: 10 },
  infoText: { color: '#059669', fontSize: 12.5, fontWeight: '700', flex: 1 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.72)', justifyContent: 'center', padding: 20 },
  modalCard: { borderRadius: 22, padding: 20, borderWidth: 1, maxWidth: 480, width: '100%', alignSelf: 'center' },
  modalHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
});
