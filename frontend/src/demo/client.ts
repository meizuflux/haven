import { ApiError } from '../api/live'
import type { LiveApi } from '../api/live'
import type {
  AlertPage,
  Disaster,
  EvacuationPreview,
  Family,
  FamilyPage,
  FamilyPatch,
  HurricaneStatus,
  Plan,
  PlanPage,
  Report,
  Session,
  Shelter,
  ShelterInput,
  ShelterPatch,
  Update,
  UpdateInput,
  User,
} from '../api/types'
import { applyActivity, applyFamilies, applyPlans, applyReports, applyShelters, applyUpdates, recipientCount } from './core'
import { demoActions, demoOverlay } from './store'

const DEMO_USER: User = { id: 'demo-operator', role: 'operator', family_id: null }
const e = encodeURIComponent

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'network_error', 'Could not reach the seeded Haven demo API.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const err = data?.error
    throw new ApiError(response.status, err?.code || 'http_error', err?.message || `Request failed (${response.status}).`)
  }
  return data as T
}

function notFound(what: string): never {
  throw new ApiError(404, 'not_found', `${what} is not in the seeded demo.`)
}

async function allPlans(disasterId: string): Promise<Plan[]> {
  const plans: Plan[] = []
  let offset = 0
  for (;;) {
    const page = await request<PlanPage>('GET', `/demo/disasters/${e(disasterId)}/plans?limit=1000&offset=${offset}`)
    plans.push(...page.plans)
    offset += page.plans.length
    if (!page.plans.length || offset >= page.total) break
  }
  return plans
}

export const demoApi = {
  login: async (): Promise<Session> => ({
    access_token: 'anonymous-demo',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    token_type: 'Bearer',
    user: DEMO_USER,
  }),

  logout: async (): Promise<null> => null,

  me: async (): Promise<User> => DEMO_USER,

  listDisasters: (): Promise<Disaster[]> =>
    request<{ disasters: Disaster[] }>('GET', '/demo/disasters').then((data) => data.disasters),

  listFamilies: async (disasterId: string, limit = 50, offset = 0): Promise<FamilyPage> => {
    const page = await request<FamilyPage>(
      'GET',
      `/demo/disasters/${e(disasterId)}/families?limit=${limit}&offset=${offset}`,
    )
    return { ...page, families: applyFamilies(page.families, demoOverlay()) ?? page.families }
  },

  getFamily: async (id: string): Promise<Family> => {
    const overlay = demoOverlay()
    return overlay.families?.[id]
      ?? request<Family>('GET', `/demo/families/${e(id)}`)
  },

  updateFamily: async (id: string, patch: FamilyPatch): Promise<Family> => {
    const current = await demoApi.getFamily(id)
    return demoActions.updateFamily(id, current, patch)
  },

  listPlans: async (disasterId: string, limit = 1000, offset = 0): Promise<PlanPage> => {
    const page = await request<PlanPage>(
      'GET',
      `/demo/disasters/${e(disasterId)}/plans?limit=${limit}&offset=${offset}`,
    )
    return { ...page, plans: applyPlans(page.plans, demoOverlay()) ?? page.plans }
  },

  getPlan: async (id: string): Promise<Plan | null> => {
    const plan = demoOverlay().plans?.[id]
    if (plan) return plan
    try {
      return await request<Plan>('GET', `/demo/families/${e(id)}/plan`)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  },

  generatePlan: async (id: string): Promise<Plan> => {
    const current = await demoApi.getPlan(id)
    return current ? demoActions.regeneratePlan(current) : notFound(`A plan for ${id}`)
  },

  listShelters: async (disasterId: string): Promise<Shelter[]> => {
    const data = await request<{ shelters: Shelter[] }>(
      'GET',
      `/demo/disasters/${e(disasterId)}/shelters`,
    )
    return applyShelters(data.shelters, demoOverlay()) ?? data.shelters
  },

  createShelter: async (shelter: ShelterInput): Promise<Shelter> => demoActions.createShelter(shelter),

  updateShelter: async (id: string, patch: ShelterPatch): Promise<Shelter> => {
    const disasters = await demoApi.listDisasters()
    for (const disaster of disasters) {
      const current = (await demoApi.listShelters(disaster.id)).find((shelter) => shelter.id === id)
      if (current) return demoActions.updateShelter(id, current, patch)
    }
    return notFound(`Shelter ${id}`)
  },

  listUpdates: async (disasterId: string): Promise<Update[]> => {
    const data = await request<{ updates: Update[] }>(
      'GET',
      `/demo/disasters/${e(disasterId)}/updates`,
    )
    return applyUpdates(data.updates, demoOverlay())
  },

  previewUpdate: async (disasterId: string, body: { target: UpdateInput['target'] }) => {
    const page = await request<FamilyPage>('GET', `/demo/disasters/${e(disasterId)}/families?limit=1&offset=0`)
    const plans = body.target?.type === 'shelter' ? await allPlans(disasterId) : []
    return { recipient_count: recipientCount(page.total, plans, body.target) }
  },

  publishUpdate: async (disasterId: string, update: UpdateInput): Promise<Update> =>
    demoActions.publish({ ...update, disaster_id: disasterId }),

  listReports: async (disasterId: string): Promise<Report[]> => {
    const data = await request<{ reports: Report[] }>('GET', `/demo/disasters/${e(disasterId)}/reports`)
    return applyReports(data.reports, demoOverlay())
  },

  updateReport: async (id: string, patch: { status: Report['status'] }): Promise<Report> => {
    const disasters = await demoApi.listDisasters()
    for (const disaster of disasters) {
      const current = (await demoApi.listReports(disaster.id)).find((report) => report.id === id)
      if (current) return demoActions.updateReport(current, patch.status)
    }
    return notFound(`Report ${id}`)
  },

  listActivity: async (disasterId: string) => {
    const data = await request<{ activity: Parameters<typeof applyActivity>[0] }>(
      'GET',
      `/demo/disasters/${e(disasterId)}/activity?limit=50`,
    )
    return applyActivity(data.activity, demoOverlay()).slice(0, 50)
  },

  listAlerts: (disasterId: string): Promise<AlertPage> =>
    request<AlertPage>('GET', `/demo/disasters/${e(disasterId)}/alerts?limit=1000`),

  getHurricane: async (disasterId: string): Promise<HurricaneStatus> => {
    const overlay = demoOverlay()
    return overlay.hurricane
      ?? request<HurricaneStatus>('GET', `/demo/disasters/${e(disasterId)}/hurricane`)
  },

  initiateHurricane: async (disasterId: string, body: { name?: string; category?: number } = {}): Promise<HurricaneStatus> => {
    if (demoOverlay().hurricane?.phase === 'active') {
      throw new ApiError(409, 'hurricane_already_active', 'A hurricane is already active.')
    }
    const disasters = await demoApi.listDisasters()
    const disaster = disasters.find((item) => item.id === disasterId)
    if (!disaster) return notFound(`Disaster ${disasterId}`)
    const page = await request<FamilyPage>('GET', `/demo/disasters/${e(disasterId)}/families?limit=1&offset=0`)
    return demoActions.initiate({
      disasterId,
      affectedArea: disaster.affected_area,
      householdCount: page.total,
      name: body.name ?? 'Hurricane Delia',
      category: body.category ?? 4,
    })
  },

  resetHurricane: async (disasterId: string): Promise<HurricaneStatus> => {
    const status = demoActions.resetHurricane()
    return status ?? {
      disaster_id: disasterId,
      phase: 'peace',
      hurricane: null,
      started_at: null,
      updated_at: null,
    }
  },

  getEvacuationPreview: (disasterId: string): Promise<EvacuationPreview> =>
    request<EvacuationPreview>('GET', `/demo/disasters/${e(disasterId)}/evacuation/preview`),
} satisfies LiveApi

export type DemoApi = typeof demoApi
