import React, { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '@/api/client';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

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
  const { palette } = useTheme();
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
    <Screen>
      <Card>
        <Text style={{ color: palette.text, fontSize: 18, fontWeight: '700' }}>
          Account Status: {st.toUpperCase()}
        </Text>
        <Banner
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
          <Text style={{ color: palette.textMuted, fontSize: 13 }}>
            Quality flags: {data.latest_submission.checks.flags.join(', ')}
          </Text>
        ) : null}
        <PrimaryButton title="Refresh Status" onPress={load} loading={loading} />
        {(st === 'pending_id' || st === 'retake' || st === 'rejected') ? (
          <PrimaryButton
            title="Capture Live ID Check"
            variant="secondary"
            onPress={() => router.push('/id-check')}
          />
        ) : null}
        <PrimaryButton
          title="Log Out"
          variant="secondary"
          onPress={async () => {
            await logout();
            router.replace('/');
          }}
        />
      </Card>
    </Screen>
  );
}
