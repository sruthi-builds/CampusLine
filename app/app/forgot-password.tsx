import React, { useState } from 'react';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestInput,
  DestPanel,
  DestinationScreen,
} from '@/components/world/DestinationScreen';

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setMsg(null);
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@') || !trimmed.includes('.')) {
      setError('Please enter a valid email address.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email: trimmed }),
      });
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Account Recovery"
      title="Forgot Password"
      subtitle="We will send a single-use reset token to your registered email address."
    >
      <DestPanel theme="campus">
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        {msg ? <DestBanner theme="campus" text={msg} tone="success" /> : null}
        <DestInput
          theme="campus"
          label="Account Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="you@snuchennai.edu.in"
        />
        <DestButton theme="campus" title="Send Reset Link" onPress={onSubmit} loading={loading} />
        <DestButton
          theme="campus"
          title="Enter Reset Token"
          variant="secondary"
          onPress={() => router.push('/reset-password')}
        />
      </DestPanel>
    </DestinationScreen>
  );
}
