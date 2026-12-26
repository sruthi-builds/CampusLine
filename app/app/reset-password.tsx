import React, { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestInput,
  DestPanel,
  DestinationScreen,
} from '@/components/world/DestinationScreen';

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
    <DestinationScreen
      theme="campus"
      kicker="Account Recovery"
      title="Reset Password"
      subtitle="Enter your reset token and choose a new password."
    >
      <DestPanel theme="campus">
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        {msg ? (
          <>
            <DestBanner theme="campus" text={msg} tone="success" />
            <DestButton theme="campus" title="Back to Log In" onPress={() => router.replace('/login')} />
          </>
        ) : null}
        <DestInput
          theme="campus"
          label="Reset Token"
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="oneTimeCode"
        />
        <DestInput
          theme="campus"
          label="New Password (min 8 chars)"
          value={newPassword}
          onChangeText={setNewPassword}
          secureTextEntry
          textContentType="newPassword"
        />
        <DestButton theme="campus" title="Update Password" onPress={onSubmit} loading={loading} />
      </DestPanel>
    </DestinationScreen>
  );
}
