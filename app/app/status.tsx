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
import { useAuth } from '@/context/AuthContext';
import { SERIF_FONT } from '@/theme/destinations';

interface StatusResp {
  user_status: string;
  latest_submission: {
    id: string;
    status: string;
    auto_decision: string;
    review_reason: string | null;
    checks: { flags?: string[]; note?: string };
    created_at: string;
  } | null;
}

export default function StatusScreen() {
  const { accessToken, refreshUser, logout } = useAuth();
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
      if (updated?.status === 'active' || updated?.role === 'founder') {
        router.replace('/home');
      }
    } finally {
      setLoading(false);
    }
  }, [accessToken, refreshUser]);

  useEffect(() => {
    void load();
  }, [load]);

  const st = data?.user_status || 'pending_id';

  return (
    <DestinationScreen
      theme="campus"
      kicker="CampusLine Gate"
      title="Verification Status"
      subtitle="Track your encrypted ID review progress."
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
          text={
            st === 'id_review'
              ? 'Your encrypted live ID check is in the Founder Review Queue. You will be notified once reviewed.'
              : st === 'retake'
              ? `Please retake your ID verification photo. ${data?.latest_submission?.review_reason || ''}`
              : st === 'rejected'
              ? `Your verification was rejected: ${data?.latest_submission?.review_reason || 'No reason provided.'}`
              : 'Complete your live camera ID check to unlock CampusLine.'
          }
        />
        {data?.latest_submission?.checks?.flags?.length ? (
          <Text style={{ color: t.textMuted, fontSize: 13 }}>
            Quality flags: {data.latest_submission.checks.flags.join(', ')}
          </Text>
        ) : null}
        <DestButton theme="campus" title="Refresh Status" onPress={load} loading={loading} />
        {(st === 'pending_id' || st === 'retake' || st === 'rejected') ? (
          <DestButton
            theme="campus"
            title="Capture Live ID Check"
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
