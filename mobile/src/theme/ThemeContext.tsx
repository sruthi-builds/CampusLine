import React, { createContext, useContext, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface AppTheme {
  mode: 'light' | 'dark';
  isDark: boolean;
  bg: string;
  bgElevated: string;
  card: string;
  cardGlass: string;
  border: string;
  text: string;
  textMuted: string;
  primary: string;
  primarySoft: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  riverTop: string;
  riverBottom: string;
  tabBar: string;
}

const LIGHT_THEME: AppTheme = {
  mode: 'light',
  isDark: false,
  bg: '#F6F1E7',
  bgElevated: '#FFFDF8',
  card: '#FFFFFF',
  cardGlass: 'rgba(255, 253, 248, 0.84)',
  border: 'rgba(15, 23, 42, 0.10)',
  text: '#0F172A',
  textMuted: '#475569',
  primary: '#0284C7',
  primarySoft: 'rgba(2, 132, 199, 0.12)',
  accent: '#D97706',
  success: '#059669',
  warning: '#D97706',
  danger: '#DC2626',
  skyTop: '#38BDF8',
  skyMid: '#BAE6FD',
  skyBottom: '#FDE68A',
  riverTop: '#0EA5E9',
  riverBottom: '#0369A1',
  tabBar: 'rgba(255, 252, 245, 0.94)',
};

const DARK_THEME: AppTheme = {
  mode: 'dark',
  isDark: true,
  bg: '#070B1A',
  bgElevated: '#101830',
  card: '#131E3A',
  cardGlass: 'rgba(15, 23, 48, 0.82)',
  border: 'rgba(148, 163, 184, 0.18)',
  text: '#F8FAFC',
  textMuted: '#94A3B8',
  primary: '#38BDF8',
  primarySoft: 'rgba(56, 189, 248, 0.15)',
  accent: '#FBBF24',
  success: '#34D399',
  warning: '#FBBF24',
  danger: '#F87171',
  skyTop: '#050816',
  skyMid: '#0F172A',
  skyBottom: '#1E293B',
  riverTop: '#0B132B',
  riverBottom: '#040918',
  tabBar: 'rgba(11, 18, 38, 0.94)',
};

type ThemePreference = 'system' | 'light' | 'dark';

interface ThemeContextValue {
  theme: AppTheme;
  preference: ThemePreference;
  toggleTheme: () => void;
  setPreference: (pref: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: DARK_THEME,
  preference: 'system',
  toggleTheme: () => {},
  setPreference: () => {},
});

const STORAGE_KEY = 'campusline_theme_pref';

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const systemScheme = useColorScheme();
  const [preference, setPrefState] = useState<ThemePreference>('system');

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((val) => {
        if (val === 'light' || val === 'dark' || val === 'system') {
          setPrefState(val);
        }
      })
      .catch(() => {});
  }, []);

  const setPreference = (pref: ThemePreference) => {
    setPrefState(pref);
    AsyncStorage.setItem(STORAGE_KEY, pref).catch(() => {});
  };

  const resolvedMode: 'light' | 'dark' =
    preference === 'system' ? (systemScheme === 'light' ? 'light' : 'dark') : preference;

  const toggleTheme = () => {
    setPreference(resolvedMode === 'dark' ? 'light' : 'dark');
  };

  const theme = resolvedMode === 'dark' ? DARK_THEME : LIGHT_THEME;

  return (
    <ThemeContext.Provider value={{ theme, preference, toggleTheme, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);
