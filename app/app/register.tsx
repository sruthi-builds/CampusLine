import React, { useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestChipRow,
  DestInput,
  DestPanel,
  DestSelect,
  DestinationScreen,
} from '@/components/world/DestinationScreen';
import { DESTINATION_THEMES } from '@/theme/destinations';

type AccountRole = 'Student' | 'Faculty' | 'Management';

const ACCOUNT_ROLES: readonly AccountRole[] = ['Student', 'Faculty', 'Management'];

const STREAMS = [
  'CSE', 'AI & DS', 'IoT', 'Cyber Security', 'IT', 'ECE', 'EEE',
  'Mechanical', 'Civil', 'Chemical', 'Biotech', 'Commerce', 'Economics', 'Law', 'Other',
] as const;

const TITLES = ['Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'] as const;

const FACULTY_DEPARTMENTS = [
  'Computer Science & Engineering',
  'AI & Data Science',
  'Internet of Things (IoT)',
  'Cyber Security',
  'Information Technology',
  'Electronics & Communication (ECE)',
  'Electrical & Electronics (EEE)',
  'Mechanical Engineering',
  'Civil Engineering',
  'Chemical Engineering',
  'Biotechnology',
  'Commerce',
  'Economics',
  'Law',
  'Mathematics & Sciences',
  'Humanities',
  'Other',
] as const;

const MANAGEMENT_DEPARTMENTS = [
  'Administration',
  'Student Affairs',
  'Admissions',
  'Examinations',
  'Academics',
  'Finance',
  'Library',
  'Placement Cell',
  'Hostel & Campus Life',
  'IT Services',
  'Other',
] as const;

const FACULTY_DESIGNATIONS = [
  'Assistant Professor',
  'Associate Professor',
  'Professor',
  'HoD',
  'Dean',
  'Other',
] as const;

const MANAGEMENT_DESIGNATIONS = [
  'Dean',
  'Registrar',
  'Student Affairs',
  'HoD',
  'Other',
] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatSubmitError(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'Registration failed. Please check your details and try again.';
  }
  const msg = err.message || '';
  const low = msg.toLowerCase();
  if (
    low.includes('network request failed') ||
    low.includes('failed to fetch') ||
    low.includes('networkerror')
  ) {
    return 'Unable to reach the server. Check your Wi-Fi connection and try again.';
  }
  if (low.includes('timed out')) {
    return 'Request timed out. Check your connection and tap Send Verification Link to retry.';
  }
  return msg || 'Registration failed. Please try again.';
}

export default function RegisterScreen() {
  const campusTheme = DESTINATION_THEMES.campus;
  const submittingRef = useRef(false);

  const [accountRole, setAccountRole] = useState<AccountRole>('Student');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Student fields — all initially empty, no hardcoded defaults
  const [regNumber, setRegNumber] = useState('');
  const [batch, setBatch] = useState('');
  const [gradYear, setGradYear] = useState('');
  const [stream, setStream] = useState('');
  const [streamOtherText, setStreamOtherText] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [classSection, setClassSection] = useState('');

  // Faculty / Management fields — all initially empty, no hardcoded defaults
  const [title, setTitle] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [department, setDepartment] = useState('');
  const [departmentOtherText, setDepartmentOtherText] = useState('');
  const [designation, setDesignation] = useState('');
  const [designationOtherText, setDesignationOtherText] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const clearFeedback = () => {
    if (error) setError(null);
  };

  const resetRoleSpecificFields = () => {
    setRegNumber('');
    setBatch('');
    setGradYear('');
    setStream('');
    setStreamOtherText('');
    setSpecialization('');
    setClassSection('');
    setTitle('');
    setEmployeeId('');
    setDepartment('');
    setDepartmentOtherText('');
    setDesignation('');
    setDesignationOtherText('');
  };

  const handleRoleChange = (nextRole: string) => {
    if (nextRole === accountRole) return;
    Keyboard.dismiss();
    setAccountRole(nextRole as AccountRole);
    resetRoleSpecificFields();
    setError(null);
    setSuccess(null);
  };

  const validateForm = (): string | null => {
    const cleanName = name.trim();
    const cleanEmail = email.trim();

    if (cleanName.length < 2) {
      return 'Please enter your full name (at least 2 characters).';
    }
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      return 'Please enter a valid official college email address.';
    }
    if (password.length < 8) {
      return 'Password must be at least 8 characters long.';
    }

    if (accountRole === 'Student') {
      if (regNumber.trim().length < 2) {
        return 'Please enter your registration number.';
      }
      if (batch.trim().length < 2) {
        return 'Please enter your batch (for example, 2024-2028).';
      }
      const gradYearText = gradYear.trim();
      const parsedYear = Number(gradYearText);
      if (!/^\d{4}$/.test(gradYearText) || !Number.isInteger(parsedYear) || parsedYear < 2020 || parsedYear > 2040) {
        return 'Please enter a valid 4-digit graduation year (2020–2040).';
      }
      if (!stream) {
        return 'Please select your stream / department.';
      }
      if (stream === 'Other' && !streamOtherText.trim()) {
        return 'Please specify your stream.';
      }
      return null;
    }

    // Faculty or Management
    if (employeeId.trim().length < 2) {
      return 'Please enter your employee ID.';
    }
    if (!department) {
      return 'Please select your department.';
    }
    if (department === 'Other' && departmentOtherText.trim().length < 2) {
      return 'Please specify your department (at least 2 characters).';
    }
    if (!designation) {
      return 'Please select your designation.';
    }
    if (designation === 'Other' && !designationOtherText.trim()) {
      return 'Please specify your designation.';
    }
    return null;
  };

  const onSubmit = async () => {
    if (submittingRef.current || loading) return;
    Keyboard.dismiss();

    const validationError = validateForm();
    if (validationError) {
      setSuccess(null);
      setError(validationError);
      return;
    }

    submittingRef.current = true;
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      if (accountRole === 'Student') {
        const res = await apiRequest<{ message: string }>('/auth/register/student', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            email: email.trim(),
            password,
            reg_number: regNumber.trim(),
            batch: batch.trim(),
            grad_year: Number(gradYear.trim()),
            stream,
            stream_other_text: stream === 'Other' ? streamOtherText.trim() : null,
            specialization: specialization.trim() || null,
            class_section: classSection.trim() || null,
          }),
        });
        setSuccess(res.message);
      } else {
        const resolvedDepartment =
          department === 'Other' ? departmentOtherText.trim() : department;
        const res = await apiRequest<{ message: string }>('/auth/register/faculty', {
          method: 'POST',
          body: JSON.stringify({
            title: title || null,
            name: name.trim(),
            email: email.trim(),
            password,
            employee_id: employeeId.trim(),
            kind: accountRole === 'Faculty' ? 'faculty' : 'management',
            department: resolvedDepartment,
            designation,
            designation_other_text:
              designation === 'Other' ? designationOtherText.trim() : null,
          }),
        });
        setSuccess(res.message);
      }
    } catch (err) {
      setError(formatSubmitError(err));
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  const departmentOptions =
    accountRole === 'Faculty' ? FACULTY_DEPARTMENTS : MANAGEMENT_DEPARTMENTS;
  const designationOptions =
    accountRole === 'Faculty' ? FACULTY_DESIGNATIONS : MANAGEMENT_DESIGNATIONS;

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Admissions"
      title="Create Account"
      subtitle="Register with your approved college email to receive a single-use verification link."
    >
      <DestPanel theme="campus">
        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionLabel, { color: campusTheme.textMuted }]}>
            Account Type
          </Text>
          <DestChipRow
            theme="campus"
            options={ACCOUNT_ROLES}
            value={accountRole}
            onSelect={handleRoleChange}
          />
        </View>

        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        {success ? (
          <>
            <DestBanner theme="campus" text={success} tone="success" />
            <DestButton
              theme="campus"
              title="Enter Verification Token"
              variant="secondary"
              onPress={() => router.push('/verify-email')}
            />
          </>
        ) : null}

        <DestInput
          theme="campus"
          label="Full Name"
          value={name}
          onChangeText={(v) => {
            setName(v);
            clearFeedback();
          }}
          placeholder="As printed on college ID"
          autoCapitalize="words"
          returnKeyType="next"
        />
        <DestInput
          theme="campus"
          label="Official College Email"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            clearFeedback();
            if (success) setSuccess(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="you@college.edu"
          returnKeyType="next"
        />
        <DestInput
          theme="campus"
          label="Password (min 8 chars)"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            clearFeedback();
          }}
          secureTextEntry
          textContentType="newPassword"
          placeholder="Choose a strong password"
          returnKeyType="next"
        />

        {accountRole === 'Student' ? (
          <>
            <DestInput
              theme="campus"
              label="Registration Number"
              value={regNumber}
              onChangeText={(v) => {
                setRegNumber(v);
                clearFeedback();
              }}
              placeholder="Enter registration number"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="next"
            />
            <DestInput
              theme="campus"
              label="Batch"
              value={batch}
              onChangeText={(v) => {
                setBatch(v);
                clearFeedback();
              }}
              placeholder="e.g. 2024-2028"
              autoCorrect={false}
              returnKeyType="next"
            />
            <DestInput
              theme="campus"
              label="Graduation Year"
              value={gradYear}
              onChangeText={(v) => {
                setGradYear(v.replace(/[^\d]/g, '').slice(0, 4));
                clearFeedback();
              }}
              keyboardType="number-pad"
              placeholder="e.g. 2028"
              maxLength={4}
              returnKeyType="done"
            />
            <DestSelect
              theme="campus"
              label="Stream / Department"
              placeholder="Select Department"
              options={STREAMS}
              value={stream}
              onSelect={(v) => {
                setStream(v);
                if (v !== 'Other') setStreamOtherText('');
                clearFeedback();
              }}
            />
            {stream === 'Other' ? (
              <DestInput
                theme="campus"
                label="Specify Stream"
                value={streamOtherText}
                onChangeText={(v) => {
                  setStreamOtherText(v);
                  clearFeedback();
                }}
                placeholder="Enter your stream"
              />
            ) : null}
            <DestInput
              theme="campus"
              label="Specialization (optional)"
              value={specialization}
              onChangeText={(v) => {
                setSpecialization(v);
                clearFeedback();
              }}
              placeholder="Optional"
            />
            <DestInput
              theme="campus"
              label="Class / Section (optional)"
              value={classSection}
              onChangeText={(v) => {
                setClassSection(v);
                clearFeedback();
              }}
              placeholder="Optional"
              autoCapitalize="characters"
            />
          </>
        ) : (
          <>
            <DestSelect
              theme="campus"
              label="Title (optional)"
              placeholder="Select Title (optional)"
              options={TITLES}
              value={title}
              allowClear
              onSelect={(v) => {
                setTitle(v);
                clearFeedback();
              }}
            />
            <DestInput
              theme="campus"
              label="Employee ID"
              value={employeeId}
              onChangeText={(v) => {
                setEmployeeId(v);
                clearFeedback();
              }}
              placeholder="Enter employee ID"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="done"
            />
            <DestSelect
              theme="campus"
              label="Department"
              placeholder="Select Department"
              options={departmentOptions}
              value={department}
              onSelect={(v) => {
                setDepartment(v);
                if (v !== 'Other') setDepartmentOtherText('');
                clearFeedback();
              }}
            />
            {department === 'Other' ? (
              <DestInput
                theme="campus"
                label="Specify Department"
                value={departmentOtherText}
                onChangeText={(v) => {
                  setDepartmentOtherText(v);
                  clearFeedback();
                }}
                placeholder="Enter your department"
              />
            ) : null}
            <DestSelect
              theme="campus"
              label="Designation"
              placeholder="Select Designation"
              options={designationOptions}
              value={designation}
              onSelect={(v) => {
                setDesignation(v);
                if (v !== 'Other') setDesignationOtherText('');
                clearFeedback();
              }}
            />
            {designation === 'Other' ? (
              <DestInput
                theme="campus"
                label="Specify Designation"
                value={designationOtherText}
                onChangeText={(v) => {
                  setDesignationOtherText(v);
                  clearFeedback();
                }}
                placeholder="Enter your designation"
              />
            ) : null}
          </>
        )}

        <View style={styles.submitWrap}>
          <DestButton
            theme="campus"
            title={success ? 'Resend Verification Link' : 'Send Verification Link'}
            onPress={() => void onSubmit()}
            loading={loading}
          />
        </View>
      </DestPanel>
    </DestinationScreen>
  );
}

const styles = StyleSheet.create({
  sectionBlock: { gap: 6 },
  sectionLabel: { fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
  submitWrap: { paddingTop: 6 },
});
