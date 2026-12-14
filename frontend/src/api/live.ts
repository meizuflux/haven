import {
  createDemoSession,
  DemoSessionError,
  isDemoMutation,
  isPublicDemoPath,
  DEMO_MUTATION_HEADER,
} from './demo-session'
import type {
  ActivityEntry,
  AlertPage,
  Disaster,
  Family,
  FamilyPage,
  FamilyPatch,
  EvacuationPreview,
  HurricaneInitiateInput,
  HurricaneStatus,
  Location,
  Plan,
  PlanPage,
  Preview,
  PreviewInput,
  Report,
  ReportStatusPatch,
  Session,
  Shelter,
  ShelterInput,
  ShelterPatch,
  Update,
  UpdateInput,
  UpdateList,
  User,
} from './types'

// Paths are relative to /api, which Vite proxies to the backend in development.

export class ApiError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

let token: string | null = null
export function setToken(value: string | null) {
  token = value
}

const DEMO_MODE =
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_DEMO_MODE === '1'
const demoSession = createDemoSession({ role: 'operator' })

function asApiError(error: unknown): never {
  if (error instanceof DemoSessionError)
    throw new ApiError(error.status, error.code, error.message)
  throw error
}

export async function resetDemoSession(): Promise<void> {
  try {
    await demoSession.reset()
  } catch (error) {
    asApiError(error)
  }
}

async function send(
  method: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'network_error', 'Could not reach the Haven server.')
  }
}

function parseResponse<T>(res: Response, method: string, path: string): Promise<T> | T {
  if (res.status === 204) return null as T
  return res
    .json()
    .catch(() => null)
    .then((data) => {
      if (res.ok) return data as T
      // The Vite dev proxy answers with a bodiless 5xx when the backend is down.
      if (!data && res.status >= 500)
        throw new ApiError(
          res.status,
          'network_error',
          'Could not reach the Haven server. Is the backend running?',
        )
      if (res.status === 404 && !data?.error)
        throw new ApiError(
          404,
          'not_implemented',
          `${method} ${path.split('?')[0]} is not available on the server yet.`,
        )
      const err = data?.error
      throw new ApiError(
        res.status,
        err?.code || 'http_error',
        err?.message || `Request failed (${res.status}).`,
      )
    })
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  const publicDemo = DEMO_MODE && isPublicDemoPath(path)
  if (DEMO_MODE && isDemoMutation(method)) headers[DEMO_MUTATION_HEADER] = '1'

  if (DEMO_MODE && !publicDemo) {
    try {
      await demoSession.ensure()
    } catch (error) {
      asApiError(error)
    }
  }

  const url = DEMO_MODE ? demoSession.path(path) : `/api${path}`
  let res = await send(method, url, body, headers)
  if (DEMO_MODE && !publicDemo && res.status === 401) {
    // Expired or missing cookie: bootstrap again and retry the protected operation exactly once.
    demoSession.invalidate()
    try {
      await demoSession.ensure()
    } catch (error) {
      asApiError(error)
    }
    res = await send(method, url, body, headers)
  }
  return parseResponse<T>(res, method, path)
}

const q = (params: Record<string, string | number | null | undefined>) => {
  const s = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v != null) as [string, string][],
  ).toString()
  return s ? `?${s}` : ''
}
const e = encodeURIComponent

export const liveApi = {
  login: (email: string, password: string) =>
    request<Session>('POST', '/auth/login', { email, password }),
  logout: () => request<null>('POST', '/auth/logout'),
  me: () => request<User>('GET', '/me'),

  listDisasters: () =>
    request<{ disasters: Disaster[] }>('GET', '/disasters').then((d) => d.disasters),

  listFamilies: (disasterId: string, limit = 50, offset = 0) =>
    request<FamilyPage>('GET', `/families${q({ disaster_id: disasterId, limit, offset })}`),
  getFamily: (id: string) => request<Family>('GET', `/families/${e(id)}`),
  updateFamily: (id: string, patch: FamilyPatch) =>
    request<Family>('PATCH', `/families/${e(id)}`, patch),
  listPlans: (disasterId: string, limit = 1000, offset = 0) =>
    request<PlanPage>('GET', `/disasters/${e(disasterId)}/plans${q({ limit, offset })}`),
  getPlan: (id: string) => request<Plan | null>('GET', `/families/${e(id)}/plan`),
  generatePlan: (id: string) => request<Plan>('POST', `/families/${e(id)}/plan/generate`),

  listShelters: (disasterId: string) =>
    request<{ shelters: Shelter[] }>('GET', `/shelters${q({ disaster_id: disasterId })}`).then(
      (d) => d.shelters,
    ),
  createShelter: (shelter: ShelterInput) => request<Shelter>('POST', '/shelters', shelter),
  updateShelter: (id: string, patch: ShelterPatch) =>
    request<Shelter>('PATCH', `/shelters/${e(id)}`, patch),

  listUpdates: (disasterId: string) =>
    request<UpdateList>('GET', `/disasters/${e(disasterId)}/updates`).then((d) => d.updates),
  previewUpdate: (disasterId: string, body: PreviewInput) =>
    request<Preview>('POST', `/disasters/${e(disasterId)}/updates/preview`, body),
  publishUpdate: (disasterId: string, update: UpdateInput) =>
    request<Update>('POST', `/disasters/${e(disasterId)}/updates`, update),

  listReports: (disasterId: string) =>
    request<{ reports: Report[] }>('GET', `/disasters/${e(disasterId)}/reports`).then(
      (d) => d.reports,
    ),
  updateReport: (id: string, patch: ReportStatusPatch) =>
    request<Report>('PATCH', `/reports/${e(id)}`, patch),

  listActivity: (disasterId: string) =>
    request<{ activity: ActivityEntry[] }>(
      'GET',
      `/disasters/${e(disasterId)}/activity?limit=50`,
    ).then((d) => d.activity),
  listAlerts: (disasterId: string) =>
    request<AlertPage>('GET', `/disasters/${e(disasterId)}/alerts?limit=1000`),

  // Hurricane demo (docs/hurricane-demo.md)
  getHurricane: (disasterId: string) =>
    request<HurricaneStatus>('GET', `/disasters/${e(disasterId)}/hurricane`),
  initiateHurricane: (disasterId: string, body: HurricaneInitiateInput) =>
    request<HurricaneStatus>('POST', `/disasters/${e(disasterId)}/hurricane/initiate`, body),
  resetHurricane: (disasterId: string) =>
    request<HurricaneStatus>('POST', `/disasters/${e(disasterId)}/hurricane/reset`),
  getEvacuationPreview: (disasterId: string) =>
    request<EvacuationPreview>('GET', `/disasters/${e(disasterId)}/evacuation/preview`),
}

export type LiveApi = typeof liveApi
export type { Location }
