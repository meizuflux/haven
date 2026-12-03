import type {
  ActivityEntry,
  Family,
  HurricaneStatus,
  Plan,
  Report,
  Shelter,
  Update,
} from '../api/types'

export type DemoReport = Report & { disaster_id?: string }

/**
 * Visitor changes layered over the preseeded demo API. Only edits live here, so the store stays
 * small and reset simply deletes it. The existing `just demo-data` database remains the base read
 * model for both the operator and resident views.
 */
export type DemoOverlay = {
  version: number
  /** Set when the visitor resets, so the other view can clear its transient state. */
  reset_at?: string
  hurricane?: HurricaneStatus
  hurricane_update_id?: string | null
  updates?: Update[]
  reports?: Record<string, DemoReport>
  activity?: ActivityEntry[]
  families?: Record<string, Family>
  shelters?: Record<string, Shelter>
  plans?: Record<string, Plan>
}

export const DEMO_OVERLAY_VERSION = 1
export const DEMO_STORAGE_KEY = 'haven.demo.scenario.v1'
