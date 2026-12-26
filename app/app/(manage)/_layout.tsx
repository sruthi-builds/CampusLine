import React, { useEffect } from 'react';
import { Stack, router } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

/**
 * Workstream B (`feature/faculty-management`) route group.
 * Strictly restricted to active `faculty_mgmt` accounts in Phase 0 so students (including
 * future student coordinators) never receive faculty-only governance navigation here.
 * Server-side `club_authz.py` checks remain authoritative on every API request.
 */
export default function ManageLayout() {
  const { user, loading } = useAuth();
  const { palette } = useTheme();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
    } else if (user.status === 'pending_id' || user.status === 'retake') {
      router.replace('/id-check');
    } else if (user.status !== 'active') {
      router.replace('/status');
    } else if (user.role !== 'faculty_mgmt') {
      router.replace('/home');
    }
  }, [loading, user]);

  if (loading || !user || user.role !== 'faculty_mgmt' || user.status !== 'active') {
    return null;
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: palette.surface },
        headerTintColor: palette.text,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: palette.background },
      }}
    >
      <Stack.Screen name="manage-clubs" options={{ title: 'Manage Clubs' }} />
      <Stack.Screen name="manage-club/[clubId]" options={{ title: 'Club Governance' }} />
      <Stack.Screen name="manage-events" options={{ title: 'Events & Check-In' }} />
    </Stack>
  );
}
