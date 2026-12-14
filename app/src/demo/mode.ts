import { Platform } from 'react-native';
import { config } from '../constants/config';

/**
 * Live authenticated flows and native offline persistence are the default.
 * Only web builds explicitly compiled with EXPO_PUBLIC_DEMO_MODE=1 enter the anonymous public demo.
 */
export const isDemoMode = Platform.OS === 'web' && config.demoMode;

/** The household the server-side demo session is scoped to. */
export { DEMO_RESIDENT_ID } from './ids';
