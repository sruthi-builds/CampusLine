import React, { useState } from 'react';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestChipRow,
  DestInput,
  DestPanel,
  DestinationScreen,
} from '@/components/world/DestinationScreen';

const STREAMS = [
  'CSE', 'AI & DS', 'IoT', 'Cyber Security', 'IT', 'ECE', 'EEE',
  'Mechanical', 'Civil', 'Chemical', 'Biotech', 'Commerce', 'Economics', 'Law', 'Other',
] as const;

const TITLES = ['Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mx.', 'Other'] as const;
const DESIGNATIONS = [
  'Assistant Professor', 'Associate Professor', 'Professor',
  'HoD', 'Dean', 'Registrar', 'Student Affairs', 'Other',
] as const;

export default function RegisterScreen() {
  const [accountType, setAccountType] = useState<'Student' | 'Faculty / Management'>('Student');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Student fields
  const [regNumber, setRegNumber] = useState('');
  const [batch, setBatch] = useState('2024-2028');
  const [gradYear, setGradYear] = useState('2028');
  const [stream, setStream] = useState<string>('CSE');
  const [streamOtherText, setStreamOtherText] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [classSection, setClassSection] = useState('');

  // Faculty/management fields
  const [title, setTitle] = useState<string>('');
  const [employeeId, setEmployeeId] = useState('');
  const [kind, setKind] = useState<'faculty' | 'management'>('faculty');
  const [department, setDepartment] = useState('');
  const [designation, setDesignation] = useState<string>('Assistant Professor');
  const [designationOtherText, setDesignationOtherText] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      if (accountType === 'Student') {
        const res = await apiRequest<{ message: string }>('/auth/register/student', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email: email.trim(),
            password,
            reg_number: regNumber,
            batch,
            grad_year: Number(gradYear),
            stream,
            stream_other_text: stream === 'Other' ? streamOtherText : null,
            specialization: specialization || null,
            class_section: classSection || null,
          }),
        });
        setSuccess(res.message);
      } else {
        const res = await apiRequest<{ message: string }>('/auth/register/faculty', {
          method: 'POST',
          body: JSON.stringify({
            title: title || null,
            name,
            email: email.trim(),
            password,
            employee_id: employeeId,
            kind,
            department,
            designation,
            designation_other_text: designation === 'Other' ? designationOtherText : null,
          }),
        });
        setSuccess(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Admissions"
      title="Create Account"
      subtitle="Register with your approved college email to receive a single-use verification link."
    >
      <DestPanel theme="campus">
        <DestChipRow
          theme="campus"
          options={['Student', 'Faculty / Management']}
          value={accountType}
          onSelect={(v) => setAccountType(v as 'Student' | 'Faculty / Management')}
        />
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

        <DestInput theme="campus" label="Full Name" value={name} onChangeText={setName} placeholder="As printed on college ID" />
        <DestInput
          theme="campus"
          label="Official College Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="name@snuchennai.edu.in"
        />
        <DestInput
          theme="campus"
          label="Password (min 8 chars)"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="newPassword"
          placeholder="Choose a strong password"
        />

        {accountType === 'Student' ? (
          <>
            <DestInput theme="campus" label="Registration Number" value={regNumber} onChangeText={setRegNumber} placeholder="SNUC24IOT042" />
            <DestInput theme="campus" label="Batch" value={batch} onChangeText={setBatch} placeholder="2024-2028" />
            <DestInput theme="campus" label="Graduation Year" value={gradYear} onChangeText={setGradYear} keyboardType="number-pad" placeholder="2028" />
            <DestChipRow theme="campus" options={STREAMS} value={stream} onSelect={setStream} />
            {stream === 'Other' ? (
              <DestInput theme="campus" label="Specify Stream" value={streamOtherText} onChangeText={setStreamOtherText} />
            ) : null}
            <DestInput theme="campus" label="Specialization (optional)" value={specialization} onChangeText={setSpecialization} />
            <DestInput theme="campus" label="Class / Section (optional)" value={classSection} onChangeText={setClassSection} placeholder="IOT-B" />
          </>
        ) : (
          <>
            <DestChipRow theme="campus" options={TITLES} value={title} onSelect={setTitle} />
            <DestInput theme="campus" label="Employee ID" value={employeeId} onChangeText={setEmployeeId} placeholder="EMP-CSE-108" />
            <DestChipRow
              theme="campus"
              options={['faculty', 'management']}
              value={kind}
              onSelect={(v) => setKind(v as 'faculty' | 'management')}
            />
            <DestInput theme="campus" label="Department" value={department} onChangeText={setDepartment} placeholder="Computer Science & Engineering" />
            <DestChipRow theme="campus" options={DESIGNATIONS} value={designation} onSelect={setDesignation} />
            {designation === 'Other' ? (
              <DestInput theme="campus" label="Specify Designation" value={designationOtherText} onChangeText={setDesignationOtherText} />
            ) : null}
          </>
        )}

        <DestButton theme="campus" title="Send Verification Link" onPress={onSubmit} loading={loading} />
      </DestPanel>
    </DestinationScreen>
  );
}
