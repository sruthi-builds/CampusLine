import React from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from '@/context/AuthContext';
import { SyncProvider } from '@/context/SyncContext';
import { ThemeProvider, useTheme } from '@/context/ThemeContext';

function RootNavigator() {
  const { resolved, palette } = useTheme();
  return (
    <>
      <StatusBar style={resolved === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.surface },
          headerTintColor: palette.text,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: palette.background },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="login" options={{ title: 'Log In' }} />
        <Stack.Screen name="register" options={{ title: 'Create Account' }} />
        <Stack.Screen name="institution-apply" options={{ title: 'Register Institution' }} />
        <Stack.Screen name="verify-email" options={{ title: 'Verify College Email' }} />
        <Stack.Screen name="activate-account" options={{ title: 'Activate Account' }} />
        <Stack.Screen name="forgot-password" options={{ title: 'Forgot Password' }} />
        <Stack.Screen name="reset-password" options={{ title: 'Reset Password' }} />
        <Stack.Screen name="id-check" options={{ title: 'Live ID Verification' }} />
        <Stack.Screen name="college-pending" options={{ title: 'College Verification Pending' }} />
        <Stack.Screen name="status" options={{ title: 'Verification Status' }} />
        <Stack.Screen name="home" options={{ title: 'CampusLine', headerShown: false, headerBackVisible: false }} />
        <Stack.Screen name="founder" options={{ title: 'Founder Dashboard' }} />
        <Stack.Screen name="college-admin" options={{ title: 'College Verification Admin' }} />
        <Stack.Screen name="payment-return" options={{ title: 'Payment Status' }} />
        <Stack.Screen name="(student)" options={{ headerShown: false }} />
        <Stack.Screen name="(manage)" options={{ headerShown: false }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <SyncProvider>
            <RootNavigator />
          </SyncProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
