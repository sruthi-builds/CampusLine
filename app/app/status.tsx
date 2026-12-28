import React, { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import {
  DestBadge,
  DestBanner,
  DestButton,
  DestPanel,
  DestinationScreen,
  useDestination,
} from '@/components/world/DestinationScreen';
import { isCollegeVerified, useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

interface StatusResp {
  user_role?: string;
  user_status: string;
  id_submitted?: boolean;
  id_photo_locked?: boolean;
  college_verified?: boolean;
  college_verification_state?: 'verified' | 'unverified' | 'suspended';
  verification_suspended?: boolean;
  latest_submission: {
    id: string;
    mode?: string;
    status: string;
    auto_decision: string;
    review_reason: string | null;
    checks: { flags?: string[]; note?: string };
    created_at: string;
  } | null;
}

export default function StatusScreen() {
  const { user, accessToken, refreshUser, logout } = useAuth();
  const t = useDestination('campus');
  const [data, setData] = useState<StatusResp | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    try {
      const resp = await apiRequest<StatusResp>('/verification/status', { token: accessToken });
      setData(resp);
      const updated = await refreshUser();
      if (resp.college_verified === false || (updated && !isCollegeVerified(updated))) {
        router.replace(
          resp.college_verification_state === 'suspended'
            ? '/college-pending?state=suspended'
            : '/college-pending?state=unverified'
        );
        return;
      }
      if (resp.user_status === 'active' || updated?.status === 'active' || updated?.role === 'founder') {
        router.replace('/home');
      }
    } finally {
      setLoading(false);
    }
  }, [accessToken, refreshUser]);

  useEffect(() => {
    void load();
  }, [load]);

  const st = data?.user_status || user?.status || 'pending_id';
  const canCapture =
    (st === 'pending_id' || st === 'retake' || st === 'rejected') && !data?.id_submitted;

  const bannerText =
    st === 'id_review'
      ? data?.verification_suspended
        ? 'Your college ID photo has been saved. Your college verification is temporarily paused — an administrator will unlock access once verification resumes.'
        : 'Your college ID card is pending administrator review. You will be notified once complete.'
      : st === 'retake'
      ? `Please retake your college ID card photo. ${data?.latest_submission?.review_reason || ''}`
      : st === 'rejected'
      ? `Your verification was rejected: ${data?.latest_submission?.review_reason || 'No reason provided.'}`
      : 'Capture one clear photo of your college ID card to activate your account and enter CampusLine.';

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Gate"
      title="Verification Status"
      subtitle="Track your identity verification progress."
      refreshing={loading}
      onRefresh={load}
    >
      <DestPanel theme="campus">
        <DestBadge
          theme="campus"
          label={`Status: ${st}`}
          tone={st === 'rejected' ? 'danger' : st === 'active' ? 'success' : 'accent'}
        />
        <Text style={{ color: t.text, fontSize: 19, fontWeight: '800', fontFamily: SERIF_FONT }}>
          Account Status: {st.toUpperCase()}
        </Text>
        <DestBanner
          theme="campus"
          tone={st === 'rejected' ? 'error' : st === 'retake' ? 'warning' : 'info'}
          text={bannerText}
        />
        {data?.latest_submission?.checks?.flags?.length ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>
            Quality flags: {data.latest_submission.checks.flags.join(', ')}
          </Text>
        ) : null}
        <DestButton theme="campus" title="Refresh Status" onPress={load} loading={loading} />
        {canCapture ? (
          <DestButton
            theme="campus"
            title="Capture College ID Photo"
            variant="secondary"
            onPress={() => router.push('/id-check')}
          />
        ) : null}
        <DestButton
          theme="campus"
          title="Log Out"
          variant="secondary"
          onPress={async () => {
            await logout();
            router.replace('/');
          }}
        />
      </DestPanel>
    </DestinationScreen>
  );
}
