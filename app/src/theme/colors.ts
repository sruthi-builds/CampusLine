export type ThemeMode = 'system' | 'light' | 'dark';

export interface Palette {
  background: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  primary: string;
  primaryText: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
}

export const lightPalette: Palette = {
  background: '#F4F7FA',
  surface: '#FFFFFF',
  surfaceAlt: '#E8EFF6',
  border: '#D4DFEA',
  text: '#0F2233',
  textMuted: '#53687E',
  primary: '#0F5C75', // harbour teal
  primaryText: '#FFFFFF',
  accent: '#D9772B', // warm sunset brass
  success: '#1D7A4E',
  warning: '#B86E00',
  danger: '#B42318',
};

export const darkPalette: Palette = {
  background: '#091522', // night river sky
  surface: '#112233',
  surfaceAlt: '#172E44',
  border: '#24415C',
  text: '#EDF4FA',
  textMuted: '#96ACC2',
  primary: '#35A7C9', // glowing ferris cyan
  primaryText: '#051520',
  accent: '#F59E42', // warm station lantern
  success: '#34C781',
  warning: '#F5B041',
  danger: '#F06A5B',
};
