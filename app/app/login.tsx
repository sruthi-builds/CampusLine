import React, { useState } from 'react';
import { Platform, Pressable, Text } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton, Screen } from '@/components/UI';
import { useAuth, UserProfile } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface TokenResp {
  access_token: string;
  refresh_token: string;
  user: UserProfile;
}

export default function LoginScreen() {
  const { setSession } = useAuth();
  const { palette } = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<TokenResp>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password, device_label: `expo-${Platform.OS}` }),
      });
      await setSession(data);
      if (data.user.role === 'founder' || data.user.status === 'active') {
        router.replace('/home');
      } else if (data.user.status === 'pending_id' || data.user.status === 'retake') {
        router.replace('/id-check');
      } else {
        router.replace('/status');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Card>
        {error ? <Banner text={error} tone="error" /> : null}
        <Field
          label="College or Founder Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="you@snuchennai.edu.in"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          placeholder="Enter your password"
        />
        <PrimaryButton title="Log In" onPress={onSubmit} loading={loading} />
        <Pressable onPress={() => router.push('/forgot-password')} style={{ alignItems: 'center', paddingTop: 4 }}>
          <Text style={{ color: palette.primary, fontWeight: '600', fontSize: 13 }}>
            Forgot your password?
          </Text>
        </Pressable>
      </Card>
    </Screen>
  );
}
