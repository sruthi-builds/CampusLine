import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform } from 'react-native';
import * as Linking from 'expo-linking';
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
  const incomingUrl = Linking.useURL();
  const [token, setToken] = useState(params.token || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof params.token === 'string' && params.token.trim().length > 0) {
      setToken(params.token.trim());
      return;
    }
    if (incomingUrl) {
      const parsed = Linking.parse(incomingUrl);
      const qTok = parsed.queryParams?.token;
      if (typeof qTok === 'string' && qTok.trim().length > 0) {
        setToken(qTok.trim());
      }
    }
  }, [incomingUrl, params.token]);

  const onSubmit = async () => {
    setError(null);
    setMsg(null);
    const trimmedToken = token.trim();
    if (!trimmedToken) {
      setError('Please enter the reset token from your email.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token: trimmedToken, new_password: newPassword }),
      });
      setMsg(res.message);
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired password reset link.');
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
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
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
            placeholder="Paste reset token from email"
          />
          <DestInput
            theme="campus"
            label="New Password (min 8 chars)"
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
            textContentType="newPassword"
          />
          <DestInput
            theme="campus"
            label="Confirm New Password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
            textContentType="newPassword"
          />
          <DestButton theme="campus" title="Update Password" onPress={onSubmit} loading={loading} disabled={loading} />
        </DestPanel>
      </KeyboardAvoidingView>
    </DestinationScreen>
  );
}
