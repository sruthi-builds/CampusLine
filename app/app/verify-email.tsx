import React, { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBanner,
  DestButton,
  DestDivider,
  DestInput,
  DestPanel,
  DestinationScreen,
} from '@/components/world/DestinationScreen';
import { nextAuthenticatedRoute, useAuth, UserProfile } from '@/context/AuthContext';

interface TokenResp {
  access_token: string;
  refresh_token: string;
  user: UserProfile;
}

function extractToken(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/[?&]token=([^&#\s]+)/i);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return trimmed;
}

export default function VerifyEmailScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const { setSession } = useAuth();
  const initialToken = typeof params.token === 'string' ? extractToken(params.token) : '';

  const [token, setToken] = useState(initialToken);
  const [resendEmail, setResendEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showResend, setShowResend] = useState(false);
  const autoVerifiedRef = useRef<string | null>(null);
  const verifyingRef = useRef(false);

  const verify = async (rawInput: string) => {
    const cleaned = extractToken(rawInput);
    if (!cleaned || verifyingRef.current || loading) return;
    Keyboard.dismiss();
    if (cleaned.length < 16) {
      setError('Verification token looks too short. Paste the complete token or link from your email.');
      return;
    }
    verifyingRef.current = true;
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const data = await apiRequest<TokenResp>('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: cleaned }),
      });
      await setSession(data);
      const nextRoute = nextAuthenticatedRoute(data.user);
      setSuccess(
        nextRoute === '/home'
          ? 'Email verified! Entering CampusLine…'
          : nextRoute === '/college-pending'
          ? "Email verified! Your college isn't verified yet — redirecting…"
          : nextRoute === '/id-check'
          ? 'Email verified! Redirecting to college ID photo capture…'
          : 'Email verified! Redirecting to verification status…'
      );
      setTimeout(() => router.replace(nextRoute), 350);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed';
      const low = msg.toLowerCase();
      if (low.includes('already verified') || low.includes('already exists')) {
        setError('This college email is already verified. Please log in to continue.');
      } else if (low.includes('expired')) {
        setError('This verification link has expired. Use Resend Verification Link below for a fresh token.');
        setShowResend(true);
      } else if (low.includes('already been used') || low.includes('replaced')) {
        setError('This verification token was already used or replaced by a newer link. Request a fresh token or log in.');
        setShowResend(true);
      } else if (low.includes('network request failed') || low.includes('timed out')) {
        setError('Could not reach the server. Check your Wi-Fi connection and tap Verify to retry.');
      } else {
        setError(msg);
      }
    } finally {
      verifyingRef.current = false;
      setLoading(false);
    }
  };

  const resend = async () => {
    const cleanEmail = resendEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Enter your registered college email address to resend a verification token.');
      return;
    }
    if (resending) return;
    Keyboard.dismiss();
    setError(null);
    setResendMessage(null);
    setResending(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: cleanEmail }),
      });
      setResendMessage(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend verification email.');
    } finally {
      setResending(false);
    }
  };

  useEffect(() => {
    const deepToken = typeof params.token === 'string' ? extractToken(params.token) : '';
    if (deepToken.length >= 16 && autoVerifiedRef.current !== deepToken) {
      autoVerifiedRef.current = deepToken;
      setToken(deepToken);
      void verify(deepToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.token]);

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Verification"
      title="Verify Your Email"
      subtitle="Confirm your college inbox to continue to CampusLine."
    >
      <DestPanel theme="campus">
        <DestBanner
          theme="campus"
          text="Open the link in your college email, or paste the verification link or token from Gmail below."
          tone="info"
        />
        {error ? <DestBanner theme="campus" text={error} tone="error" /> : null}
        {success ? <DestBanner theme="campus" text={success} tone="success" /> : null}
        {resendMessage ? <DestBanner theme="campus" text={resendMessage} tone="success" /> : null}

        <DestInput
          theme="campus"
          label="Verification Token or Link"
          value={token}
          onChangeText={(txt) => {
            setToken(txt);
            if (error) setError(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="oneTimeCode"
          placeholder="Paste token or full verification link"
        />
        <DestButton
          theme="campus"
          title="Verify Email & Continue"
          onPress={() => void verify(token)}
          loading={loading}
          disabled={!token.trim() || Boolean(success)}
        />

        <DestDivider theme="campus" />

        {!showResend ? (
          <DestButton
            theme="campus"
            title="Need a New Verification Link?"
            variant="secondary"
            onPress={() => setShowResend(true)}
          />
        ) : (
          <>
            <DestInput
              theme="campus"
              label="Registered College Email"
              value={resendEmail}
              onChangeText={(txt) => {
                setResendEmail(txt);
                if (error) setError(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="you@college.edu"
            />
            <DestButton
              theme="campus"
              title="Resend Verification Link"
              variant="secondary"
              onPress={() => void resend()}
              loading={resending}
            />
          </>
        )}

        <DestButton
          theme="campus"
          title="Back to Log In"
          variant="secondary"
          onPress={() => router.replace('/login')}
        />
        <DestButton
          theme="campus"
          title="Register Again"
          variant="secondary"
          onPress={() => router.replace('/register')}
        />
      </DestPanel>
    </DestinationScreen>
  );
}
