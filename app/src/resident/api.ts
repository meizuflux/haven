// Haven backend contract and its mapping onto the resident app model. Pure functions only, so the
// mapping is testable. The backend's allocation plan decides the destination.
import { z } from 'zod';
import { assess, householdSize, householdUnknowns, whyNot } from './rules';
import { localMinute } from './time';
import type { Answer, Broadcast, Household, OfficialInstruction, Recommendation, Shelter, ShelterAssessment } from './types';

const point = z.object({ latitude: z.number(), longitude: z.number() });
const capabilities = z.object({
  pets_allowed: z.boolean(), child_friendly: z.boolean(), wheelchair_accessible: z.boolean(),
  medical_staff: z.array(z.string()), special_care_notes: z.string().nullable(),
});
export const familySchema = z.object({
  id: z.string(), disaster_id: z.string(), adults: z.number().int(), children: z.number().int(), location: point,
  needs: z.object({
    pets: z.boolean(), immediate_medication: z.boolean(), medical_notes: z.string().nullable(),
    accessibility_notes: z.string().nullable(), other_special_care: z.string().nullable(),
    mobility: z.enum(['independent', 'assisted', 'wheelchair']).nullable().optional(),
    step_free_access: z.boolean().nullable().optional(), equipment_power: z.boolean().nullable().optional(),
    refrigeration: z.boolean().nullable().optional(), pickup_required: z.boolean().nullable().optional(), pet_count: z.number().int().nonnegative().nullable().optional(),
  }),
  resources: z.object({ has_car: z.boolean() }), created_at: z.string(), updated_at: z.string(),
});
export const shelterSchema = z.object({
  id: z.string(), disaster_id: z.string(), name: z.string(), address: z.string(), location: point,
  status: z.enum(['open', 'closed', 'full']),
  capacity: z.object({
    total_people: z.number(), available_people: z.number(),
    accessible_spaces: z.number().int().nonnegative().nullable().optional(),
    powered_spaces: z.number().int().nonnegative().nullable().optional(),
    refrigerated_spaces: z.number().int().nonnegative().nullable().optional(),
    pet_spaces: z.number().int().nonnegative().nullable().optional(),
  }),
  capabilities, updated_at: z.string(),
});
export const planSchema = z.object({
  family_id: z.string(), disaster_id: z.string(), status: z.enum(['recommended', 'no_match']),
  placement_status: z.enum(['confirmed', 'provisional', 'requires_intervention']).nullable().optional(),
  shelter: z.object({ id: z.string(), name: z.string(), address: z.string(), location: point, status: z.enum(['open', 'closed', 'full']), capabilities }).nullable(),
  reason: z.string(), instructions: z.array(z.string()),
  alerts: z.array(z.object({ code: z.string(), severity: z.enum(['warning', 'critical']), message: z.string() })),
  capacity_reserved: z.boolean(), version: z.number().int(), updated_at: z.string(),
});
export const broadcastTargetSchema = z.union([
  z.object({ type: z.literal('all'), shelter_id: z.null().optional() }),
  z.object({ type: z.literal('shelter'), shelter_id: z.string() }),
]);
export const updateSchema = z.object({
  id: z.string(), disaster_id: z.string(), title: z.string(), message: z.string(),
  severity: z.enum(['info', 'warning', 'critical']), published_at: z.string(),
  target: broadcastTargetSchema.nullable().optional(),
});
export const disasterSchema = z.object({ id: z.string(), type: z.string(), name: z.string(), status: z.string(), affected_area: z.string(), updated_at: z.string() });
export const hurricaneSchema = z.object({ disaster_id: z.string().optional(), phase: z.enum(['peace', 'active']), started_at: z.string().nullable() });
export type ApiHurricane = z.infer<typeof hurricaneSchema>;

export type ApiFamily = z.infer<typeof familySchema>;
export type ApiShelter = z.infer<typeof shelterSchema>;
export type ApiPlan = z.infer<typeof planSchema>;
export type ApiUpdate = z.infer<typeof updateSchema>;
export type ApiDisaster = z.infer<typeof disasterSchema>;
export const reportSchema = z.object({
  id: z.string(), family_id: z.string(), disaster_id: z.string().optional(), type: z.string(), message: z.string(),
  location: point.nullable().optional(), status: z.enum(['received', 'acknowledged', 'resolved']),
  client_request_id: z.string().nullable().optional(), created_at: z.string(),
});
export type ApiReport = z.infer<typeof reportSchema>;

/** Source label for official updates published through the coordination service. */
export const AUTHORITY = 'Emergency management';

// The backend stores accessibility and care needs as free text; these phrases round-trip legacy answers.
const WHEELCHAIR_YES = 'Wheelchair-accessible entrance needed';
const WHEELCHAIR_UNSURE = 'Not sure whether a wheelchair-accessible entrance is needed';
const POWER_YES = 'Uses powered essential equipment';
const POWER_UNSURE = 'May use powered essential equipment';
const TRANSPORT = 'Needs help with transport';
const STRUCTURED_KEYS = ['mobility', 'step_free_access', 'equipment_power', 'refrigeration', 'pickup_required', 'pet_count'] as const;

function powerAnswer(text: string): Answer {
  if (text.includes(POWER_UNSURE)) return 'unknown';
  return text.includes(POWER_YES) || /oxygen|ventilator|dialysis|cpap|electric|powered/i.test(text) ? 'yes' : 'no';
}

/** Remove only synthetic round-trip phrases, keeping any user-authored free text intact. */
function stripPhrases(text: string | null | undefined, phrases: string[]): string {
  let out = text ?? '';
  for (const phrase of phrases) out = out.split(phrase).join('');
  return out.split(';').map((part) => part.trim()).filter(Boolean).join('; ');
}

function joinNotes(...parts: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    for (const segment of (part ?? '').split(';').map((item) => item.trim()).filter(Boolean)) {
      if (!seen.has(segment)) { seen.add(segment); kept.push(segment); }
    }
  }
  return kept.join('; ');
}

/** The backend emits the structured keys as null on legacy profiles, so presence alone is not enough. */
function hasStructuredValues(needs: ApiFamily['needs']): boolean {
  return STRUCTURED_KEYS.some((key) => needs[key] !== null && needs[key] !== undefined);
}

export function householdFromFamily(f: ApiFamily, label: string): Household {
  const access = f.needs.accessibility_notes ?? '';
  const care = [f.needs.medical_notes, f.needs.other_special_care].filter(Boolean).join(' ');
  return {
    id: f.id,
    adults: f.adults,
    children: f.children,
    pets: f.needs.pets,
    mobility: f.needs.mobility ?? null, stepFreeAccess: f.needs.step_free_access ?? null,
    equipmentPower: f.needs.equipment_power ?? null, refrigeration: f.needs.refrigeration ?? null,
    pickupRequired: f.needs.pickup_required ?? null, petCount: f.needs.pet_count ?? null,
    structured: hasStructuredValues(f.needs),
    // The backend treats any accessibility note as needing a wheelchair-accessible shelter.
    wheelchairEntrance: !access ? 'no' : access.includes(WHEELCHAIR_UNSURE) ? 'unknown' : 'yes',
    poweredEquipment: powerAnswer(care),
    vehicle: f.resources.has_car ? 'yes' : 'no',
    transportHelp: care.includes(TRANSPORT) ? 'yes' : 'no',
    location: { label, lat: f.location.latitude, lng: f.location.longitude },
  };
}

/** PATCH body for household edits. Keeps unrelated free-text notes the backend already has. */
export function familyPatch(h: Household, current: ApiFamily | null) {
  const customAccess = stripPhrases(current?.needs.accessibility_notes, [WHEELCHAIR_YES, WHEELCHAIR_UNSURE]);
  const customOther = stripPhrases(current?.needs.other_special_care, [POWER_YES, POWER_UNSURE, TRANSPORT]);
  let accessibility: string | null;
  let otherText: string | null;
  if (h.structured) {
    // Structured answers are authoritative. Keep custom notes but never synthesize legacy flag phrases.
    accessibility = customAccess || null;
    otherText = customOther || null;
  } else {
    accessibility = h.wheelchairEntrance === 'no' ? null
      : h.wheelchairEntrance === 'unknown' ? joinNotes(customAccess, WHEELCHAIR_UNSURE)
      : customAccess || WHEELCHAIR_YES;
    otherText = joinNotes(
      customOther,
      h.poweredEquipment === 'yes' ? POWER_YES : h.poweredEquipment === 'unknown' ? POWER_UNSURE : '',
      h.transportHelp === 'yes' ? TRANSPORT : '',
    ) || null;
  }
  const needs: {
    pets: boolean;
    accessibility_notes: string | null;
    other_special_care: string | null;
    mobility?: Household['mobility'];
    step_free_access?: boolean | null;
    equipment_power?: boolean | null;
    refrigeration?: boolean | null;
    pickup_required?: boolean | null;
    pet_count?: number | null;
  } = {
    pets: h.pets,
    accessibility_notes: accessibility,
    other_special_care: otherText,
  };
  if (h.structured) {
    needs.mobility = h.mobility;
    needs.step_free_access = h.stepFreeAccess;
    needs.equipment_power = h.equipmentPower;
    needs.refrigeration = h.refrigeration;
    needs.pickup_required = h.pickupRequired;
    needs.pet_count = h.petCount;
  }
  return {
    adults: h.adults,
    children: h.children,
    needs,
    // The backend only stores a boolean car flag; never silently record "Not sure" as "No".
    ...(h.vehicle !== 'unknown' ? { resources: { has_car: h.vehicle === 'yes' } } : {}),
  };
}

/** POST body for first-time household setup. Structured needs stay nested with explicit unknowns. */
export function familyCreateBody(h: Household, disasterId: string, location: { latitude: number; longitude: number }) {
  const patch = familyPatch(h, null);
  return {
    disaster_id: disasterId,
    adults: patch.adults,
    children: patch.children,
    location,
    needs: { ...patch.needs, immediate_medication: false, medical_notes: null },
    ...(patch.resources ? { resources: patch.resources } : {}),
  };
}

export function shelterFromApi(s: ApiShelter): Shelter {
  const cap = (on: boolean, yes: string, no: string) => ({ state: on ? 'confirmed' as const : 'not_available' as const, detail: on ? yes : no });
  const spaces = (count: number | null | undefined, yes: string, no: string, unknown: string) =>
    count === null || count === undefined
      ? { state: 'unknown' as const, detail: unknown }
      : cap(count > 0, yes, no);
  return {
    id: s.id, name: s.name, address: s.address, lat: s.location.latitude, lng: s.location.longitude,
    status: s.status === 'closed' ? 'closed' : 'open',
    spaces: s.status === 'full' ? 0 : s.capacity.available_people,
    spacesReportedAt: localMinute(s.updated_at),
    capabilities: {
      wheelchairEntrance: s.capacity.accessible_spaces === null || s.capacity.accessible_spaces === undefined
        ? cap(s.capabilities.wheelchair_accessible, 'Listed as wheelchair accessible', 'Not listed as wheelchair accessible')
        : spaces(s.capacity.accessible_spaces, 'Accessible spaces reported', 'No accessible spaces reported', 'Accessible spaces not reported'),
      pets: s.capacity.pet_spaces === null || s.capacity.pet_spaces === undefined
        ? cap(s.capabilities.pets_allowed, 'Pets allowed', 'Pets not allowed')
        : spaces(s.capacity.pet_spaces, 'Pet spaces reported', 'No pet spaces reported', 'Pet spaces not reported'),
      children: cap(s.capabilities.child_friendly, 'Child friendly', 'Not listed as child friendly'),
      // The service does not report backup power, so it is always unconfirmed unless spaces are given.
      poweredEquipment: spaces(s.capacity.powered_spaces, 'Powered spaces reported', 'No powered spaces reported', 'Backup power is not reported by the service'),
      refrigeration: spaces(s.capacity.refrigerated_spaces, 'Refrigerated storage reported', 'No refrigerated storage reported', 'Refrigerated storage is not reported by the service'),
    },
  };
}

/** Straight-line distance in km. Always labelled as such; never presented as a road route. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** The backend plan is the decision. Local checks only add detail and explain the other shelters. */
export function recommendationFromPlan(plan: ApiPlan, h: Household, shelters: Shelter[]): Recommendation {
  const all = shelters.map((s) => assess(h, s));
  let destination: ShelterAssessment | null = null;
  if (plan.status === 'recommended' && plan.shelter) {
    const listed = all.find((a) => a.shelter.id === plan.shelter!.id);
    const listedShelter = shelters.find((s) => s.id === plan.shelter!.id);
    const fromPlan = shelterFromApi({
      ...plan.shelter, disaster_id: plan.disaster_id, capacity: { total_people: 0, available_people: 0 }, updated_at: plan.updated_at,
    });
    // GET /shelters reports capacity after the plan already reserved this household's spaces. A
    // confirmed reservation therefore covers the space check even when available_people is now 0.
    // Plan warnings/alerts and capability checks still apply unchanged.
    const reservedSpace = !!listedShelter && plan.capacity_reserved && plan.shelter.status !== 'full'
      && listedShelter.status === 'open' && listedShelter.spaces !== null && listedShelter.spaces < householdSize(h);
    // The plan does not carry available capacity. Only an explicit full status is known to be zero;
    // an open shelter missing from the list must not be reported as full.
    destination = listed
      ? (reservedSpace ? assess(h, listedShelter, { spaceReserved: true }) : listed)
      : assess(h, plan.shelter.status === 'full' ? fromPlan : { ...fromPlan, spaces: null });
  }
  const mismatch = plan.alerts.some((a) => a.severity === 'critical' || a.code === 'shelter_needs_mismatch' || a.code === 'shelter_capacity_overflow');
  // Only an explicit "confirmed" placement can support a recommendation. Older plans that do not
  // report placement_status stay assigned but unverified, never silently confirmed.
  const confirmed = plan.placement_status === 'confirmed';
  const status: Recommendation['status'] = !destination ? 'none' : !confirmed || mismatch || destination.blockers.length > 0 ? 'unverified' : 'recommended';
  const rest = all.filter((a) => a.shelter.id !== destination?.shelter.id)
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.unresolved.length - b.unresolved.length || a.shelter.name.localeCompare(b.shelter.name));
  return {
    status,
    placement: plan.placement_status ?? null,
    destination,
    alternatives: rest.map((a) => ({ assessment: a, whyNot: whyNot(a) })),
    householdUnknowns: householdUnknowns(h),
    reserved: !!destination && plan.capacity_reserved,
    guidance: {
      reason: plan.reason,
      instructions: [...plan.instructions],
      alerts: plan.alerts.map((alert) => ({ code: alert.code, severity: alert.severity, message: alert.message })),
    },
  };
}

export function broadcastsFromUpdates(updates: ApiUpdate[]): Broadcast[] {
  return [...updates].sort((a, b) => b.published_at.localeCompare(a.published_at)).map((u) => ({
    id: u.id, title: u.title, body: u.message, authority: AUTHORITY, at: localMinute(u.published_at),
    severity: u.severity === 'critical' ? 'critical' : u.severity === 'warning' ? 'attention' : 'info',
  }));
}

/** The newest critical (else warning) update becomes the official instruction band. */
export function instructionFromUpdates(updates: ApiUpdate[]): OfficialInstruction | null {
  const sorted = [...updates].sort((a, b) => b.published_at.localeCompare(a.published_at));
  const top = sorted.find((u) => u.severity === 'critical') ?? sorted.find((u) => u.severity === 'warning');
  if (!top) return null;
  return { id: top.id, level: top.severity === 'critical' ? 'mandatory' : 'advisory', headline: top.title, details: top.message, authority: AUTHORITY, issuedAt: localMinute(top.published_at) };
}
