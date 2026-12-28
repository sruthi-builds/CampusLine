import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestChipRow,
  DestInput,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { SERIF_FONT } from '@/theme/destinations';

type Mode = 'Apply' | 'Check Status';
type AllowedRole = 'both' | 'student' | 'faculty' | 'college_admin';
type DocKind = 'authorization_letter' | 'accreditation' | 'institutional_id' | 'domain_proof' | 'other';

const TITLES = ['Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'] as const;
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
const DOMAIN_ROLES: { value: AllowedRole; label: string }[] = [
  { value: 'both', label: 'Both' },
  { value: 'student', label: 'Student' },
  { value: 'faculty', label: 'Faculty' },
  { value: 'college_admin', label: 'Admin' },
];
const DOC_KINDS: { value: DocKind; label: string }[] = [
  { value: 'authorization_letter', label: 'Authorization Letter' },
  { value: 'accreditation', label: 'Accreditation' },
  { value: 'institutional_id', label: 'Institutional ID' },
  { value: 'domain_proof', label: 'Domain Proof' },
  { value: 'other', label: 'Other' },
];

interface DomainDraft {
  domain: string;
  allowed_role: AllowedRole;
}

interface PendingDocDraft {
  uri: string;
  name: string;
  mimeType: string;
  doc_kind: DocKind;
  file?: File;
}

interface UploadedDocOut {
  id: string;
  doc_kind: string;
  original_filename: string;
  content_type: string;
  byte_size: number;
  created_at: string;
}

interface SubmitResp {
  id: string;
  status: string;
  institution_name: string;
  college_slug: string;
  existing_college_matched: boolean;
  status_token: string;
  message: string;
}

interface StatusResp {
  id: string;
  institution_name: string;
  college_slug: string;
  city: string;
  status: 'pending' | 'approved' | 'rejected';
  official_domains: { domain: string; allowed_role: string }[];
  documents: UploadedDocOut[];
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function InstitutionApplyScreen() {
  const t = useDestination('campus');
  const [mode, setMode] = useState<Mode>('Apply');
  const [loading, setLoading] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Institution details (all start empty — no prefilled defaults)
  const [institutionName, setInstitutionName] = useState('');
  const [collegeSlug, setCollegeSlug] = useState('');
  const [city, setCity] = useState('');
  const [stateRegion, setStateRegion] = useState('');
  const [country, setCountry] = useState('');
  const [timezone, setTimezone] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');

  // Official email domains
  const [domainInput, setDomainInput] = useState('');
  const [domainRole, setDomainRole] = useState<AllowedRole | ''>('');
  const [domains, setDomains] = useState<DomainDraft[]>([]);

  // Email & ID formats + academic metadata
  const [studentEmailFormat, setStudentEmailFormat] = useState('');
  const [facultyEmailFormat, setFacultyEmailFormat] = useState('');
  const [studentRegRegex, setStudentRegRegex] = useState('');
  const [studentIdPrefix, setStudentIdPrefix] = useState('');
  const [facultyEmpRegex, setFacultyEmpRegex] = useState('');
  const [facultyIdPrefix, setFacultyIdPrefix] = useState('');
  const [departmentsRaw, setDepartmentsRaw] = useState('');
  const [designationsRaw, setDesignationsRaw] = useState('');

  // Initial Primary College Administrator applicant details
  const [applicantTitle, setApplicantTitle] = useState<string>('');
  const [applicantName, setApplicantName] = useState('');
  const [applicantEmail, setApplicantEmail] = useState('');
  const [applicantPassword, setApplicantPassword] = useState('');
  const [applicantEmployeeId, setApplicantEmployeeId] = useState('');
  const [applicantDepartment, setApplicantDepartment] = useState('');
  const [applicantDesignation, setApplicantDesignation] = useState('');
  const [applicantDesignationOther, setApplicantDesignationOther] = useState('');
  const [applicantPhone, setApplicantPhone] = useState('');
  const [applicantNote, setApplicantNote] = useState('');

  // Supporting documents queued before submission
  const [selectedDocKind, setSelectedDocKind] = useState<DocKind>('authorization_letter');
  const [queuedDocs, setQueuedDocs] = useState<PendingDocDraft[]>([]);

  // Submission confirmation / status tracking
  const [submitted, setSubmitted] = useState<SubmitResp | null>(null);
  const [uploadedDocs, setUploadedDocs] = useState<UploadedDocOut[]>([]);
  const [statusTokenInput, setStatusTokenInput] = useState('');
  const [statusResult, setStatusResult] = useState<StatusResp | null>(null);

  const addDomain = () => {
    setError(null);
    const cleaned = domainInput.trim().toLowerCase().replace(/^@/, '');
    if (!cleaned || !cleaned.includes('.')) {
      setError('Enter a valid official domain like college.edu.in.');
      return;
    }
    if (!domainRole) {
      setError('Select which account role can use this domain before adding it.');
      return;
    }
    if (domains.some((d) => d.domain === cleaned)) {
      setError(`Domain @${cleaned} is already in your list.`);
      return;
    }
    setDomains((prev) => [...prev, { domain: cleaned, allowed_role: domainRole }]);
    setDomainInput('');
    setDomainRole('');
  };

  const removeDomain = (domain: string) => {
    setDomains((prev) => prev.filter((d) => d.domain !== domain));
  };

  const uploadSingleDocument = async (
    appId: string,
    statusToken: string,
    doc: PendingDocDraft
  ): Promise<UploadedDocOut> => {
    const form = new FormData();
    form.append('doc_kind', doc.doc_kind);
    if (Platform.OS === 'web' && doc.file) {
      form.append('file', doc.file, doc.name);
    } else {
      form.append('file', {
        uri: doc.uri,
        name: doc.name,
        type: doc.mimeType,
      } as unknown as Blob);
    }
    const res = await fetch(`${API_BASE_URL}/institutions/applications/${encodeURIComponent(appId)}/documents`, {
      method: 'POST',
      headers: { 'X-Status-Token': statusToken },
      body: form,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const detail = typeof parsed?.detail === 'string' ? parsed.detail : `Upload failed (${res.status})`;
      throw new Error(detail);
    }
    return parsed as unknown as UploadedDocOut;
  };

  const pickSupportingDocument = async (attachToSubmitted: boolean) => {
    setError(null);
    const totalCount = attachToSubmitted ? uploadedDocs.length : queuedDocs.length;
    if (totalCount >= 5) {
      setError('At most 5 supporting documents can be attached.');
      return;
    }
    const picked = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (picked.canceled || !picked.assets || picked.assets.length === 0) return;
    const asset = picked.assets[0];
    const mime = (asset.mimeType || 'application/pdf').toLowerCase();
    const draft: PendingDocDraft = {
      uri: asset.uri,
      name: asset.name || 'supporting-document',
      mimeType: mime,
      doc_kind: selectedDocKind,
      file: (asset as { file?: File }).file,
    };

    if (attachToSubmitted && submitted) {
      setUploadingDoc(true);
      try {
        const up = await uploadSingleDocument(submitted.id, submitted.status_token, draft);
        setUploadedDocs((prev) => [...prev, up]);
        setMsg(`Uploaded ${up.original_filename}.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Document upload failed.');
      } finally {
        setUploadingDoc(false);
      }
      return;
    }
    setQueuedDocs((prev) => [...prev, draft]);
  };

  const onSubmitApplication = async () => {
    setError(null);
    setMsg(null);
    if (!institutionName.trim() || !city.trim() || !country.trim()) {
      setError('Please enter institution name, city, and country.');
      return;
    }
    if (domains.length === 0) {
      setError('Add at least one official institution email domain.');
      return;
    }
    if (
      !applicantName.trim() ||
      !applicantEmail.trim() ||
      applicantPassword.length < 8 ||
      !applicantEmployeeId.trim() ||
      !applicantDepartment.trim() ||
      !applicantDesignation
    ) {
      setError('Complete all required initial administrator details (password minimum 8 characters).');
      return;
    }
    if (applicantDesignation === 'Other' && !applicantDesignationOther.trim()) {
      setError('Please specify your designation.');
      return;
    }

    setLoading(true);
    try {
      const resp = await apiRequest<SubmitResp>('/institutions/applications', {
        method: 'POST',
        body: JSON.stringify({
          institution_name: institutionName.trim(),
          college_slug: collegeSlug.trim() || undefined,
          city: city.trim(),
          state_region: stateRegion.trim() || undefined,
          country: country.trim(),
          timezone: timezone.trim() || 'Asia/Kolkata',
          website_url: websiteUrl.trim() || undefined,
          official_domains: domains,
          student_email_format: studentEmailFormat.trim() || undefined,
          faculty_email_format: facultyEmailFormat.trim() || undefined,
          student_reg_regex: studentRegRegex.trim() || undefined,
          student_id_prefix: studentIdPrefix.trim() || undefined,
          faculty_emp_regex: facultyEmpRegex.trim() || undefined,
          faculty_id_prefix: facultyIdPrefix.trim() || undefined,
          departments: splitCommaList(departmentsRaw),
          designations: splitCommaList(designationsRaw),
          applicant_title: applicantTitle || undefined,
          applicant_name: applicantName.trim(),
          applicant_email: applicantEmail.trim(),
          applicant_password: applicantPassword,
          applicant_employee_id: applicantEmployeeId.trim(),
          applicant_department: applicantDepartment.trim(),
          applicant_designation: applicantDesignation,
          applicant_designation_other_text:
            applicantDesignation === 'Other' ? applicantDesignationOther.trim() : undefined,
          applicant_phone: applicantPhone.trim() || undefined,
          applicant_note: applicantNote.trim() || undefined,
        }),
      });
      setSubmitted(resp);
      setStatusTokenInput(resp.status_token);

      const done: UploadedDocOut[] = [];
      const uploadErrors: string[] = [];
      for (const doc of queuedDocs) {
        try {
          done.push(await uploadSingleDocument(resp.id, resp.status_token, doc));
        } catch (uErr) {
          uploadErrors.push(`${doc.name}: ${uErr instanceof Error ? uErr.message : 'failed'}`);
        }
      }
      setUploadedDocs(done);
      setQueuedDocs([]);
      if (uploadErrors.length > 0) {
        setError(`Application submitted, but some uploads failed: ${uploadErrors.join('; ')}`);
      }
      setMsg(resp.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit application.');
    } finally {
      setLoading(false);
    }
  };

  const checkStatus = async () => {
    setError(null);
    setMsg(null);
    const tok = statusTokenInput.trim();
    if (tok.length < 16) {
      setError('Enter the full status tracking token from your submission confirmation or email.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<StatusResp>('/institutions/applications/status', {
        headers: { 'X-Status-Token': tok },
      });
      setStatusResult(data);
    } catch (err) {
      setStatusResult(null);
      setError(err instanceof Error ? err.message : 'Could not fetch application status.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Institution Onboarding"
      title="Register Your College"
      subtitle="Submit your institution and initial Primary College Administrator for founder review. No access or domain activation is granted until approval."
    >
      <DestChipRow
        theme="campus"
        options={['Apply', 'Check Status'] as const}
        value={mode}
        onSelect={(m) => {
          setMode(m as Mode);
          setError(null);
          setMsg(null);
        }}
      />

      {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
      {msg ? <DestBanner theme="campus" text={msg} tone="success" /> : null}

      {mode === 'Apply' && submitted ? (
        <DestPanel theme="campus">
          <View style={styles.rowBetween}>
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              Application Submitted
            </Text>
            <DestBadge theme="campus" label="PENDING REVIEW" tone="accent" />
          </View>
          <Text style={{ color: t.text, fontSize: 13.5, lineHeight: 20 }}>
            <Text style={{ fontWeight: '800' }}>{submitted.institution_name}</Text> ({submitted.college_slug}) is
            queued for founder review. Email domains remain inactive and no administrator account is created until
            a founder explicitly approves this application.
          </Text>
          <View style={[styles.tokenBox, { borderColor: t.border, backgroundColor: t.surfaceAlt }]}>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700' }}>APPLICATION ID</Text>
            <Text selectable style={{ color: t.text, fontSize: 12.5, fontWeight: '700' }}>
              {submitted.id}
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 11.5, fontWeight: '700', marginTop: 6 }}>
              PRIVATE STATUS TRACKING TOKEN (SAVE THIS)
            </Text>
            <Text selectable style={{ color: t.accent, fontSize: 12.5, fontWeight: '800' }}>
              {submitted.status_token}
            </Text>
          </View>

          <Text style={[styles.subHeading, { color: t.text }]}>
            Supporting Documents ({uploadedDocs.length}/5)
          </Text>
          {uploadedDocs.map((d) => (
            <Text key={d.id} style={{ color: t.textMuted, fontSize: 12.5 }}>
              • {d.original_filename} ({d.doc_kind}) · {Math.ceil(d.byte_size / 1024)} KB
            </Text>
          ))}
          <DestChipRow
            theme="campus"
            options={DOC_KINDS.map((k) => k.label)}
            value={DOC_KINDS.find((k) => k.value === selectedDocKind)?.label || 'Authorization Letter'}
            onSelect={(lbl) => {
              const found = DOC_KINDS.find((k) => k.label === lbl);
              if (found) setSelectedDocKind(found.value);
            }}
          />
          <DestButton
            theme="campus"
            title="Upload Supporting Document (PDF/Image)"
            variant="secondary"
            loading={uploadingDoc}
            onPress={() => void pickSupportingDocument(true)}
          />
          <DestButton
            theme="campus"
            title="Track Application Status"
            onPress={() => {
              setMode('Check Status');
              void checkStatus();
            }}
          />
        </DestPanel>
      ) : null}

      {mode === 'Apply' && !submitted ? (
        <>
          <DestPanel theme="campus">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              1. Institution Information
            </Text>
            <DestInput
              theme="campus"
              label="Institution Name *"
              value={institutionName}
              onChangeText={setInstitutionName}
              placeholder="Official college or university name"
            />
            <DestInput
              theme="campus"
              label="Short Slug (optional)"
              value={collegeSlug}
              onChangeText={setCollegeSlug}
              autoCapitalize="none"
              placeholder="e.g. snuc"
            />
            <DestInput
              theme="campus"
              label="City *"
              value={city}
              onChangeText={setCity}
              placeholder="City"
            />
            <DestInput
              theme="campus"
              label="State / Region"
              value={stateRegion}
              onChangeText={setStateRegion}
              placeholder="State or province"
            />
            <DestInput
              theme="campus"
              label="Country *"
              value={country}
              onChangeText={setCountry}
              placeholder="e.g. India"
            />
            <DestInput
              theme="campus"
              label="Timezone"
              value={timezone}
              onChangeText={setTimezone}
              autoCapitalize="none"
              placeholder="e.g. Asia/Kolkata"
            />
            <DestInput
              theme="campus"
              label="Official Website URL"
              value={websiteUrl}
              onChangeText={setWebsiteUrl}
              autoCapitalize="none"
              keyboardType="url"
              placeholder="https://example.edu.in"
            />
          </DestPanel>

          <DestPanel theme="campus">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              2. Official Email Domains *
            </Text>
            <DestInput
              theme="campus"
              label="Domain"
              value={domainInput}
              onChangeText={setDomainInput}
              autoCapitalize="none"
              placeholder="e.g. college.edu.in"
            />
            <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>Allowed role for this domain</Text>
            <View style={styles.chipWrap}>
              {DOMAIN_ROLES.map((r) => {
                const active = domainRole === r.value;
                return (
                  <Pressable
                    key={r.value}
                    onPress={() => setDomainRole(r.value)}
                    style={[
                      styles.choiceChip,
                      {
                        borderColor: active ? t.accent : t.border,
                        backgroundColor: active ? t.accent : t.surfaceAlt,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? t.onAccent : t.text, fontSize: 12.5, fontWeight: '700' }}>
                      {r.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <DestButton theme="campus" title="Add Domain" variant="secondary" onPress={addDomain} />
            {domains.map((d) => (
              <View key={d.domain} style={[styles.rowBetween, styles.listRow, { borderColor: t.border }]}>
                <Text style={{ color: t.text, fontSize: 13.5, fontWeight: '700' }}>
                  @{d.domain} · {d.allowed_role}
                </Text>
                <Pressable onPress={() => removeDomain(d.domain)}>
                  <Text style={{ color: t.danger, fontSize: 12.5, fontWeight: '800' }}>Remove</Text>
                </Pressable>
              </View>
            ))}
          </DestPanel>

          <DestPanel theme="campus">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              3. Formats & Academic Structure
            </Text>
            <DestInput
              theme="campus"
              label="Student Email Format Example"
              value={studentEmailFormat}
              onChangeText={setStudentEmailFormat}
              autoCapitalize="none"
              placeholder="e.g. nameYYNNNNNN@college.edu.in"
            />
            <DestInput
              theme="campus"
              label="Faculty Email Format Example"
              value={facultyEmailFormat}
              onChangeText={setFacultyEmailFormat}
              autoCapitalize="none"
              placeholder="e.g. firstname.lastname@college.edu.in"
            />
            <DestInput
              theme="campus"
              label="Student Registration Number Prefix"
              value={studentIdPrefix}
              onChangeText={setStudentIdPrefix}
              autoCapitalize="characters"
              placeholder="Optional prefix"
            />
            <DestInput
              theme="campus"
              label="Student Registration Number Regex"
              value={studentRegRegex}
              onChangeText={setStudentRegRegex}
              autoCapitalize="none"
              placeholder="Optional regex pattern"
            />
            <DestInput
              theme="campus"
              label="Faculty Employee ID Prefix"
              value={facultyIdPrefix}
              onChangeText={setFacultyIdPrefix}
              autoCapitalize="characters"
              placeholder="Optional prefix"
            />
            <DestInput
              theme="campus"
              label="Faculty Employee ID Regex"
              value={facultyEmpRegex}
              onChangeText={setFacultyEmpRegex}
              autoCapitalize="none"
              placeholder="Optional regex pattern"
            />
            <DestInput
              theme="campus"
              label="Departments (comma-separated)"
              value={departmentsRaw}
              onChangeText={setDepartmentsRaw}
              placeholder="e.g. CSE, ECE, Mathematics, Management"
            />
            <DestInput
              theme="campus"
              label="Faculty Designations (comma-separated)"
              value={designationsRaw}
              onChangeText={setDesignationsRaw}
              placeholder="e.g. Dean, HoD, Professor, Registrar"
            />
          </DestPanel>

          <DestPanel theme="campus">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              4. Initial Primary College Administrator
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
              Must use an official email belonging to one of the non-student domains above. Account is created only
              after founder approval.
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>Title (optional)</Text>
            <View style={styles.chipWrap}>
              {TITLES.map((opt) => {
                const active = applicantTitle === opt;
                return (
                  <Pressable
                    key={opt}
                    onPress={() => setApplicantTitle(active ? '' : opt)}
                    style={[
                      styles.choiceChip,
                      {
                        borderColor: active ? t.accent : t.border,
                        backgroundColor: active ? t.accent : t.surfaceAlt,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? t.onAccent : t.text, fontSize: 12, fontWeight: '700' }}>
                      {opt}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <DestInput
              theme="campus"
              label="Full Name *"
              value={applicantName}
              onChangeText={setApplicantName}
              placeholder="Administrator full name"
            />
            <DestInput
              theme="campus"
              label="Official Institutional Email *"
              value={applicantEmail}
              onChangeText={setApplicantEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="admin@college.edu.in"
            />
            <DestInput
              theme="campus"
              label="Password (min 8 chars) *"
              value={applicantPassword}
              onChangeText={setApplicantPassword}
              secureTextEntry
              placeholder="Choose a strong password"
            />
            <DestInput
              theme="campus"
              label="Employee ID *"
              value={applicantEmployeeId}
              onChangeText={setApplicantEmployeeId}
              autoCapitalize="characters"
              placeholder="Official employee ID"
            />
            <DestInput
              theme="campus"
              label="Department *"
              value={applicantDepartment}
              onChangeText={setApplicantDepartment}
              placeholder="Department or office"
            />
            <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700' }}>Designation *</Text>
            <View style={styles.chipWrap}>
              {DESIGNATIONS.map((opt) => {
                const active = applicantDesignation === opt;
                return (
                  <Pressable
                    key={opt}
                    onPress={() => setApplicantDesignation(opt)}
                    style={[
                      styles.choiceChip,
                      {
                        borderColor: active ? t.accent : t.border,
                        backgroundColor: active ? t.accent : t.surfaceAlt,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? t.onAccent : t.text, fontSize: 12, fontWeight: '700' }}>
                      {opt}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {applicantDesignation === 'Other' ? (
              <DestInput
                theme="campus"
                label="Specify Designation *"
                value={applicantDesignationOther}
                onChangeText={setApplicantDesignationOther}
                placeholder="Enter your designation"
              />
            ) : null}
            <DestInput
              theme="campus"
              label="Phone Number (optional)"
              value={applicantPhone}
              onChangeText={setApplicantPhone}
              keyboardType="phone-pad"
              placeholder="Contact number for verification"
            />
            <DestInput
              theme="campus"
              label="Notes for Founder Review (optional)"
              value={applicantNote}
              onChangeText={setApplicantNote}
              multiline
              placeholder="Authorization details or institutional context"
            />
          </DestPanel>

          <DestPanel theme="campus">
            <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
              5. Supporting Documents (Encrypted, Optional at Submit)
            </Text>
            <Text style={{ color: t.textMuted, fontSize: 12.5, lineHeight: 18 }}>
              Upload up to 5 PDF, JPEG, PNG, or WEBP files (max 10 MB each). Files are encrypted at rest and viewable
              only by platform founders (audit-logged).
            </Text>
            <View style={styles.chipWrap}>
              {DOC_KINDS.map((k) => {
                const active = selectedDocKind === k.value;
                return (
                  <Pressable
                    key={k.value}
                    onPress={() => setSelectedDocKind(k.value)}
                    style={[
                      styles.choiceChip,
                      {
                        borderColor: active ? t.accent : t.border,
                        backgroundColor: active ? t.accent : t.surfaceAlt,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? t.onAccent : t.text, fontSize: 12, fontWeight: '700' }}>
                      {k.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <DestButton
              theme="campus"
              title="Attach Document"
              variant="secondary"
              onPress={() => void pickSupportingDocument(false)}
            />
            {queuedDocs.map((q, idx) => (
              <View key={`${q.name}-${idx}`} style={[styles.rowBetween, styles.listRow, { borderColor: t.border }]}>
                <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }} numberOfLines={1}>
                  {q.name} · {q.doc_kind}
                </Text>
                <Pressable onPress={() => setQueuedDocs((prev) => prev.filter((_, i) => i !== idx))}>
                  <Text style={{ color: t.danger, fontSize: 12.5, fontWeight: '800' }}>Remove</Text>
                </Pressable>
              </View>
            ))}
          </DestPanel>

          <DestButton
            theme="campus"
            title="Submit Institution Application"
            loading={loading}
            onPress={() => void onSubmitApplication()}
          />
        </>
      ) : null}

      {mode === 'Check Status' ? (
        <DestPanel theme="campus">
          <Text style={[styles.sectionTitle, { color: t.accent, fontFamily: SERIF_FONT }]}>
            Check Onboarding Status
          </Text>
          <DestInput
            theme="campus"
            label="Private Status Tracking Token"
            value={statusTokenInput}
            onChangeText={setStatusTokenInput}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Paste your tracking token"
          />
          <DestButton theme="campus" title="Check Status" loading={loading} onPress={() => void checkStatus()} />

          {statusResult ? (
            <View style={[styles.tokenBox, { borderColor: t.border, backgroundColor: t.surfaceAlt, marginTop: 8 }]}>
              <View style={styles.rowBetween}>
                <Text style={{ color: t.text, fontWeight: '800', fontSize: 15, flex: 1 }}>
                  {statusResult.institution_name}
                </Text>
                <DestBadge
                  theme="campus"
                  label={statusResult.status.toUpperCase()}
                  tone={
                    statusResult.status === 'approved'
                      ? 'success'
                      : statusResult.status === 'rejected'
                      ? 'danger'
                      : 'accent'
                  }
                />
              </View>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                {statusResult.city} · slug: {statusResult.college_slug}
              </Text>
              <Text style={{ color: t.text, fontSize: 12.5 }}>
                Domains: {statusResult.official_domains.map((d) => `@${d.domain} (${d.allowed_role})`).join(', ')}
              </Text>
              <Text style={{ color: t.textMuted, fontSize: 12.5 }}>
                Documents attached: {statusResult.documents.length}
              </Text>
              {statusResult.review_note ? (
                <Text style={{ color: t.text, fontSize: 12.5, marginTop: 4 }}>
                  Founder note: {statusResult.review_note}
                </Text>
              ) : null}
              {statusResult.status === 'approved' ? (
                <DestButton
                  theme="campus"
                  title="Log In as Primary Admin"
                  onPress={() => router.replace('/login')}
                />
              ) : null}
            </View>
          ) : null}
        </DestPanel>
      ) : null}
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  subHeading: { fontSize: 13.5, fontWeight: '800', marginTop: 4 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  listRow: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  tokenBox: { borderWidth: 1.2, borderRadius: 12, padding: 12, gap: 5 },
});
