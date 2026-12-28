import React, { useState } from 'react';
import { Platform, Pressable, Text } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestInput,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { nextAuthenticatedRoute, useAuth, UserProfile } from '@/context/AuthContext';

interface TokenResp {
  access_token: string;
  refresh_token: string;
  user: UserProfile;
}

export default function LoginScreen() {
  const { setSession } = useAuth();
  const t = useDestination('campus');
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
      router.replace(nextAuthenticatedRoute(data.user));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Login failed';
      const low = msg.toLowerCase();
      if (low.includes("isn't verified yet")) {
        router.replace('/college-pending?state=unverified');
        return;
      }
      if (low.includes('verification is currently suspended')) {
        router.replace('/college-pending?state=suspended');
        return;
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Gate"
      title="Welcome Back"
      subtitle="Sign in with your verified college or founder account to enter the campus."
    >
      <DestPanel theme="campus">
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        <DestInput
          theme="campus"
          label="College or Founder Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="emailAddress"
          keyboardType="email-address"
          placeholder="you@snuchennai.edu.in"
        />
        <DestInput
          theme="campus"
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          placeholder="Enter your password"
        />
        <DestButton theme="campus" title="Log In" onPress={onSubmit} loading={loading} />
        <Pressable onPress={() => router.push('/forgot-password')} style={{ alignItems: 'center', paddingTop: 4 }}>
          <Text style={{ color: t.accent, fontWeight: '700', fontSize: 13 }}>
            Forgot your password?
          </Text>
        </Pressable>
        <Pressable onPress={() => router.push('/activate-account')} style={{ alignItems: 'center', paddingTop: 2 }}>
          <Text style={{ color: t.textMuted, fontWeight: '600', fontSize: 12.5 }}>
            Have a college activation token? Activate account
          </Text>
        </Pressable>
      </DestPanel>
    </DestinationScreen>
  );
}
