import React, { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, Field, PrimaryButton, Screen } from '@/components/UI';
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
    <Screen>
      <Card>
        <Banner
          text="Paste the single-use verification token from your college email (in local dev, check backend/storage/mail_outbox)."
          tone="info"
        />
        {error ? <Banner text={error} tone="error" /> : null}
        <Field
          label="Verification Token"
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="oneTimeCode"
          placeholder="Paste token from email link"
        />
        <PrimaryButton
          title="Verify Email & Create Account"
          onPress={() => verify(token)}
          loading={loading}
          disabled={!token.trim()}
        />
      </Card>
    </Screen>
  );
}
