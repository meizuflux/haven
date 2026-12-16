// Session restore and sign-out decisions kept pure so they can be tested without React Native.
import { ApiError } from './http';

/** Only an explicit authentication rejection invalidates a saved token. */
export function isAuthRejection(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

/** Clear the saved token without letting storage failures keep the app signed in. */
export async function clearTokenSafely(clear: () => Promise<unknown>): Promise<void> {
  try {
    await clear();
  } catch {
    /* The in-memory user is cleared even if storage is unavailable. */
  }
}

/** Sign out locally even when the logout request or token storage fails. */
export async function endSession(logout: () => Promise<unknown>, clear: () => Promise<unknown>): Promise<void> {
  try {
    await logout();
  } catch {
    /* Offline or expired sessions must still sign out locally. */
  }
  await clearTokenSafely(clear);
}

export function registrationRetryMessage(error: unknown): string {
  const detail = error instanceof Error && error.message ? ` ${error.message}` : '';
  return `Your account was created, but signing in failed.${detail} Switch to “Sign in” and try again.`;
}

/** Map a failed registration after account creation into a useful retry path. */
export function isAlreadyRegistered(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}
