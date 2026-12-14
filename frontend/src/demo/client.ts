import { liveApi, request } from '../api/live'
import type { Disaster, EvacuationPreview } from '../api/types'

const e = encodeURIComponent

/**
 * Operator demo API. The transport maps every relative path onto /api/demo/operator/... and shares
 * the browser's temporary server-side session, so reads and writes hit the same disposable copy.
 */
export const demoApi = { ...liveApi }

export type DemoApi = typeof demoApi

/**
 * Immutable public demo dataset for landing-page figures. These routes never create a session and
 * never see visitor edits; keep them separate from the operator client.
 */
export const demoPreviewApi = {
  listDisasters: () =>
    request<{ disasters: Disaster[] }>('GET', '/demo/disasters').then((value) => value.disasters),
  getEvacuationPreview: (disasterId: string) =>
    request<EvacuationPreview>(
      'GET',
      `/demo/disasters/${e(disasterId)}/evacuation/preview`,
    ),
}

export type DemoPreviewApi = typeof demoPreviewApi
