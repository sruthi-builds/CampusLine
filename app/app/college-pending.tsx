import React, { useState } from 'react';
import { Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { isCollegeVerified, nextAuthenticatedRoute, useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

export default function CollegePendingScreen() {
  const params = useLocalSearchParams<{ state?: string }>();
  const { user, accessToken, refreshUser, logout } = useAuth();
  const t = useDestination('campus');

  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const rawState =
    user?.college?.verification_state ||
    (params.state === 'suspended' ? 'suspended' : 'unverified');
  const isSuspended = rawState === 'suspended';
  const collegeName = user?.college?.name || 'your institution';

  const handleCheckAgain = async () => {
    setMessage(null);
    if (!accessToken) {
      router.replace('/login');
      return;
    }
    setChecking(true);
    try {
      const updated = await refreshUser();
      if (!updated) {
        setMessage('Could not check verification status right now. Please try again.');
        return;
      }
      if (isCollegeVerified(updated)) {
        router.replace(nextAuthenticatedRoute(updated));
        return;
      }
      setMessage(
        updated.college?.verification_state === 'suspended'
          ? `Verification for ${updated.college.name} is still suspended. Please check back later.`
          : `${updated.college?.name || 'Your college'} still isn't verified yet. Please check back later.`
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <DestinationScreen
      theme="campus"
      kicker="Institution Verification"
      title={isSuspended ? 'College Verification Suspended' : "Your college isn't verified yet."}
      subtitle={
        isSuspended
          ? `Access for ${collegeName} is temporarily paused.`
          : `Access will become available after ${collegeName} is verified.`
      }
    >
      <DestPanel theme="campus">
        <DestBadge
          theme="campus"
          label={isSuspended ? 'Verification Suspended' : 'Pending College Verification'}
          tone="danger"
        />
        <Text style={{ color: t.text, fontSize: 19, fontWeight: '800', fontFamily: SERIF_FONT }}>
          {isSuspended
            ? 'Verification is temporarily paused.'
            : "Your college isn't verified yet."}
        </Text>
        <DestBanner
          theme="campus"
          tone="warning"
          text={
            isSuspended
              ? `Verification for ${collegeName} is currently suspended by CampusLine. Your email verification and submitted details are saved safely — access will resume once verification is restored.`
              : `Your email has been verified and your submitted details are preserved. You do not need to register again, and individual students are not sent to founder approval. Access will become available automatically once ${collegeName} is verified.`
          }
        />
        {user?.email ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>
            Signed in as: {user.email}
            {user.email_verified_at ? ' (email verified)' : ''}
          </Text>
        ) : null}
        {message ? <DestBanner theme="campus" tone="info" text={message} /> : null}

        <DestButton
          theme="campus"
          title={accessToken ? 'Check Again' : 'Try Logging In Again'}
          onPress={() => void handleCheckAgain()}
          loading={checking}
        />
        {accessToken ? (
          <DestButton
            theme="campus"
            title="Log Out"
            variant="secondary"
            onPress={async () => {
              await logout();
              router.replace('/');
            }}
          />
        ) : (
          <DestButton
            theme="campus"
            title="Back to Home"
            variant="secondary"
            onPress={() => router.replace('/')}
          />
        )}
      </DestPanel>
    </DestinationScreen>
  );
}
