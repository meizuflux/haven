// Family account session: restores a saved token, signs in or registers, and signs out.
// Only explicit web demo builds (EXPO_PUBLIC_DEMO_MODE=1) enter as the anonymous demo household.
import React, { createContext, useContext, useEffect, useState } from 'react';
import { z } from 'zod';
import { DEMO_RESIDENT_ID, isDemoMode } from '../demo/mode';
import { listenForDemoReset, resetDemoSession } from '../demo/session';
import { http } from '../services/api/client';
import { session } from '../services/api/session';

const userSchema = z.object({ id: z.string(), role: z.enum(['family', 'operator']), family_id: z.string().nullable() });
const loginSchema = z.object({ access_token: z.string(), expires_at: z.string(), user: userSchema });
type User = z.infer<typeof userSchema>;

interface Auth {
  user: User | null;
  ready: boolean;
  error: string;
  isDemo: boolean;
  authenticate: (email: string, password: string, register: boolean) => Promise<void>;
  signOut: () => Promise<void>;
  resetDemo: () => Promise<void>;
}

const DEMO_RESIDENT: User = { id: 'demo-resident', role: 'family', family_id: DEMO_RESIDENT_ID };
const AuthContext = createContext<Auth>({
  user: null, ready: false, error: '', isDemo: false,
  authenticate: async () => {}, signOut: async () => {}, resetDemo: async () => {},
});

function LiveAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        if (await session.getToken()) {
          const me = await http('/api/me', userSchema);
          if (me.role !== 'family') throw new Error('Use a family account in this app.');
          if (live) setUser(me);
        }
      } catch (e) {
        await session.setToken(null);
        if (live) setError(e instanceof Error ? e.message : 'Please sign in again.');
      } finally {
        if (live) setReady(true);
      }
    })();
    return () => { live = false; };
  }, []);

  async function authenticate(email: string, password: string, register: boolean) {
    setError('');
    const body = { email: email.trim(), password };
    if (register) await http('/api/auth/register', z.object({ user_id: z.string(), role: z.literal('family') }), { method: 'POST', body });
    const login = await http('/api/auth/login', loginSchema, { method: 'POST', body });
    if (login.user.role !== 'family') throw new Error('Use a family account in this app.');
    await session.setToken(login.access_token);
    setUser(login.user);
  }

  async function signOut() {
    try { await http('/api/auth/logout', z.null(), { method: 'POST' }); }
    finally { await session.setToken(null); setUser(null); }
  }

  return (
    <AuthContext.Provider value={{ user, ready, error, isDemo: false, authenticate, signOut, resetDemo: async () => {} }}>
      {children}
    </AuthContext.Provider>
  );
}

function DemoAuthProvider({ children }: { children: React.ReactNode }) {
  // Public demo reads need no bearer token; drop any token left by an earlier live-API build.
  useEffect(() => { void session.setToken(null); }, []);
  // The shared demo shell resets the server session and reloads both frames; drop device state first.
  useEffect(() => listenForDemoReset(), []);

  async function reset() {
    try {
      await resetDemoSession();
      if (typeof window !== 'undefined') window.location.reload();
    } catch (error) {
      console.error('Could not reset the demo session', error);
    }
  }

  return (
    <AuthContext.Provider
      value={{ user: DEMO_RESIDENT, ready: true, error: '', isDemo: true, authenticate: reset, signOut: reset, resetDemo: reset }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return isDemoMode ? <DemoAuthProvider>{children}</DemoAuthProvider> : <LiveAuthProvider>{children}</LiveAuthProvider>;
}

export const useAuth = () => useContext(AuthContext);
