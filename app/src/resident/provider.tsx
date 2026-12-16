// Loads the household, plan and report statuses from the live API or the session-scoped demo API.
// Checklist ticks and unsent messages are stored on this device; server reports own their status.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { z } from 'zod';
import { isDemoMode, DEMO_RESIDENT_ID } from '../demo/mode';
import { useAuth } from '../hooks/useAuth';
import { http } from '../services/api/client';
import { ApiError } from '../services/api/http';
import { cache } from '../storage/cache';
import {
  broadcastsFromUpdates, disasterSchema, familyCreateBody, familyPatch, familySchema, householdFromFamily, hurricaneSchema, instructionFromUpdates, reportSchema,
  planSchema, recommendationFromPlan, shelterFromApi, shelterSchema, updateSchema,
  type ApiDisaster, type ApiFamily, type ApiHurricane, type ApiPlan, type ApiShelter, type ApiUpdate, type ApiReport,
} from './api';
import { checklistAfterSync, preparationSteps, type Step } from './checklist';
import { residentEndpoints } from './endpoints';
import { subscribeRefresh } from './refresh';
import { mergeReportMessages, newMessageId } from './reports';
import { describeChange } from './rules';
import type { SaveHouseholdResult } from './save';
import { createRequestSequencer } from './sequence';
import { localMinute } from './time';
import type { Broadcast, Household, Message, OfficialInstruction, Recommendation, Shelter, SystemNotice } from './types';

const REFRESH_MS = 30000;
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
  /** Local minute when the last plan change was detected, not the current poll time. */
  lastChangeAt: number | null;
}

export type { SaveHouseholdResult } from './save';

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
  /** Reload the current household, plan and report statuses. */
  refresh: () => void;
  /** Resolves once the household edit is saved; rejects when the save request fails. */
  saveHousehold: (h: Household) => Promise<SaveHouseholdResult>;
  /** Dismiss the "What changed" notice without removing the record from Updates. */
  clearLastChange: () => void;
  canEditHousehold: boolean;
  isDemo: boolean;
  signOut: () => void;
}
interface Setup { phase: 'setup'; createHousehold: (h: Household) => Promise<void>; signOut: () => void }
interface Pending { phase: 'loading' | 'error'; error: string | null; retry: () => void; signOut: () => void }
export type ResidentContext = Ready | Setup | Pending;

interface Data { family: ApiFamily; disaster: ApiDisaster; hurricane: ApiHurricane; shelters: ApiShelter[]; plan: ApiPlan; updates: ApiUpdate[] }
interface Local { checked: string[]; hurricane?: ApiHurricane; messages: Message[]; reports?: ApiReport[] }

const Context = createContext<ResidentContext | null>(null);

const zDisasters = z.object({ disasters: z.array(disasterSchema) });
const zShelters = z.object({ shelters: z.array(shelterSchema) });
const zUpdates = z.object({ updates: z.array(updateSchema) });
const zReports = z.object({ reports: z.array(reportSchema) });

async function listDisasters() {
  return (await http(residentEndpoints.disasters, zDisasters)).disasters;
}

async function listLiveShelters(disasterId: string) {
  return (await http(residentEndpoints.shelters(disasterId), zShelters)).shelters;
}

async function fetchLive(): Promise<Data | null> {
  const me = await http(residentEndpoints.me, meSchema);
  if (!me.family_id) return null;
  const family = await http(residentEndpoints.family(me.family_id), familySchema);
  const [disasters, shelters, plan, updates, hurricane] = await Promise.all([
    listDisasters(),
    listLiveShelters(family.disaster_id),
    http(residentEndpoints.plan(family.id), planSchema),
    http(residentEndpoints.updates(family.disaster_id), zUpdates).then((r) => r.updates),
    http(residentEndpoints.hurricane(family.disaster_id), hurricaneSchema),
  ]);
  const disaster = disasters.find((item) => item.id === family.disaster_id)
    ?? { id: family.disaster_id, type: 'Disaster', name: 'Active emergency', status: 'active', affected_area: 'your area', updated_at: family.updated_at };
  return { family, disaster, hurricane, shelters, plan, updates };
}

async function fetchDemo(): Promise<Data | null> {
  // The demo transport prefixes these paths with /api/demo/resident and scopes them to family_0062.
  const family = await http(residentEndpoints.family(DEMO_RESIDENT_ID), familySchema);
  const [disasters, shelters, plan, updates, hurricane] = await Promise.all([
    listDisasters(),
    listLiveShelters(family.disaster_id),
    http(residentEndpoints.plan(family.id), planSchema),
    http(residentEndpoints.updates(family.disaster_id), zUpdates).then((r) => r.updates),
    http(residentEndpoints.hurricane(family.disaster_id), hurricaneSchema),
  ]);
  const disaster = disasters.find((item) => item.id === family.disaster_id)
    ?? { id: family.disaster_id, type: 'Disaster', name: 'Active emergency', status: 'active', affected_area: 'your area', updated_at: family.updated_at };
  return {
    family,
    disaster,
    hurricane, shelters, plan, updates,
  };
}

function fetchAll(): Promise<Data | null> {
  return isDemoMode ? fetchDemo() : fetchLive();
}

function snapshot(s: ResidentState): View {
  const { now, household, shelters, instruction, broadcasts, recommendation, lastChange, lastChangeAt } = s;
  return { now, household, shelters, instruction, broadcasts, recommendation, lastChange, lastChangeAt };
}

function build(data: Data, local: Local, prev: ResidentState | null, title: string): ResidentState {
  const household = householdFromFamily(data.family, `Home in ${data.disaster.affected_area}`);
  const shelters = data.shelters.map(shelterFromApi);
  const recommendation = recommendationFromPlan(data.plan, household, shelters);
  const lines = prev ? describeChange(prev.recommendation, recommendation) : [];
  const now = localMinute(Date.now());
  const notices: SystemNotice[] = lines.length
    ? [{ id: `NT-${Date.now()}-${(prev?.notices.length ?? 0) + 1}`, at: now, title, lines }, ...(prev?.notices ?? [])]
    : prev?.notices ?? [];
  return {
    now, household, shelters, recommendation,
    instruction: instructionFromUpdates(data.updates), broadcasts: broadcastsFromUpdates(data.updates),
    lastChange: lines.length ? lines : prev?.lastChange ?? [],
    lastChangeAt: lines.length ? now : prev?.lastChangeAt ?? null,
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
  const signOut = useCallback(() => { void auth.signOut(); }, [auth]);

  const localKey = (familyId: string) => `resident:${familyId}`;
  const persist = useCallback(() => {
    if (data.current) void cache.set(localKey(data.current.family.id), local.current).catch(() => {});
  }, []);

  const sequencer = useRef(createRequestSequencer()).current;
  const latestSync = useRef<Promise<'ok' | 'failed' | 'superseded'>>(Promise.resolve('ok'));

  const sync = useCallback(async (title = 'Coordinators’ plan updated'): Promise<'ok' | 'failed' | 'superseded'> => {
    // Every request gets a sequence ticket. Only the newest request may mutate state, so a slow
    // poll that started before a save or newer refresh can never overwrite newer data.
    const ticket = sequencer.begin();
    const run = (async (): Promise<'ok' | 'failed' | 'superseded'> => {
      try {
        const next = await fetchAll();
        if (!ticket.isCurrent()) return 'superseded';
        if (!next) { setPhase('setup'); return 'ok'; }
        let nextLocal = local.current;
        if (!data.current || data.current.family.id !== next.family.id) {
          const saved = await cache.get<Local>(localKey(next.family.id)).catch(() => null);
          if (!ticket.isCurrent()) return 'superseded';
          nextLocal = saved ? {
            checked: saved.checked ?? [],
            hurricane: saved.hurricane,
            // A send interrupted by a reload is shown as failed so it can be retried.
            messages: (saved.messages ?? []).map((m) => (m.state === 'sending' ? { ...m, state: 'failed' } : m)),
          } : { checked: [], messages: [] };
        }
        const reports = await http(residentEndpoints.reports(next.family.id), zReports)
          .then((response) => response.reports).catch(() => null);
        if (!ticket.isCurrent()) return 'superseded';
        if (reports) {
          nextLocal = { ...nextLocal, reports, messages: mergeReportMessages(nextLocal.messages, reports) };
        }
        nextLocal = {
          ...nextLocal,
          checked: checklistAfterSync(nextLocal.checked, nextLocal.hurricane, next.hurricane),
          hurricane: next.hurricane,
        };
        local.current = nextLocal;
        data.current = next;
        persist();
        setState((prev) => build(next, local.current, prev, title));
        setError(null);
        setLastSync(Date.now());
        setPhase('ready');
        return 'ok';
      } catch (e) {
        if (!ticket.isCurrent()) return 'superseded';
        if (!isDemoMode && e instanceof ApiError && e.status === 401) { signOut(); return 'failed'; }
        setError(errorText(e));
        // Keep showing the last good data, clearly marked as saved, instead of failing the page.
        setState((prev) => (prev ? { ...prev, online: false, saved: prev.saved ?? snapshot(prev) } : prev));
        setPhase((p) => (p === 'loading' ? 'error' : p));
        return 'failed';
      }
    })();
    latestSync.current = run;
    return run;
  }, [signOut, persist, sequencer]);

  const syncAndWait = useCallback(async (title?: string): Promise<'ok' | 'failed'> => {
    let outcome = await sync(title);
    // If a newer refresh superseded ours, wait for that newest outcome instead of reporting a failure.
    while (outcome === 'superseded') {
      const latest = latestSync.current;
      const next = await latest;
      if (next !== 'superseded') return next;
      if (latest === latestSync.current) return 'failed';
    }
    return outcome;
  }, [sync]);

  useEffect(() => {
    void sync();
    const timer = setInterval(() => { void sync(); }, REFRESH_MS);
    const unsubscribe = subscribeRefresh({
      platform: Platform.OS,
      win: typeof window !== 'undefined' ? window : null,
      doc: typeof document !== 'undefined' ? document : null,
      appState: AppState,
      refresh: () => { void sync(); },
    });
    return () => { clearInterval(timer); unsubscribe(); };
  }, [sync]);

  const toggleStep = useCallback((id: string) => {
    const c = local.current.checked;
    local.current = { ...local.current, checked: c.includes(id) ? c.filter((x) => x !== id) : [...c, id] };
    persist();
    setState((prev) => (prev ? { ...prev, checked: local.current.checked } : prev));
  }, [persist]);

  const saveHousehold = useCallback(async (household: Household): Promise<SaveHouseholdResult> => {
    const family = data.current?.family;
    if (!family) throw new Error('Household not loaded yet');
    const beforeVersion = data.current?.plan.version ?? null;
    setUpdating(true);
    try {
      // PATCH recomputes inactive pools atomically on the backend, so a separate generatePlan call
      // would only run a second full allocation pass.
      await http(residentEndpoints.family(family.id), familySchema, { method: 'PATCH', body: familyPatch(household, family) });
      const syncOutcome = await syncAndWait('Household needs updated');
      if (syncOutcome === 'failed') return { planUpdated: false, refreshFailed: true };
      const afterVersion = data.current?.plan.version ?? null;
      const planUpdated = beforeVersion !== null && afterVersion !== null && afterVersion > beforeVersion;
      return { planUpdated, refreshFailed: false };
    } catch (e) {
      if (!isDemoMode && e instanceof ApiError && e.status === 401) signOut();
      throw e;
    } finally { setUpdating(false); }
  }, [syncAndWait, signOut]);

  const sendMessage = useCallback((body: string, retryId?: string) => {
    const family = data.current?.family;
    if (!family) return;
    const id = retryId ?? newMessageId(Date.now(), Math.random, local.current.messages.map((m) => m.id));
    const existing = local.current.messages.find((m) => m.id === id);
    const put = (m: Message) => {
      const list = local.current.messages;
      local.current = { ...local.current, messages: list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m] };
      persist();
      setState((prev) => (prev ? { ...prev, messages: local.current.messages } : prev));
    };
    const sending: Message = existing ? { ...existing, state: 'sending' } : { id, body, at: localMinute(Date.now()), state: 'sending' };
    put(sending);
    // Sent to coordinators as a help report; the id makes retries idempotent.
    void http(residentEndpoints.reports(family.id), reportSchema, {
      method: 'POST', body: { type: 'need_help', message: sending.body, location: family.location, client_request_id: id },
    }).then((report) => {
      local.current = { ...local.current, reports: [report, ...(local.current.reports ?? []).filter((r) => r.id !== report.id)] };
      put({ ...sending, state: 'sent', assistanceStatus: report.status });
      void sync();
    }, () => put({ ...sending, state: 'failed' }));
  }, [persist]);

  const createHousehold = useCallback(async (h: Household) => {
    if (isDemoMode) {
      throw new Error('The seeded demo already has a household. Reset the demo to restore it.');
    }
    const disaster = (await listDisasters())[0];
    if (!disaster) throw new Error('No active emergency is listed by the service');
    const shelters = await listLiveShelters(disaster.id);
    if (!shelters.length) throw new Error('No shelters are listed for this emergency yet');
    // No address entry: place new households at the centre of the listed shelters.
    const lat = shelters.reduce((t, s) => t + s.location.latitude, 0) / shelters.length;
    const lng = shelters.reduce((t, s) => t + s.location.longitude, 0) / shelters.length;
    await http(residentEndpoints.families, familySchema, {
      method: 'POST',
      body: familyCreateBody(h, disaster.id, { latitude: lat, longitude: lng }),
    });
    setPhase('loading');
    await sync();
  }, [sync]);

  const retry = useCallback(() => { setPhase('loading'); void sync(); }, [sync]);
  const refresh = useCallback(() => { void sync(); }, [sync]);
  const clearLastChange = useCallback(() => {
    setState((prev) => (prev ? { ...prev, lastChange: [], lastChangeAt: null } : prev));
  }, []);

  const value = useMemo<ResidentContext>(() => {
    if (phase === 'setup') return { phase, createHousehold, signOut };
    if (phase === 'ready' && state) {
      const view = !state.online && state.saved ? state.saved : snapshot(state);
      return {
        phase, state, view, steps: preparationSteps(state.household), updating, disasterName: data.current?.disaster.name ?? '', lastSync,
        toggleStep, sendMessage, saveHousehold, clearLastChange, canEditHousehold: true, isDemo: isDemoMode, signOut, refresh,
      };
    }
    return { phase: phase === 'error' ? 'error' : 'loading', error, retry, signOut };
  }, [phase, state, updating, lastSync, error, createHousehold, toggleStep, sendMessage, saveHousehold, clearLastChange, retry, signOut, refresh]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useResident(): ResidentContext {
  const value = useContext(Context);
  if (!value) throw new Error('useResident must be used inside ResidentProvider');
  return value;
}
