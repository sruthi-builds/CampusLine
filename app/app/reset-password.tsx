import React, { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton, Screen } from '@/components/UI';

export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const [token, setToken] = useState(params.token || '');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setMsg(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), new_password: newPassword }),
      });
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Card>
        {error ? <Banner text={error} tone="error" /> : null}
        {msg ? (
          <>
            <Banner text={msg} tone="success" />
            <PrimaryButton title="Back to Log In" onPress={() => router.replace('/login')} />
          </>
        ) : null}
        <Field
          label="Reset Token"
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="oneTimeCode"
        />
        <Field
          label="New Password (min 8 chars)"
          value={newPassword}
          onChangeText={setNewPassword}
          secureTextEntry
          textContentType="newPassword"
        />
        <PrimaryButton title="Update Password" onPress={onSubmit} loading={loading} />
      </Card>
    </Screen>
  );
}
