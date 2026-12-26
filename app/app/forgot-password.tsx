import React, { useState } from 'react';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton, Screen } from '@/components/UI';

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setMsg(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Card>
        {error ? <Banner text={error} tone="error" /> : null}
        {msg ? <Banner text={msg} tone="success" /> : null}
        <Field
          label="Account Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="you@snuchennai.edu.in"
        />
        <PrimaryButton title="Send Reset Link" onPress={onSubmit} loading={loading} />
        <PrimaryButton
          title="Enter Reset Token"
          variant="secondary"
          onPress={() => router.push('/reset-password')}
        />
      </Card>
    </Screen>
  );
}
