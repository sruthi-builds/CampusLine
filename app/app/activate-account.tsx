import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestInput,
  DestPanel,
  DestinationScreen,
} from '@/components/world/DestinationScreen';
import { useAuth, UserProfile } from '@/context/AuthContext';

interface TokenResp {
  access_token: string;
  refresh_token: string;
  user: UserProfile;
}

export default function ActivateAccountScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const { setSession } = useAuth();
  const [token, setToken] = useState(params.token || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof params.token === 'string' && params.token.trim().length > 0) {
      setToken(params.token.trim());
    }
  }, [params.token]);

  const onActivate = async () => {
    setError(null);
    const trimmed = token.trim();
    if (!trimmed) {
      setError('Please enter the activation token from your college email.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<TokenResp>('/auth/activate-account', {
        method: 'POST',
        body: JSON.stringify({ token: trimmed, password }),
      });
      await setSession(data);
      if (data.user.status === 'active') {
        router.replace('/home');
      } else if (data.user.status === 'pending_id' || data.user.status === 'retake') {
        router.replace('/id-check');
      } else {
        router.replace('/status');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired activation link.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Student Onboarding"
      title="Activate Your Account"
      subtitle="Enter your single-use activation token and choose your own password."
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <DestPanel theme="campus">
          {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
          <DestInput
            theme="campus"
            label="Activation Token"
            value={token}
            onChangeText={setToken}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="oneTimeCode"
            placeholder="Paste token from your college email"
          />
          <DestInput
            theme="campus"
            label="Choose Password (min 8 chars)"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            textContentType="newPassword"
          />
          <DestInput
            theme="campus"
            label="Confirm Password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
            textContentType="newPassword"
          />
          <DestButton
            theme="campus"
            title="Activate Account"
            onPress={onActivate}
            loading={loading}
            disabled={loading}
          />
        </DestPanel>
      </KeyboardAvoidingView>
    </DestinationScreen>
  );
}
