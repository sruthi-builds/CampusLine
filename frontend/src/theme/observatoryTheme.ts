import { Platform, type ImageSourcePropType } from 'react-native';

export const SERIF_FONT = Platform.select({
  ios: 'Georgia',
  android: 'serif',
  default: 'Georgia, Cambria, "Times New Roman", serif',
});

export const OBSERVATORY_WALLPAPER: ImageSourcePropType = require('../../assets/founder_observatory.jpg');

/**
 * Campus Observatory visual identity tokens (preserved from app/src/theme/destinations.ts).
 * Always uses a deep navy nocturnal palette over the Observatory illustration for crisp legibility
 * regardless of global light/dark mode preference.
 */
export const OBSERVATORY = {
  id: 'observatory' as const,
  landmark: 'Campus Observatory',
  tagline: 'Platform oversight & command desk',
  scrim: 'rgba(12, 16, 30, 0.68)',
  surface: 'rgba(18, 24, 43, 0.88)',
  surfaceAlt: 'rgba(33, 42, 68, 0.84)',
  border: 'rgba(217, 178, 95, 0.44)',
  borderSoft: 'rgba(217, 178, 95, 0.24)',
  accent: '#D9B25F',
  accentSecondary: '#B87333',
  text: '#F5EFE2',
  textMuted: '#C4CAD8',
  onAccent: '#12182B',
  danger: '#EB6B6B',
  dangerBg: 'rgba(235, 107, 107, 0.16)',
  success: '#63D2A0',
  successBg: 'rgba(99, 210, 160, 0.16)',
  copperBg: 'rgba(184, 115, 51, 0.18)',
} as const;
