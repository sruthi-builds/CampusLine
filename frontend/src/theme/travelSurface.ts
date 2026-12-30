import type { ViewStyle } from 'react-native';

/**
 * Shared architectural elevation & tactile material tokens for CampusLine's
 * cohesive travel-lounge visual system across all non-3D utility screens.
 */
export const TRAVEL_SHADOW_SM: ViewStyle = {
  shadowColor: '#020617',
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.12,
  shadowRadius: 10,
  elevation: 4,
};

export const TRAVEL_SHADOW_MD: ViewStyle = {
  shadowColor: '#020617',
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.18,
  shadowRadius: 18,
  elevation: 8,
};

export const TRAVEL_SHADOW_LG: ViewStyle = {
  shadowColor: '#020617',
  shadowOffset: { width: 0, height: 14 },
  shadowOpacity: 0.28,
  shadowRadius: 26,
  elevation: 14,
};
