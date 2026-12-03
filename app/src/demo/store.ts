// Browser-owned demo overlay for the resident web build. Reads come from the preseeded demo API;
// this module only carries visitor edits and is shared with the operator dashboard by origin.
import type { ApiFamily, ApiHurricane, ApiPlan, ApiShelter, ApiUpdate } from '../resident/api';

export type DemoReport = {
  id: string; family_id: string; disaster_id?: string; type: 'need_help' | 'other' | 'resource_request' | 'status_update';
  message: string; location: { latitude: number; longitude: number } | null;
  status: 'acknowledged' | 'received' | 'resolved'; client_request_id: string; created_at: string;
};

export type DemoOverlay = {
  version: number;
  reset_at?: string;
  hurricane?: ApiHurricane;
  updates?: ApiUpdate[];
  reports?: Record<string, DemoReport>;
  families?: Record<string, ApiFamily>;
  shelters?: Record<string, ApiShelter>;
  plans?: Record<string, ApiPlan>;
};

export type DemoScenario = {
  hurricane: ApiHurricane;
  updates: ApiUpdate[];
  reports: DemoReport[];
  families: ApiFamily[];
  shelters: ApiShelter[];
  plans: ApiPlan[];
};

export const DEMO_OVERLAY_VERSION = 1;
export const DEMO_STORAGE_KEY = 'haven.demo.scenario.v1';
export const DEMO_RESIDENT_ID = 'family_0062';

type Listener = () => void;

let overlay: DemoOverlay = { version: DEMO_OVERLAY_VERSION };
let loaded = false;
let bound = false;
const listeners = new Set<Listener>();

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function read(): DemoOverlay {
  try {
    const raw = storage()?.getItem(DEMO_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && (parsed as DemoOverlay).version === DEMO_OVERLAY_VERSION
      ? parsed as DemoOverlay : { version: DEMO_OVERLAY_VERSION };
  } catch {
    return { version: DEMO_OVERLAY_VERSION };
  }
}

function persist(next: DemoOverlay) {
  try { storage()?.setItem(DEMO_STORAGE_KEY, JSON.stringify(next)); } catch { /* page still works */ }
}

function emit() { for (const listener of listeners) listener(); }

function bind() {
  if (bound || typeof window === 'undefined') return;
  bound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== DEMO_STORAGE_KEY) return;
    try {
      const parsed: unknown = event.newValue ? JSON.parse(event.newValue) : null;
      overlay = parsed && typeof parsed === 'object' && (parsed as DemoOverlay).version === DEMO_OVERLAY_VERSION
        ? parsed as DemoOverlay : { version: DEMO_OVERLAY_VERSION };
      emit();
    } catch { /* ignore unreadable values from another tab */ }
  });
  window.addEventListener('haven:demo-reset', () => { resetDemo(); });
  window.addEventListener('message', (event) => {
    if (event.origin === window.location.origin && event.data?.type === 'haven:demo-reset') resetDemo();
  });
}

export function loadDemo(): DemoOverlay {
  if (!loaded) {
    bind();
    overlay = read();
    loaded = true;
  }
  return overlay;
}

export function getOverlay(): DemoOverlay { return loadDemo(); }
export function getResetAt(): string | undefined { return loadDemo().reset_at; }

export function subscribeDemo(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetDemo(): DemoOverlay {
  overlay = { version: DEMO_OVERLAY_VERSION, reset_at: new Date().toISOString() };
  persist(overlay);
  try { storage()?.removeItem(`haven:resident:${DEMO_RESIDENT_ID}`); } catch { /* ignore */ }
  emit();
  return overlay;
}

function mergeById<T extends { id: string; disaster_id?: string }>(
  items: T[],
  overrides: Record<string, T> | undefined,
  disasterId?: string,
): T[] {
  if (!overrides) return items;
  const matchesDisaster = (item: T) => !disasterId || !item.disaster_id || item.disaster_id === disasterId;
  const known = new Set(items.map((item) => item.id));
  const next = items.map((item) => {
    const override = overrides[item.id];
    return override && matchesDisaster(override) ? override : item;
  });
  for (const item of Object.values(overrides)) if (!known.has(item.id) && matchesDisaster(item)) next.push(item);
  return next;
}

export function mergeFamilies(base: ApiFamily[], data: DemoOverlay, disasterId?: string): ApiFamily[] {
  return mergeById(base, data.families, disasterId);
}

export function mergeShelters(base: ApiShelter[], data: DemoOverlay, disasterId?: string): ApiShelter[] {
  return mergeById(base, data.shelters, disasterId);
}

export function mergePlans(base: ApiPlan[], data: DemoOverlay, disasterId?: string): ApiPlan[] {
  return base.map((plan) => {
    const override = data.plans?.[plan.family_id];
    return override && (!disasterId || override.disaster_id === disasterId) ? override : plan;
  });
}

export function mergeUpdates(
  base: ApiUpdate[],
  data: DemoOverlay,
  options?: { disasterId?: string; assignedShelterId?: string | null },
): ApiUpdate[] {
  const local = (data.updates ?? []).filter((update) => {
    if (options?.disasterId && update.disaster_id !== options.disasterId) return false;
    if (!update.target || update.target.type === 'all') return true;
    return update.target.type === 'shelter' && update.target.shelter_id === options?.assignedShelterId;
  });
  const ids = new Set(base.map((update) => update.id));
  return [...local.filter((update) => !ids.has(update.id)), ...base];
}

export function mergeReports(base: DemoReport[], data: DemoOverlay, disasterId?: string): DemoReport[] {
  return mergeById(base, data.reports, disasterId);
}

export function mergeHurricane(base: ApiHurricane, data: DemoOverlay, disasterId?: string): ApiHurricane {
  if (!data.hurricane) return base;
  if (disasterId && data.hurricane.disaster_id && data.hurricane.disaster_id !== disasterId) return base;
  return data.hurricane;
}

export async function updateFamily(
  id: string,
  current: ApiFamily,
  patch: { adults?: number; children?: number; needs?: Partial<ApiFamily['needs']>; resources?: Partial<ApiFamily['resources']> },
): Promise<ApiFamily> {
  const data = loadDemo();
  const next: ApiFamily = {
    ...current,
    ...patch,
    needs: { ...current.needs, ...(patch.needs ?? {}) },
    resources: { ...current.resources, ...(patch.resources ?? {}) },
    updated_at: new Date().toISOString(),
  };
  overlay = { ...data, families: { ...(data.families ?? {}), [id]: next } };
  persist(overlay);
  emit();
  return next;
}

export async function addReport(report: DemoReport): Promise<DemoReport> {
  const data = loadDemo();
  overlay = { ...data, reports: { ...(data.reports ?? {}), [report.id]: report } };
  persist(overlay);
  emit();
  return report;
}
