// Anonymous demo session: the resident app enters as the predefined household in the seeded demo
// API. Reads use the public read-only demo routes; all visitor edits stay in the browser overlay.
import React, { createContext, useContext, useEffect } from 'react';
import { resetDemo } from '../demo/store';
import { session } from '../services/api/session';

type User = { id: string; role: 'family' | 'operator'; family_id: string | null };

interface Auth {
  user: User | null;
  ready: boolean;
  error: string;
  authenticate: (email: string, password: string, register: boolean) => Promise<void>;
  signOut: () => Promise<void>;
  resetDemo: () => Promise<void>;
}

const DEMO_RESIDENT: User = { id: 'demo-resident', role: 'family', family_id: 'family_0062' };
const AuthContext = createContext<Auth>({
  user: DEMO_RESIDENT, ready: true, error: '',
  authenticate: async () => {}, signOut: async () => {}, resetDemo: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Public demo reads need no bearer token; drop any token left by an earlier live-API build.
  useEffect(() => { void session.setToken(null); }, []);

  async function reset() {
    resetDemo();
  }

  return <AuthContext.Provider value={{ user: DEMO_RESIDENT, ready: true, error: '', authenticate: reset, signOut: reset, resetDemo: reset }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
