import React from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useTheme } from '@/context/ThemeContext';

/** Phase 0 placeholder — Workstream B implements faculty club management on `feature/faculty-management`. */
export default function ManageClubsPlaceholder() {
  const { palette } = useTheme();

  const goBackToHome = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/home');
    }
  };

  return (
    <Screen>
      <Card>
        <Text style={{ color: palette.text, fontSize: 18, fontWeight: '700' }}>
          Faculty & Management Workspace
        </Text>
        <Banner
          tone="info"
          text="Phase 0 shared route placeholder. Club creation, role appointments, handovers, and application review will be implemented on the feature/faculty-management branch."
        />
        <PrimaryButton title="Back to Home" variant="secondary" onPress={goBackToHome} />
      </Card>
    </Screen>
  );
}
