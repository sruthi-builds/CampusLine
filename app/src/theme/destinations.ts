import { Platform, type ImageSourcePropType } from 'react-native';

export type DestinationId =
  | 'campus'
  | 'clubs'
  | 'events'
  | 'forums'
  | 'messages'
  | 'wallet'
  | 'profile'
  | 'calendar'
  | 'teammates'
  | 'notifications'
  | 'fests'
  | 'observatory';

export interface DestinationTheme {
  id: DestinationId;
  landmark: string;
  tagline: string;
  wallpaper: ImageSourcePropType;
  /** True when the destination surface palette is primarily light/editorial (Forums, Messages, Wallet, Profile, Teammates, Admin). */
  isLightSurface: boolean;
  /** Full-screen wallpaper readability veil (lets illustration stay visible while scrolling). */
  scrim: string;
  /** Primary content card surface (translucent so wallpaper subtly breathes through). */
  surface: string;
  /** Subtle secondary surface (inputs, inner rows, chips). */
  surfaceAlt: string;
  /** Card & divider border accent. */
  border: string;
  /** Primary decorative & active accent color. */
  accent: string;
  /** Secondary complementary accent color. */
  accentSecondary: string;
  /** Primary body/title ink color. */
  text: string;
  /** Muted secondary metadata ink color. */
  textMuted: string;
  /** Foreground text color on primary accent buttons. */
  onAccent: string;
  /** Semantic danger color harmonious with the palette. */
  danger: string;
  /** Semantic success color harmonious with the palette. */
  success: string;
  /** Subtle decorative border treatment characterizing the destination. */
  motif: 'classic' | 'ticket' | 'editorial' | 'postcard' | 'passport' | 'brass' | 'botanical' | 'glow';
  /** Use editorial serif headings for vintage/print/civic destinations. */
  serifHeading?: boolean;
}

export const SERIF_FONT = Platform.select({
  ios: 'Georgia',
  android: 'serif',
  default: 'Georgia, Cambria, "Times New Roman", serif',
});

export const DESTINATION_THEMES: Record<DestinationId, DestinationTheme> = {
  // Main Campus World (Welcome, Auth, Verification, Status)
  campus: {
    id: 'campus',
    landmark: 'CampusLine Town Square',
    tagline: 'One connected world for your college',
    wallpaper: require('../../assets/home/campus_town_map.jpg'),
    isLightSurface: false,
    scrim: 'rgba(11, 13, 32, 0.62)',
    surface: 'rgba(18, 22, 48, 0.84)',
    surfaceAlt: 'rgba(30, 36, 72, 0.78)',
    border: 'rgba(216, 180, 254, 0.34)',
    accent: '#F5B942',
    accentSecondary: '#C4B5FD',
    text: '#FAF6EE',
    textMuted: '#D6D2E8',
    onAccent: '#1A1329',
    danger: '#F27474',
    success: '#5FD19B',
    motif: 'classic',
    serifHeading: true,
  },

  // A. Clubs — Vintage Railway Station (Deep plum, lavender, warm cream, antique brass, muted gold)
  clubs: {
    id: 'clubs',
    landmark: 'Railway Station',
    tagline: 'Clubs, societies & platform governance',
    wallpaper: require('../../assets/destinations/clubs_railway.jpg'),
    isLightSurface: false,
    scrim: 'rgba(34, 15, 42, 0.62)',
    surface: 'rgba(45, 22, 51, 0.86)',
    surfaceAlt: 'rgba(66, 36, 74, 0.78)',
    border: 'rgba(212, 175, 55, 0.48)',
    accent: '#D4AF37',
    accentSecondary: '#C8B6E2',
    text: '#FBF5EB',
    textMuted: '#DDD0EB',
    onAccent: '#26112C',
    danger: '#EE7B7B',
    success: '#7AD1A5',
    motif: 'brass',
    serifHeading: true,
  },

  // B. Events — London Eye / Riverside (Deep navy, twilight purple, champagne gold)
  events: {
    id: 'events',
    landmark: 'Riverside Amusement Park',
    tagline: 'Experiences illuminated over the river',
    wallpaper: require('../../assets/events/london_eye_bg.jpg'),
    isLightSurface: false,
    scrim: 'rgba(8, 13, 34, 0.62)',
    surface: 'rgba(13, 20, 48, 0.86)',
    surfaceAlt: 'rgba(31, 29, 72, 0.78)',
    border: 'rgba(245, 207, 126, 0.46)',
    accent: '#F5CF7E',
    accentSecondary: '#B388EB',
    text: '#F9F6EE',
    textMuted: '#CBD5E1',
    onAccent: '#0B122C',
    danger: '#F87171',
    success: '#34D399',
    motif: 'glow',
  },

  // C. Forums — Editorial Newspaper (Paper cream, ink black, burgundy, muted olive)
  forums: {
    id: 'forums',
    landmark: 'Editorial Newspaper Office',
    tagline: 'Campus press, discussions & dispatches',
    wallpaper: require('../../assets/destinations/forums_newspaper.jpg'),
    isLightSurface: true,
    scrim: 'rgba(247, 241, 227, 0.74)',
    surface: 'rgba(252, 248, 238, 0.92)',
    surfaceAlt: 'rgba(239, 230, 210, 0.9)',
    border: 'rgba(122, 32, 52, 0.3)',
    accent: '#7A2034',
    accentSecondary: '#55624B',
    text: '#1E1A16',
    textMuted: '#575046',
    onAccent: '#FAF5EA',
    danger: '#9E2A2B',
    success: '#3E5F3D',
    motif: 'editorial',
    serifHeading: true,
  },

  // D. Messages — Postcards / Post Office (Powder blue, coral, ivory, ink navy)
  messages: {
    id: 'messages',
    landmark: 'Campus Post Office',
    tagline: 'Postcards, notes & direct correspondence',
    wallpaper: require('../../assets/destinations/messages_postoffice.jpg'),
    isLightSurface: true,
    scrim: 'rgba(216, 232, 244, 0.68)',
    surface: 'rgba(255, 253, 247, 0.92)',
    surfaceAlt: 'rgba(230, 240, 248, 0.92)',
    border: 'rgba(31, 47, 70, 0.22)',
    accent: '#E06B5D',
    accentSecondary: '#2C517A',
    text: '#1F2F46',
    textMuted: '#52657F',
    onAccent: '#FFFFFF',
    danger: '#C8433E',
    success: '#2A7A59',
    motif: 'postcard',
  },

  // E. Wallet — Ticket Collection Arcade (Ticket beige, antique gold, forest green)
  wallet: {
    id: 'wallet',
    landmark: 'Ticket Collection Arcade',
    tagline: 'Entry passes, memories & verified stubs',
    wallpaper: require('../../assets/destinations/wallet_arcade.jpg'),
    isLightSurface: true,
    scrim: 'rgba(239, 226, 198, 0.66)',
    surface: 'rgba(251, 244, 226, 0.93)',
    surfaceAlt: 'rgba(234, 220, 189, 0.9)',
    border: 'rgba(30, 77, 59, 0.34)',
    accent: '#1E4D3B',
    accentSecondary: '#C29132',
    text: '#1E2D24',
    textMuted: '#55604F',
    onAccent: '#FAF3E1',
    danger: '#A63A3A',
    success: '#1E6B47',
    motif: 'ticket',
    serifHeading: true,
  },

  // F. Profile — Student Passport / Library (Passport blue, cream, terracotta, gold)
  profile: {
    id: 'profile',
    landmark: 'Student Library & Passport Office',
    tagline: 'Identity, stamps & campus journey',
    wallpaper: require('../../assets/destinations/profile_library.jpg'),
    isLightSurface: false,
    scrim: 'rgba(20, 34, 58, 0.62)',
    surface: 'rgba(29, 53, 87, 0.88)',
    surfaceAlt: 'rgba(250, 245, 234, 0.14)',
    border: 'rgba(212, 167, 69, 0.5)',
    accent: '#D4A745',
    accentSecondary: '#C46346',
    text: '#FAF5EA',
    textMuted: '#D6DFEA',
    onAccent: '#1D3557',
    danger: '#EB7866',
    success: '#6CD4A0',
    motif: 'passport',
    serifHeading: true,
  },

  // G. Calendar — Clock Tower (Lavender, soft lilac, midnight blue)
  calendar: {
    id: 'calendar',
    landmark: 'Clock Tower',
    tagline: 'Schedules, bells & timelines',
    wallpaper: require('../../assets/destinations/calendar_clocktower.jpg'),
    isLightSurface: false,
    scrim: 'rgba(25, 29, 61, 0.58)',
    surface: 'rgba(32, 37, 78, 0.86)',
    surfaceAlt: 'rgba(184, 164, 217, 0.16)',
    border: 'rgba(221, 211, 238, 0.42)',
    accent: '#DDD3EE',
    accentSecondary: '#B8A4D9',
    text: '#F7F4FC',
    textMuted: '#C9C2DC',
    onAccent: '#191D3D',
    danger: '#F27D87',
    success: '#6EDBB0',
    motif: 'classic',
    serifHeading: true,
  },

  // H. Teammates — Campus Garden (Sage green, terracotta, warm white)
  teammates: {
    id: 'teammates',
    landmark: 'Campus Garden',
    tagline: 'Collaboration, growth & team calls',
    wallpaper: require('../../assets/destinations/teammates_garden.jpg'),
    isLightSurface: true,
    scrim: 'rgba(201, 220, 200, 0.68)',
    surface: 'rgba(252, 251, 247, 0.92)',
    surfaceAlt: 'rgba(226, 236, 223, 0.92)',
    border: 'rgba(65, 96, 67, 0.28)',
    accent: '#C66A4A',
    accentSecondary: '#3E6342',
    text: '#233125',
    textMuted: '#536455',
    onAccent: '#FFFFFF',
    danger: '#B83F3F',
    success: '#2E6E46',
    motif: 'botanical',
  },

  // I. Notifications — Administration Building (Cream, muted red, navy)
  notifications: {
    id: 'notifications',
    landmark: 'Administration Building',
    tagline: 'Official notices & campus bulletins',
    wallpaper: require('../../assets/home/campus_town_map.jpg'),
    isLightSurface: true,
    scrim: 'rgba(246, 240, 228, 0.76)',
    surface: 'rgba(252, 248, 240, 0.93)',
    surfaceAlt: 'rgba(232, 225, 212, 0.9)',
    border: 'rgba(29, 42, 68, 0.24)',
    accent: '#9B3A3A',
    accentSecondary: '#1D2A44',
    text: '#1D2A44',
    textMuted: '#546179',
    onAccent: '#FFFBF5',
    danger: '#9B3A3A',
    success: '#2B684B',
    motif: 'editorial',
    serifHeading: true,
  },

  // J. Fests — Festival Pavilion (Warm gold, deep purple, festive coral, cream)
  fests: {
    id: 'fests',
    landmark: 'Festival Pavilion',
    tagline: 'Marquee celebrations, stages & passes',
    wallpaper: require('../../assets/destinations/fests_pavilion.jpg'),
    isLightSurface: false,
    scrim: 'rgba(38, 18, 58, 0.58)',
    surface: 'rgba(51, 26, 77, 0.86)',
    surfaceAlt: 'rgba(255, 247, 232, 0.12)',
    border: 'rgba(246, 196, 83, 0.52)',
    accent: '#F6C453',
    accentSecondary: '#EB6B56',
    text: '#FFF7E8',
    textMuted: '#E7D4F5',
    onAccent: '#2B1442',
    danger: '#FF7D7D',
    success: '#6FE3A8',
    motif: 'glow',
  },

  // Founder — Campus Observatory / Command Centre
  observatory: {
    id: 'observatory',
    landmark: 'Campus Observatory',
    tagline: 'Platform oversight & command desk',
    wallpaper: require('../../assets/destinations/founder_observatory.jpg'),
    isLightSurface: false,
    scrim: 'rgba(12, 16, 30, 0.68)',
    surface: 'rgba(18, 24, 43, 0.88)',
    surfaceAlt: 'rgba(33, 42, 68, 0.82)',
    border: 'rgba(217, 178, 95, 0.44)',
    accent: '#D9B25F',
    accentSecondary: '#B87333',
    text: '#F5EFE2',
    textMuted: '#C4CAD8',
    onAccent: '#12182B',
    danger: '#EB6B6B',
    success: '#63D2A0',
    motif: 'brass',
    serifHeading: true,
  },
};
