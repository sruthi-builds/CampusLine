import React, { useEffect, useRef, useState } from 'react';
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

export default function VerifyEmailScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const { setSession } = useAuth();
  const initialToken = typeof params.token === 'string' ? params.token.trim() : '';

  const [token, setToken] = useState(initialToken);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoVerifiedRef = useRef<string | null>(null);

  const verify = async (rawToken: string) => {
    const cleaned = rawToken.trim();
    if (!cleaned || loading) return;
    if (cleaned.length < 16) {
      setError('Verification token looks too short. Paste the complete token from your email.');
      return;
    }
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const data = await apiRequest<TokenResp>('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: cleaned }),
      });
      await setSession(data);
      setSuccess('Email verified! Redirecting to live ID verification...');
      setTimeout(() => router.replace('/id-check'), 450);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed';
      if (msg.toLowerCase().includes('already been used')) {
        setError('This verification token has already been used. Please log in instead.');
      } else if (msg.toLowerCase().includes('expired')) {
        setError('This verification link has expired. Please register again to get a fresh link.');
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const deepToken = typeof params.token === 'string' ? params.token.trim() : '';
    if (deepToken.length >= 16 && autoVerifiedRef.current !== deepToken) {
      autoVerifiedRef.current = deepToken;
      setToken(deepToken);
      void verify(deepToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.token]);

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <DestinationScreen
        theme="campus"
        kicker="CampusLine Verification"
        title="Verify Your Email"
        subtitle="Confirm your college inbox to unlock live ID verification."
      >
        <DestPanel theme="campus">
          <DestBanner
            theme="campus"
            text="Open the verification link from your college email, or paste the single-use token below (server-verified)."
            tone="info"
          />
          {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
          {success ? <DestBanner theme="campus" text={success} tone="success" /> : null}
          <DestInput
            theme="campus"
            label="Verification Token"
            value={token}
            onChangeText={(txt) => {
              setToken(txt);
              if (error) setError(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="oneTimeCode"
            placeholder="Paste token from email link"
          />
          <DestButton
            theme="campus"
            title="Verify Email & Create Account"
            onPress={() => void verify(token)}
            loading={loading}
            disabled={!token.trim() || Boolean(success)}
          />
          <DestButton
            theme="campus"
            title="Back to Log In"
            variant="secondary"
            onPress={() => router.replace('/login')}
          />
        </DestPanel>
      </DestinationScreen>
    </KeyboardAvoidingView>
  );
}
