import React from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { Banner, Card, PrimaryButton, Screen } from '@/components/UI';
import { useTheme } from '@/context/ThemeContext';

/** Phase 0 placeholder — Workstream A implements the Clubs Ticket Counter on `feature/student-work`. */
export default function StudentClubsPlaceholder() {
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
          Student Clubs Workspace
        </Text>
        <Banner
          tone="info"
          text="Phase 0 shared route placeholder. Club discovery, following, and membership applications will be implemented on the feature/student-work branch."
        />
        <PrimaryButton title="Back to Home" variant="secondary" onPress={goBackToHome} />
      </Card>
    </Screen>
  );
}
