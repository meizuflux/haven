// Loads the predefined demo household from the seeded demo API and layers this browser's edits on
// top. The scenario's allocation plan decides the destination. Checklist ticks and the local copy of
// sent messages are stored on this device.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { isDemoMode } from '../demo/mode';
import {
  addReport, DEMO_RESIDENT_ID, getOverlay, getResetAt, mergeFamilies, mergeHurricane, mergePlans,
  mergeShelters, mergeUpdates, subscribeDemo, updateFamily,
} from '../demo/store';
import { useAuth } from '../hooks/useAuth';
import { http } from '../services/api/client';
import { ApiError } from '../services/api/http';
import { cache } from '../storage/cache';
import {
  broadcastsFromUpdates, disasterSchema, familyPatch, familySchema, householdFromFamily, hurricaneSchema, instructionFromUpdates,
  planSchema, recommendationFromPlan, shelterFromApi, shelterSchema, updateSchema,
  type ApiDisaster, type ApiFamily, type ApiHurricane, type ApiPlan, type ApiShelter, type ApiUpdate,
} from './api';
import { checklistAfterSync, preparationSteps, type Step } from './checklist';
import { describeChange } from './rules';
import { localMinute } from './time';
import type { Broadcast, Household, Message, OfficialInstruction, Recommendation, Shelter, SystemNotice } from './types';

const REFRESH_MS = 30000;
const enc = encodeURIComponent;
const meSchema = z.object({ id: z.string(), role: z.string(), family_id: z.string().nullable() });

/** What the resident sees. While offline, the last good snapshot is shown instead of live data. */
export interface View {
  now: number;
  household: Household;
  shelters: Shelter[];
  instruction: OfficialInstruction | null;
  broadcasts: Broadcast[];
  recommendation: Recommendation;
  lastChange: string[];
}

export interface ResidentState extends View {
  messages: Message[];
  notices: SystemNotice[];
  checked: string[];
  online: boolean;
  saved: View | null;
}

interface Ready {
  phase: 'ready';
  state: ResidentState;
  view: View;
  steps: Step[];
  /** True while household changes are being saved. */
  updating: boolean;
  disasterName: string;
  lastSync: number | null;
  toggleStep: (id: string) => void;
  sendMessage: (body: string, retryId?: string) => void;
  /** Resolves once the household edit is saved; rejects otherwise. */
  saveHousehold: (h: Household) => Promise<void>;
  canEditHousehold: boolean;
  isDemo: boolean;
  signOut: () => void;
}
interface Setup { phase: 'setup'; createHousehold: (h: Household) => Promise<void>; signOut: () => void }
interface Pending { phase: 'loading' | 'error'; error: string | null; retry: () => void; signOut: () => void }
export type ResidentContext = Ready | Setup | Pending;

interface Data { family: ApiFamily; disaster: ApiDisaster; hurricane: ApiHurricane; shelters: ApiShelter[]; plan: ApiPlan; updates: ApiUpdate[] }
interface Local { checked: string[]; hurricane?: ApiHurricane; messages: Message[] }

const Context = createContext<ResidentContext | null>(null);

const zDisasters = z.object({ disasters: z.array(disasterSchema) });
const zShelters = z.object({ shelters: z.array(shelterSchema) });
const zUpdates = z.object({ updates: z.array(updateSchema) });

async function listDisasters(demo: boolean) {
  const path = demo ? '/api/demo/disasters' : '/api/disasters';
  return (await http(path, zDisasters)).disasters;
}

async function listLiveShelters(disasterId: string) {
  return (await http('/api/shelters?disaster_id=' + enc(disasterId), zShelters)).shelters;
}

async function fetchLive(): Promise<Data | null> {
  const me = await http('/api/me', meSchema);
  if (!me.family_id) return null;
  const family = await http('/api/families/' + enc(me.family_id), familySchema);
  const [disasters, shelters, plan, updates, hurricane] = await Promise.all([
    listDisasters(false),
    listLiveShelters(family.disaster_id),
    http('/api/families/' + enc(family.id) + '/plan', planSchema),
    http('/api/disasters/' + enc(family.disaster_id) + '/updates', zUpdates).then((r) => r.updates),
    http('/api/disasters/' + enc(family.disaster_id) + '/hurricane', hurricaneSchema),
  ]);
  const disaster = disasters.find((item) => item.id === family.disaster_id)
    ?? { id: family.disaster_id, type: 'Disaster', name: 'Active emergency', status: 'active', affected_area: 'your area', updated_at: family.updated_at };
  return { family, disaster, hurricane, shelters, plan, updates };
}

async function fetchDemo(): Promise<Data | null> {
  const family = await http('/api/demo/families/' + enc(DEMO_RESIDENT_ID), familySchema);
  const [disasters, shelters, plan, updates, hurricane] = await Promise.all([
    listDisasters(true),
    http('/api/demo/disasters/' + enc(family.disaster_id) + '/shelters', zShelters).then((r) => r.shelters),
    http('/api/demo/families/' + enc(family.id) + '/plan', planSchema),
    http('/api/demo/disasters/' + enc(family.disaster_id) + '/updates', zUpdates).then((r) => r.updates),
    http('/api/demo/disasters/' + enc(family.disaster_id) + '/hurricane', hurricaneSchema),
  ]);
  const overlay = getOverlay();
  const disaster = disasters.find((item) => item.id === family.disaster_id)
    ?? { id: family.disaster_id, type: 'Disaster', name: 'Active emergency', status: 'active', affected_area: 'your area', updated_at: family.updated_at };
  const mergedPlan = mergePlans([plan], overlay, family.disaster_id)[0] ?? plan;
  return {
    family: mergeFamilies([family], overlay, family.disaster_id)[0] ?? family,
    disaster,
    hurricane: mergeHurricane(hurricane, overlay, family.disaster_id),
    shelters: mergeShelters(shelters, overlay, family.disaster_id),
    plan: mergedPlan,
    updates: mergeUpdates(updates, overlay, {
      disasterId: family.disaster_id,
      assignedShelterId: mergedPlan.shelter?.id ?? null,
    }),
  };
}

function fetchAll(): Promise<Data | null> {
  return isDemoMode ? fetchDemo() : fetchLive();
}

function snapshot(s: ResidentState): View {
  const { now, household, shelters, instruction, broadcasts, recommendation, lastChange } = s;
  return { now, household, shelters, instruction, broadcasts, recommendation, lastChange };
}

function build(data: Data, local: Local, prev: ResidentState | null, title: string): ResidentState {
  const household = householdFromFamily(data.family, `Home in ${data.disaster.affected_area}`);
  const shelters = data.shelters.map(shelterFromApi);
  const recommendation = recommendationFromPlan(data.plan, household, shelters);
  const lines = prev ? describeChange(prev.recommendation, recommendation) : [];
  const now = localMinute(Date.now());
  const notices: SystemNotice[] = lines.length ? [{ id: `NT-${Date.now()}`, at: now, title, lines }, ...(prev?.notices ?? [])] : prev?.notices ?? [];
  return {
    now, household, shelters, recommendation,
    instruction: instructionFromUpdates(data.updates), broadcasts: broadcastsFromUpdates(data.updates),
    lastChange: lines.length ? lines : prev?.lastChange ?? [],
    messages: local.messages, notices, checked: local.checked,
    online: true, saved: null,
  };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

export function ResidentProvider({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const [phase, setPhase] = useState<'loading' | 'setup' | 'ready' | 'error'>('loading');
  const [state, setState] = useState<ResidentState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const data = useRef<Data | null>(null);
  const local = useRef<Local>({ checked: [], messages: [] });
  const resetMark = useRef<string | undefined>(isDemoMode ? getResetAt() : undefined);
  const signOut = useCallback(() => { void auth.signOut(); }, [auth]);

  const localKey = (familyId: string) => `resident:${familyId}`;
  const persist = useCallback(() => {
    if (data.current) void cache.set(localKey(data.current.family.id), local.current).catch(() => {});
  }, []);

  const sync = useCallback(async (title = 'Coordinators’ plan updated') => {
    try {
      const next = await fetchAll();
      if (!next) { setPhase('setup'); return; }
      const resetAt = isDemoMode ? getResetAt() : undefined;
      const didReset = isDemoMode && !!resetAt && resetAt !== resetMark.current;
      if (didReset) {
        resetMark.current = resetAt;
        local.current = { checked: [], messages: [] };
        void cache.remove(localKey(next.family.id)).catch(() => {});
      }
      if (!data.current || data.current.family.id !== next.family.id) {
        const saved = await cache.get<Local>(localKey(next.family.id)).catch(() => null);
        if (saved) {
          local.current = {
            checked: saved.checked ?? [],
            hurricane: saved.hurricane,
            // A send interrupted by a reload is shown as failed so it can be retried.
            messages: (saved.messages ?? []).map((m) => (m.state === 'sending' ? { ...m, state: 'failed' } : m)),
          };
        }
      }
      local.current = {
        ...local.current,
        checked: checklistAfterSync(local.current.checked, local.current.hurricane, next.hurricane),
        hurricane: next.hurricane,
      };
      data.current = next;
      persist();
      setState((prev) => build(next, local.current, didReset ? null : prev, title));
      setError(null);
      setLastSync(Date.now());
      setPhase('ready');
    } catch (e) {
      if (!isDemoMode && e instanceof ApiError && e.status === 401) { signOut(); return; }
      setError(errorText(e));
      // Keep showing the last good data, clearly marked as saved, instead of failing the page.
      setState((prev) => (prev ? { ...prev, online: false, saved: prev.saved ?? snapshot(prev) } : prev));
      setPhase((p) => (p === 'loading' ? 'error' : p));
    }
  }, [signOut, persist]);

  useEffect(() => {
    void sync();
    const unsubscribe = isDemoMode ? subscribeDemo(() => { void sync(); }) : undefined;
    const timer = setInterval(() => { void sync(); }, REFRESH_MS);
    return () => { unsubscribe?.(); clearInterval(timer); };
  }, [sync]);

  const toggleStep = useCallback((id: string) => {
    const c = local.current.checked;
    local.current = { ...local.current, checked: c.includes(id) ? c.filter((x) => x !== id) : [...c, id] };
    persist();
    setState((prev) => (prev ? { ...prev, checked: local.current.checked } : prev));
  }, [persist]);

  const saveHousehold = useCallback(async (household: Household) => {
    if (isDemoMode) {
      throw new Error('Household edits are disabled in the public demo so your assigned shelter stays matched to the precomputed plan.');
    }
    const family = data.current?.family;
    if (!family) throw new Error('Household not loaded yet');
    setUpdating(true);
    try {
      await http('/api/families/' + enc(family.id), familySchema, { method: 'PATCH', body: familyPatch(household, family) });
      await http('/api/families/' + enc(family.id) + '/plan/generate', planSchema, { method: 'POST' });
      await sync('Household needs updated');
    } finally { setUpdating(false); }
  }, [sync]);

  const sendMessage = useCallback((body: string, retryId?: string) => {
    const family = data.current?.family;
    if (!family) return;
    const id = retryId ?? `msg-${Date.now()}`;
    const existing = local.current.messages.find((m) => m.id === id);
    const put = (m: Message) => {
      const list = local.current.messages;
      local.current = { ...local.current, messages: list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m] };
      persist();
      setState((prev) => (prev ? { ...prev, messages: local.current.messages } : prev));
    };
    const sending: Message = existing ? { ...existing, state: 'sending' } : { id, body, at: localMinute(Date.now()), state: 'sending' };
    put(sending);
    if (isDemoMode) {
      // The overlay keeps the help request for the operator's report queue; the id makes retries idempotent.
      void addReport({
        id: `report-${id}`, family_id: family.id, disaster_id: family.disaster_id, type: 'need_help', message: sending.body,
        location: family.location, status: 'received', client_request_id: id, created_at: new Date().toISOString(),
      }).then(() => put({ ...sending, state: 'sent' }), () => put({ ...sending, state: 'failed' }));
      return;
    }
    // Sent to coordinators as a help report; the id makes retries idempotent.
    void http('/api/families/' + enc(family.id) + '/reports', z.object({ id: z.string() }), {
      method: 'POST', body: { type: 'need_help', message: sending.body, location: family.location, client_request_id: id },
    }).then(() => put({ ...sending, state: 'sent' }), () => put({ ...sending, state: 'failed' }));
  }, [persist]);

  const createHousehold = useCallback(async (h: Household) => {
    if (isDemoMode) {
      throw new Error('The seeded demo already has a household. Reset the demo to restore it.');
    }
    const disaster = (await listDisasters(false))[0];
    if (!disaster) throw new Error('No active emergency is listed by the service');
    const shelters = await listLiveShelters(disaster.id);
    // Golden Gate Estates resident demo household location (or centre of shelters).
    const lat = disaster.id === 'golden_gate_hurricane'
      ? 26.31402411
      : shelters.reduce((t, s) => t + s.location.latitude, 0) / Math.max(1, shelters.length);
    const lng = disaster.id === 'golden_gate_hurricane'
      ? -81.58765271
      : shelters.reduce((t, s) => t + s.location.longitude, 0) / Math.max(1, shelters.length);
    const patch = familyPatch(h, null);
    await http('/api/families', familySchema, {
      method: 'POST',
      body: { disaster_id: disaster.id, adults: patch.adults, children: patch.children, location: { latitude: lat, longitude: lng },
        needs: { ...patch.needs, immediate_medication: false, medical_notes: null }, resources: patch.resources },
    });
    setPhase('loading');
    await sync();
  }, [sync]);

  const retry = useCallback(() => { setPhase('loading'); void sync(); }, [sync]);

  const value = useMemo<ResidentContext>(() => {
    if (phase === 'setup') return { phase, createHousehold, signOut };
    if (phase === 'ready' && state) {
      const view = !state.online && state.saved ? state.saved : snapshot(state);
      return {
        phase, state, view, steps: preparationSteps(state.household), updating, disasterName: data.current?.disaster.name ?? '', lastSync,
        toggleStep, sendMessage, saveHousehold, canEditHousehold: !isDemoMode, isDemo: isDemoMode, signOut,
      };
    }
    return { phase: phase === 'error' ? 'error' : 'loading', error, retry, signOut };
  }, [phase, state, updating, lastSync, error, createHousehold, toggleStep, sendMessage, saveHousehold, retry, signOut]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useResident(): ResidentContext {
  const value = useContext(Context);
  if (!value) throw new Error('useResident must be used inside ResidentProvider');
  return value;
}
