import React, { useEffect, useState } from 'react';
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
  const [token, setToken] = useState(params.token || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verify = async (rawToken: string) => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<TokenResp>('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: rawToken.trim() }),
      });
      await setSession(data);
      router.replace('/id-check');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (params.token && params.token.length >= 16) {
      void verify(params.token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.token]);

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Verification"
      title="Verify Your Email"
      subtitle="Confirm your college inbox to unlock live ID verification."
    >
      <DestPanel theme="campus">
        <DestBanner
          theme="campus"
          text="Paste the single-use verification token from your college email (in local dev, check backend/storage/mail_outbox)."
          tone="info"
        />
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        <DestInput
          theme="campus"
          label="Verification Token"
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="oneTimeCode"
          placeholder="Paste token from email link"
        />
        <DestButton
          theme="campus"
          title="Verify Email & Create Account"
          onPress={() => verify(token)}
          loading={loading}
          disabled={!token.trim()}
        />
      </DestPanel>
    </DestinationScreen>
  );
}
