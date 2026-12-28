import React, { useEffect } from 'react';
import { Stack, router } from 'expo-router';
import { isCollegeVerified, nextAuthenticatedRoute, useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

/**
 * Workstream A (`feature/student-work`) route group.
 * Allows active college members (students and faculty browsing public clubs).
 * Founders are redirected back to `/home`. Server-side RBAC remains authoritative.
 */
export default function StudentLayout() {
  const { user, loading } = useAuth();
  const { palette } = useTheme();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
    } else if (user.role === 'founder') {
      router.replace('/home');
    } else if (!isCollegeVerified(user)) {
      router.replace('/college-pending');
    } else if (user.status !== 'active') {
      router.replace(nextAuthenticatedRoute(user));
    }
  }, [loading, user]);

  if (loading || !user || user.role === 'founder' || !isCollegeVerified(user) || user.status !== 'active') {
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
      <Stack.Screen name="clubs" options={{ title: 'Clubs Counter' }} />
      <Stack.Screen name="club/[clubId]" options={{ title: 'Club Details' }} />
      <Stack.Screen name="my-memberships" options={{ title: 'My Memberships' }} />
      <Stack.Screen name="my-applications" options={{ title: 'My Applications' }} />
      <Stack.Screen name="coordinator/[clubId]" options={{ title: 'Coordinator Desk' }} />
      <Stack.Screen name="events" options={{ title: 'Events Wheel' }} />
      <Stack.Screen name="event/[eventId]" options={{ title: 'Event Details' }} />
      <Stack.Screen name="wallet" options={{ title: 'Ticket Wallet' }} />
      <Stack.Screen name="club-platform/[clubId]" options={{ title: 'Club Station' }} />
      <Stack.Screen name="forums/[clubId]" options={{ title: 'Forums Board' }} />
      <Stack.Screen name="chat/[forumId]" options={{ title: 'Forum Chat' }} />
      <Stack.Screen name="messages" options={{ title: 'Post Office' }} />
      <Stack.Screen name="calendar" options={{ title: 'Event Calendar' }} />
      <Stack.Screen name="profile" options={{ title: 'Student Profile' }} />
      <Stack.Screen name="teammates" options={{ title: 'Teammate Finder' }} />
      <Stack.Screen name="fests" options={{ title: 'College Fests' }} />
      <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
      <Stack.Screen name="scanner" options={{ title: 'Event Check-In (QR)' }} />
      <Stack.Screen name="club-events/[clubId]" options={{ title: 'Club Events' }} />
    </Stack>
  );
}
