import React, { useState } from 'react';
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
import { formatCollegeTime } from '../api/http';
import { INSTITUTION_DOC_RULE, pickLocalFile, PickedUploadFile } from '../api/multipart';
import { festsSocialApi } from '../api/services/festsSocialApi';
import type { InstitutionApplicationOut } from '../api/types';
import { LiquidGlassCard } from './LiquidGlass';
import { useTheme } from '../theme/ThemeContext';

const DOC_KINDS = [
  { key: 'authorization_letter', label: 'Authorization Letter' },
  { key: 'accreditation', label: 'Accreditation' },
  { key: 'institutional_id', label: 'Institutional ID' },
  { key: 'domain_proof', label: 'Domain Proof' },
  { key: 'other', label: 'Other' },
] as const;

const DESIGNATIONS = [
  'Assistant Professor',
  'Associate Professor',
  'Professor',
  'HoD',
  'Dean',
  'Registrar',
  'Student Affairs',
  'Other',
] as const;

const TITLES = ['', 'Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'] as const;

interface Props {
  visible: boolean;
  onClose: () => void;
}

/**
 * 2D Liquid Glass Public Institution Onboarding Modal (Backend V1 `/api/v1/institutions/*`).
 * - Submit a new college onboarding application (`POST /institutions/applications`, unauthenticated).
 * - Upload up to 5 PDF/image verification documents using the returned `X-Status-Token`.
 * - Track review status (`GET /institutions/applications/status` with `X-Status-Token`).
 */
export const InstitutionOnboardingModal: React.FC<Props> = ({ visible, onClose }) => {
  const { theme } = useTheme();
  const [tab, setTab] = useState<'apply' | 'status'>('apply');

  // Institution fields
  const [instName, setInstName] = useState('');
  const [city, setCity] = useState('');
  const [stateRegion, setStateRegion] = useState('');
  const [country, setCountry] = useState('India');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [domainsCsv, setDomainsCsv] = useState('');

  // Primary admin applicant fields
  const [title, setTitle] = useState<(typeof TITLES)[number]>('Dr.');
  const [appName, setAppName] = useState('');
  const [appEmail, setAppEmail] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [empId, setEmpId] = useState('');
  const [dept, setDept] = useState('');
  const [designation, setDesignation] = useState<(typeof DESIGNATIONS)[number]>('Registrar');
  const [desigOther, setDesigOther] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');

  // Status & Document upload state
  const [statusToken, setStatusToken] = useState('');
  const [application, setApplication] = useState<InstitutionApplicationOut | null>(null);
  const [docKind, setDocKind] = useState<(typeof DOC_KINDS)[number]['key']>('authorization_letter');
  const [pickedDoc, setPickedDoc] = useState<PickedUploadFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmitApplication = async () => {
    setError(null);
    setInfo(null);
    const domainList = domainsCsv
      .split(',')
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean);
    if (instName.trim().length < 3 || city.trim().length < 2) {
      setError('Enter institution name (min 3 chars) and city (min 2 chars).');
      return;
    }
    if (domainList.length === 0) {
      setError('Enter at least one official college email domain (e.g. mycollege.edu.in).');
      return;
    }
    if (!appName.trim() || !appEmail.trim() || appPassword.length < 8 || !empId.trim() || !dept.trim()) {
      setError('Complete all applicant fields (name, email, password min 8 chars, employee ID, department).');
      return;
    }
    if (designation === 'Other' && !desigOther.trim()) {
      setError('Specify your designation when selecting Other.');
      return;
    }

    setBusy(true);
    try {
      const res = await festsSocialApi.submitInstitutionApplication({
        institution_name: instName.trim(),
        city: city.trim(),
        state_region: stateRegion.trim() || null,
        country: country.trim() || 'India',
        timezone: timezone.trim() || 'Asia/Kolkata',
        website_url: websiteUrl.trim() || null,
        official_domains: domainList.map((domain) => ({ domain, allowed_role: 'both' })),
        applicant_title: title || null,
        applicant_name: appName.trim(),
        applicant_email: appEmail.trim().toLowerCase(),
        applicant_password: appPassword,
        applicant_employee_id: empId.trim(),
        applicant_department: dept.trim(),
        applicant_designation: designation,
        applicant_designation_other_text: designation === 'Other' ? desigOther.trim() : null,
        applicant_phone: phone.trim() || null,
        applicant_note: note.trim() || null,
      });
      setApplication(res.application);
      setStatusToken(res.status_token);
      setInfo(
        'Application submitted! Save your status token below to upload verification documents and track founder review.'
      );
      setTab('status');
    } catch (e: any) {
      setError(e?.message || 'Could not submit institution application.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckStatus = async () => {
    if (statusToken.trim().length < 16) {
      setError('Paste the status token provided when your application was submitted.');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const app = await festsSocialApi.getInstitutionApplicationStatus(statusToken.trim());
      setApplication(app);
      setInfo(`Application status: ${app.status.toUpperCase()}.`);
    } catch (e: any) {
      setError(e?.message || 'Could not load application status.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickDocument = async () => {
    setError(null);
    try {
      const f = await pickLocalFile({
        acceptWeb: 'application/pdf,image/jpeg,image/png,image/webp',
        mimeTypesNative: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      });
      if (!f) return;
      if (typeof f.size === 'number' && f.size > INSTITUTION_DOC_RULE.maxBytes) {
        setError('Document exceeds the 10 MB limit.');
        return;
      }
      setPickedDoc(f);
    } catch (e: any) {
      setError(e?.message || 'Could not select document.');
    }
  };

  const handleUploadDocument = async () => {
    if (!application || !statusToken.trim() || !pickedDoc) {
      setError('Load your application with a status token and pick a PDF or image first.');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await festsSocialApi.uploadInstitutionDocument(application.id, statusToken.trim(), docKind, pickedDoc);
      setPickedDoc(null);
      const updated = await festsSocialApi.getInstitutionApplicationStatus(statusToken.trim());
      setApplication(updated);
      setInfo('Verification document uploaded securely.');
    } catch (e: any) {
      setError(e?.message || 'Document upload failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose} accessibilityLabel="Close Institution Onboarding">
            <Ionicons name="arrow-back" size={22} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
              INSTITUTION ONBOARDING
            </Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>Onboard Your College</Text>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <LiquidGlassCard isDark={theme.isDark} radius={16} contentStyle={styles.tabRow}>
            {[
              { key: 'apply' as const, label: 'Submit Application' },
              { key: 'status' as const, label: 'Status & Documents' },
            ].map((t) => (
              <TouchableOpacity
                key={t.key}
                onPress={() => {
                  setTab(t.key);
                  setError(null);
                }}
                style={[styles.tabBtn, tab === t.key && { backgroundColor: theme.primary }]}
              >
                <Text style={{ color: tab === t.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 13 }}>
                  {t.label}
                </Text>
              </TouchableOpacity>
            ))}
          </LiquidGlassCard>

          {error && (
            <View style={[styles.msgBox, { borderColor: '#DC2626', backgroundColor: 'rgba(220,38,38,0.12)' }]}>
              <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 12.5 }}>{error}</Text>
            </View>
          )}
          {info && (
            <View style={[styles.msgBox, { borderColor: '#059669', backgroundColor: 'rgba(5,150,105,0.12)' }]}>
              <Text style={{ color: theme.success, fontWeight: '800', fontSize: 12.5 }}>{info}</Text>
            </View>
          )}

          {tab === 'apply' ? (
            <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
              <Text style={[styles.secHead, { color: theme.text }]}>1. College Details</Text>
              <TextInput value={instName} onChangeText={setInstName} placeholder="Institution Name *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={city} onChangeText={setCity} placeholder="City *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
                <TextInput value={stateRegion} onChangeText={setStateRegion} placeholder="State / Region" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={country} onChangeText={setCountry} placeholder="Country" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
                <TextInput value={timezone} onChangeText={setTimezone} placeholder="Timezone (Asia/Kolkata)" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              </View>
              <TextInput value={domainsCsv} onChangeText={setDomainsCsv} autoCapitalize="none" placeholder="Official email domain(s), comma-separated (e.g. college.edu.in) *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <TextInput value={websiteUrl} onChangeText={setWebsiteUrl} autoCapitalize="none" placeholder="Official Website URL (optional)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />

              <Text style={[styles.secHead, { color: theme.text, marginTop: 8 }]}>2. Primary College Admin Applicant</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {TITLES.map((t) => (
                  <TouchableOpacity key={t || 'none'} onPress={() => setTitle(t)} style={[styles.chip, { backgroundColor: title === t ? theme.primary : theme.bgElevated, borderColor: theme.border }]}>
                    <Text style={{ color: title === t ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '800' }}>{t || 'No Title'}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TextInput value={appName} onChangeText={setAppName} placeholder="Full Name *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <TextInput value={appEmail} onChangeText={setAppEmail} autoCapitalize="none" keyboardType="email-address" placeholder="Official College Email *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <TextInput value={appPassword} onChangeText={setAppPassword} secureTextEntry placeholder="Admin Account Password (min 8 chars) *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={empId} onChangeText={setEmpId} placeholder="Employee ID *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
                <TextInput value={dept} onChangeText={setDept} placeholder="Department *" placeholderTextColor={theme.textMuted} style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {DESIGNATIONS.map((d) => (
                  <TouchableOpacity key={d} onPress={() => setDesignation(d)} style={[styles.chip, { backgroundColor: designation === d ? theme.primary : theme.bgElevated, borderColor: theme.border }]}>
                    <Text style={{ color: designation === d ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '800' }}>{d}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {designation === 'Other' && (
                <TextInput value={desigOther} onChangeText={setDesigOther} placeholder="Specify Designation *" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              )}
              <TextInput value={phone} onChangeText={setPhone} placeholder="Official Phone (optional)" placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]} />
              <TextInput value={note} onChangeText={setNote} placeholder="Note for CampusLine Founders (optional)" multiline placeholderTextColor={theme.textMuted} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated, minHeight: 58 }]} />

              <TouchableOpacity disabled={busy} onPress={handleSubmitApplication} style={[styles.primaryBtn, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}>
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '900' }}>Submit Onboarding Application</Text>}
              </TouchableOpacity>
            </LiquidGlassCard>
          ) : (
            <>
              <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
                <Text style={[styles.secHead, { color: theme.text }]}>Track Application Status</Text>
                <Text style={{ fontSize: 12, color: theme.textMuted }}>
                  Enter your single-application status token (sent via `X-Status-Token` header).
                </Text>
                <TextInput
                  value={statusToken}
                  onChangeText={setStatusToken}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="Paste status token..."
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                />
                <TouchableOpacity disabled={busy} onPress={handleCheckStatus} style={[styles.primaryBtn, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}>
                  {busy ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '900' }}>Check Status</Text>}
                </TouchableOpacity>
              </LiquidGlassCard>

              {application && (
                <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text, flex: 1 }}>
                      {application.institution_name}
                    </Text>
                    <View style={[styles.badge, { backgroundColor: theme.primarySoft }]}>
                      <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 11 }}>
                        {application.status.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ fontSize: 12, color: theme.textMuted }}>
                    {application.city}, {application.country} · {application.timezone} · Submitted{' '}
                    {formatCollegeTime(application.created_at, application.timezone, 'date')}
                  </Text>
                  {application.review_note && (
                    <Text style={{ fontSize: 12.5, color: theme.text }}>Founder Note: {application.review_note}</Text>
                  )}

                  {application.status === 'pending' && (
                    <View style={{ gap: 8, marginTop: 6 }}>
                      <Text style={{ fontWeight: '900', fontSize: 13.5, color: theme.text }}>
                        Upload Proof Document (PDF / Image ≤ 10 MB)
                      </Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                        {DOC_KINDS.map((dk) => (
                          <TouchableOpacity
                            key={dk.key}
                            onPress={() => setDocKind(dk.key)}
                            style={[styles.chip, { backgroundColor: docKind === dk.key ? theme.primary : theme.bgElevated, borderColor: theme.border }]}
                          >
                            <Text style={{ color: docKind === dk.key ? '#FFF' : theme.text, fontSize: 11.5, fontWeight: '800' }}>
                              {dk.label}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                      <TouchableOpacity
                        onPress={handlePickDocument}
                        style={[styles.outlineBtn, { borderColor: theme.primary }]}
                      >
                        <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12.5 }}>
                          {pickedDoc ? `Selected: ${pickedDoc.name}` : 'Choose PDF or Image File'}
                        </Text>
                      </TouchableOpacity>
                      {pickedDoc && (
                        <TouchableOpacity
                          disabled={busy}
                          onPress={handleUploadDocument}
                          style={[styles.primaryBtn, { backgroundColor: '#059669' }]}
                        >
                          {busy ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: '#FFF', fontWeight: '900' }}>Upload Document</Text>}
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </LiquidGlassCard>
              )}
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  body: { padding: 16, gap: 12, maxWidth: 620, width: '100%', alignSelf: 'center', paddingBottom: 56 },
  tabRow: { flexDirection: 'row', padding: 4, gap: 6 },
  tabBtn: { flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: 'center' },
  msgBox: { padding: 12, borderRadius: 14, borderWidth: 1 },
  secHead: { fontSize: 15, fontWeight: '900' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13.5 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  primaryBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  outlineBtn: { paddingVertical: 10, borderRadius: 12, borderWidth: 1.4, alignItems: 'center', justifyContent: 'center' },
});
