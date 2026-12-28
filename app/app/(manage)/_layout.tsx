import React, { useEffect } from 'react';
import { Stack, router } from 'expo-router';
import { isCollegeVerified, nextAuthenticatedRoute, useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

/**
 * Workstream B (`feature/faculty-management`) route group.
 * Strictly restricted to active `faculty` and `college_admin` accounts.
 * Server-side `club_authz.py` checks remain authoritative on every API request.
 */
export default function ManageLayout() {
  const { user, loading } = useAuth();
  const { palette } = useTheme();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
    } else if (!isCollegeVerified(user)) {
      router.replace('/college-pending');
    } else if (user.status !== 'active') {
      router.replace(nextAuthenticatedRoute(user));
    } else if (user.role !== 'faculty' && user.role !== 'college_admin') {
      router.replace('/home');
    }
  }, [loading, user]);

  if (
    loading ||
    !user ||
    (user.role !== 'faculty' && user.role !== 'college_admin') ||
    !isCollegeVerified(user) ||
    user.status !== 'active'
  ) {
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
      <Stack.Screen name="manage-events" options={{ title: 'Events' }} />
      <Stack.Screen name="event-detail/[eventId]" options={{ title: 'Event Details' }} />
      <Stack.Screen name="event-sheet/[eventId]" options={{ title: 'Registration Sheet' }} />
      <Stack.Screen name="event-attendance/[eventId]" options={{ title: 'Event Attendance' }} />
      <Stack.Screen name="fest-detail/[festId]" options={{ title: 'Fest Details' }} />
      <Stack.Screen name="activity-overview" options={{ title: 'Club Activity Overview' }} />
    </Stack>
  );
}
