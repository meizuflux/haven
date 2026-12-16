import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  broadcastsFromUpdates, familyCreateBody, familyPatch, householdFromFamily, instructionFromUpdates, recommendationFromPlan, shelterFromApi,
  type ApiFamily, type ApiPlan, type ApiReport, type ApiShelter,
} from '../src/resident/api';
import { checklistAfterSync, preparationSteps } from '../src/resident/checklist';
import { mergeReportMessages, retryIdentity } from '../src/resident/reports';
import { availabilityReport, describeChange, describePlacement, householdUnknowns } from '../src/resident/rules';
import { clock, localMinute } from '../src/resident/time';

const family: ApiFamily = {
  id: 'fam_1', disaster_id: 'dis_1', adults: 2, children: 2, location: { latitude: 26.2, longitude: -81.6 },
  needs: { pets: true, immediate_medication: false, medical_notes: null, accessibility_notes: 'Uses a wheelchair', other_special_care: 'Allergic to latex' },
  resources: { has_car: true }, created_at: '2026-11-08T10:00:00Z', updated_at: '2026-11-08T10:00:00Z',
};
const caps = (wheel: boolean, pets: boolean) => ({ pets_allowed: pets, child_friendly: true, wheelchair_accessible: wheel, medical_staff: [], special_care_notes: null });
const shelter = (id: string, wheel: boolean, pets: boolean, available = 50, status: ApiShelter['status'] = 'open'): ApiShelter => ({
  id, disaster_id: 'dis_1', name: `Shelter ${id}`, address: `${id} Road`, location: { latitude: 26.25, longitude: -81.6 },
  status, capacity: { total_people: 100, available_people: available }, capabilities: caps(wheel, pets), updated_at: '2026-11-08T11:00:00Z',
});
const plan = (shelterId: string | null, alerts: ApiPlan['alerts'] = [], extra: Partial<ApiPlan> = {}): ApiPlan => ({
  family_id: 'fam_1', disaster_id: 'dis_1', status: shelterId ? 'recommended' : 'no_match',
  shelter: shelterId ? { id: shelterId, name: `Shelter ${shelterId}`, address: `${shelterId} Road`, location: { latitude: 26.25, longitude: -81.6 }, status: 'open', capabilities: caps(true, true) } : null,
  reason: '', instructions: [], alerts, capacity_reserved: !!shelterId, version: 1, updated_at: '2026-11-08T11:00:00Z',
  ...extra,
});
const h = () => householdFromFamily(family, 'Home');

test('family maps to household: any accessibility note means a wheelchair entrance is needed', () => {
  const household = h();
  assert.equal(household.wheelchairEntrance, 'yes');
  assert.equal(household.pets, true);
  assert.equal(household.vehicle, 'yes');
  assert.equal(household.poweredEquipment, 'no');
});

test('household edits round-trip through the backend patch and keep unrelated notes', () => {
  const edited = { ...h(), wheelchairEntrance: 'unknown' as const, poweredEquipment: 'yes' as const, pets: false };
  const patch = familyPatch(edited, family);
  assert.equal(patch.needs.pets, false);
  assert.match(patch.needs.other_special_care ?? '', /Allergic to latex/);
  const back = householdFromFamily({ ...family, needs: { ...family.needs, ...patch.needs } }, 'Home');
  assert.equal(back.wheelchairEntrance, 'unknown');
  assert.equal(back.poweredEquipment, 'yes');
  assert.equal(familyPatch({ ...edited, wheelchairEntrance: 'no' }, family).needs.accessibility_notes, null);
  // A custom accessibility note is kept while the answer stays "yes".
  assert.equal(familyPatch({ ...edited, wheelchairEntrance: 'yes' }, family).needs.accessibility_notes, 'Uses a wheelchair');
});

test('structured requirements round-trip inside needs and keep unknown explicit', () => {
  const structuredFamily: ApiFamily = {
    ...family,
    needs: {
      ...family.needs, mobility: 'wheelchair', step_free_access: true, equipment_power: false,
      refrigeration: null, pickup_required: true, pet_count: 2,
    },
  };
  const household = householdFromFamily(structuredFamily, 'Home');
  assert.equal(household.structured, true);
  assert.equal(household.mobility, 'wheelchair');
  assert.equal(household.stepFreeAccess, true);
  assert.equal(household.equipmentPower, false);
  assert.equal(household.refrigeration, null);
  assert.equal(household.pickupRequired, true);
  assert.equal(household.petCount, 2);

  const patch = familyPatch({ ...household, mobility: 'assisted', equipmentPower: null }, structuredFamily);
  assert.equal('mobility' in patch, false);
  assert.equal(patch.needs.mobility, 'assisted');
  assert.equal(patch.needs.equipment_power, null);
  assert.equal(patch.needs.pet_count, 2);
  const back = householdFromFamily({ ...structuredFamily, needs: { ...structuredFamily.needs, ...patch.needs } }, 'Home');
  assert.equal(back.mobility, 'assisted');
  assert.equal(back.equipmentPower, null);
  assert.ok(householdUnknowns(back).includes('Whether anyone needs power for essential equipment'));

  // Every structured field stays inside needs on PATCH, including explicit null unknowns.
  const structuredKeys = ['mobility', 'step_free_access', 'equipment_power', 'refrigeration', 'pickup_required', 'pet_count'];
  for (const key of structuredKeys) {
    assert.ok(key in patch.needs, `${key} should be nested under needs`);
    assert.equal(key in patch, false, `${key} must not sit at the top level`);
  }
  assert.equal(patch.needs.mobility, 'assisted');
  assert.equal(patch.needs.step_free_access, true);
  assert.equal(patch.needs.equipment_power, null);
  assert.equal(patch.needs.refrigeration, null);
  assert.equal(patch.needs.pickup_required, true);
  assert.equal(patch.needs.pet_count, 2);
});

test('onboarding keeps all six structured requirement fields nested under needs', () => {
  const draft = {
    ...h(), structured: true, mobility: null, stepFreeAccess: false, equipmentPower: null,
    refrigeration: true, pickupRequired: null, petCount: 3,
  };
  const body = familyCreateBody(draft, 'dis_1', { latitude: 26.2, longitude: -81.6 });
  const needs = body.needs as Record<string, unknown>;
  assert.equal(body.disaster_id, 'dis_1');
  assert.equal(body.needs.mobility, null);
  assert.equal(body.needs.step_free_access, false);
  assert.equal(body.needs.equipment_power, null);
  assert.equal(body.needs.refrigeration, true);
  assert.equal(body.needs.pickup_required, null);
  assert.equal(body.needs.pet_count, 3);
  for (const key of ['mobility', 'step_free_access', 'equipment_power', 'refrigeration', 'pickup_required', 'pet_count']) {
    assert.ok(key in needs);
    assert.equal(key in body, false);
  }
});

test('legacy profiles without structured fields keep their note-based answers', () => {
  const household = h();
  assert.equal(household.structured, false);
  assert.equal(household.mobility, null);
  const patch = familyPatch({ ...household, wheelchairEntrance: 'unknown' }, family);
  // Legacy profiles must not be converted by sending structured keys full of nulls.
  assert.equal('mobility' in patch.needs, false);
  assert.equal('step_free_access' in patch.needs, false);
  assert.equal('equipment_power' in patch.needs, false);
  assert.equal('refrigeration' in patch.needs, false);
  assert.equal('pickup_required' in patch.needs, false);
  assert.equal('pet_count' in patch.needs, false);
});

test('backend legacy profiles that emit all structured keys as null stay legacy', () => {
  const legacy: ApiFamily = {
    ...family,
    needs: {
      pets: true, immediate_medication: false, medical_notes: null,
      accessibility_notes: 'Uses a walker', other_special_care: 'Allergic to latex',
      mobility: null, step_free_access: null, equipment_power: null,
      refrigeration: null, pickup_required: null, pet_count: null,
    },
  };
  const household = householdFromFamily(legacy, 'Home');
  assert.equal(household.structured, false);
  assert.equal(household.wheelchairEntrance, 'yes');
  const patch = familyPatch(household, legacy);
  for (const key of ['mobility', 'step_free_access', 'equipment_power', 'refrigeration', 'pickup_required', 'pet_count']) {
    assert.equal(key in patch.needs, false, `${key} must be omitted for legacy profiles`);
  }
  const back = householdFromFamily({ ...legacy, needs: { ...legacy.needs, ...patch.needs } }, 'Home');
  assert.equal(back.structured, false);
  assert.equal(back.wheelchairEntrance, 'yes');
  assert.equal(householdFromFamily({ ...legacy, needs: { ...legacy.needs, ...patch.needs } }, 'Home').structured, false);
});

test('structured profiles keep structured keys once any structured value is explicit', () => {
  const explicitZero: ApiFamily = {
    ...family,
    needs: {
      ...family.needs, mobility: null, step_free_access: null, equipment_power: null,
      refrigeration: null, pickup_required: null, pet_count: 0,
    },
  };
  const household = householdFromFamily(explicitZero, 'Home');
  assert.equal(household.structured, true);
  const keys = ['mobility', 'step_free_access', 'equipment_power', 'refrigeration', 'pickup_required', 'pet_count'];
  const patch = familyPatch(household, explicitZero);
  for (const key of keys) assert.ok(key in patch.needs, `${key} should stay explicit for structured profiles`);
  // Any non-null structured value opts the profile into structured mode.
  for (const key of keys) {
    const value = key === 'pet_count' ? 0 : key === 'mobility' ? 'independent' : false;
    const parsed = householdFromFamily({ ...explicitZero, needs: { ...explicitZero.needs, [key]: value } }, 'Home');
    assert.equal(parsed.structured, true, `${key} should opt the profile into structured mode`);
  }
});

test('structured accessibility notes still require a wheelchair-accessible shelter like the backend', () => {
  const noted: ApiFamily = {
    ...family,
    needs: {
      ...family.needs, accessibility_notes: 'Uses a walker',
      mobility: 'independent', step_free_access: false, equipment_power: false,
      refrigeration: false, pickup_required: false, pet_count: 0,
    },
  };
  const household = householdFromFamily(noted, 'Home');
  assert.equal(household.structured, true);
  const assessed = shelterFromApi(shelter('A', false, true));
  const rules = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed' }), household, [assessed]);
  assert.ok(rules.destination?.blockers.includes('Entrance is not wheelchair accessible'));
  assert.equal(rules.status, 'unverified');

  const cleared: ApiFamily = { ...noted, needs: { ...noted.needs, accessibility_notes: null } };
  const noNote = householdFromFamily(cleared, 'Home');
  const noRequirement = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed' }), noNote, [assessed]);
  assert.deepEqual(noRequirement.destination?.blockers, []);
});

test('synthetic flag phrases never leak into other_special_care and sticky synthetic notes can clear', () => {
  const structuredHousehold = {
    ...h(), structured: true, mobility: 'independent' as const, stepFreeAccess: false, equipmentPower: false,
    refrigeration: false, pickupRequired: false, petCount: 0, poweredEquipment: 'no' as const, transportHelp: 'no' as const,
  };
  const current: ApiFamily = {
    ...family,
    needs: {
      ...family.needs,
      accessibility_notes: 'Wheelchair-accessible entrance needed',
      other_special_care: 'Uses powered essential equipment; Needs help with transport; Allergic to latex',
    },
  };
  const patch = familyPatch(structuredHousehold, current);
  assert.equal(patch.needs.accessibility_notes, null);
  assert.equal(patch.needs.other_special_care, 'Allergic to latex');
  const custom = familyPatch(structuredHousehold, {
    ...family,
    needs: { ...family.needs, accessibility_notes: 'Uses a walker', other_special_care: 'Allergic to latex' },
  });
  assert.equal(custom.needs.accessibility_notes, 'Uses a walker');
  assert.equal(custom.needs.other_special_care, 'Allergic to latex');
});

test('legacy flag phrases round-trip without deleting the user’s own notes', () => {
  const legacyCurrent: ApiFamily = {
    ...family,
    needs: {
      ...family.needs, accessibility_notes: 'Not sure whether a wheelchair-accessible entrance is needed; Uses a walker',
      other_special_care: 'Needs help with transport; Allergic to latex',
    },
  };
  const household = householdFromFamily(legacyCurrent, 'Home');
  assert.equal(household.structured, false);
  assert.equal(household.wheelchairEntrance, 'unknown');
  assert.equal(household.transportHelp, 'yes');
  const yes = familyPatch({ ...household, wheelchairEntrance: 'yes' }, legacyCurrent);
  assert.equal(yes.needs.accessibility_notes, 'Uses a walker');
  const no = familyPatch({ ...household, wheelchairEntrance: 'no', transportHelp: 'no', poweredEquipment: 'yes' }, legacyCurrent);
  assert.equal(no.needs.accessibility_notes, null);
  assert.equal(no.needs.other_special_care, 'Allergic to latex; Uses powered essential equipment');
});

test('a vehicle answer of Not sure is not silently stored as No', () => {
  const unknown = familyPatch({ ...h(), vehicle: 'unknown' }, family);
  assert.equal('resources' in unknown, false);
  const no = familyPatch({ ...h(), vehicle: 'no' }, family);
  assert.deepEqual(no.resources, { has_car: false });
  const yes = familyPatch({ ...h(), vehicle: 'yes' }, family);
  assert.deepEqual(yes.resources, { has_car: true });
  const draft = { ...h(), structured: true, vehicle: 'unknown' as const };
  const body = familyCreateBody(draft, 'dis_1', { latitude: 26.2, longitude: -81.6 });
  assert.equal('resources' in body, false);
});

test('provisional placement is not presented as a confirmed recommendation', () => {
  const list = [shelter('A', true, true)].map(shelterFromApi);
  const provisional = recommendationFromPlan(plan('A', [], { placement_status: 'provisional' }), h(), list);
  assert.equal(provisional.status, 'unverified');
  assert.equal(provisional.placement, 'provisional');
  const confirmed = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed' }), h(), list);
  assert.equal(confirmed.status, 'recommended');
  assert.equal(confirmed.placement, 'confirmed');
  const legacy = recommendationFromPlan(plan('A'), h(), list);
  assert.equal(legacy.status, 'unverified');
  assert.equal(legacy.placement, null);
  const explicitNull = recommendationFromPlan(plan('A', [], { placement_status: null }), h(), list);
  assert.equal(explicitNull.status, 'unverified');
  assert.equal(explicitNull.placement, null);
  const intervention = recommendationFromPlan(plan('A', [], { placement_status: 'requires_intervention' }), h(), list);
  assert.equal(intervention.status, 'unverified');
  assert.equal(intervention.placement, 'requires_intervention');
});

test('unresolved placements never claim a recommendation or a confirmed space', () => {
  const list = [shelter('A', true, true)].map(shelterFromApi);
  for (const placement of ['provisional', 'requires_intervention', null] as const) {
    const rec = recommendationFromPlan(plan('A', [], { placement_status: placement, capacity_reserved: true }), h(), list);
    assert.equal(rec.status, 'unverified');
    assert.equal(rec.placement, placement);
    assert.equal(rec.reserved, true);
    const described = describePlacement(rec.placement, rec.reserved, false);
    assert.match(described.label, /not confirmed|requires intervention/i);
    assert.match(described.space, /not a confirmed reservation|Placement not confirmed/i);
    assert.doesNotMatch(described.space, /Space counted for you/i);
  }
  const confirmed = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed', capacity_reserved: true }), h(), list);
  const described = describePlacement(confirmed.placement, confirmed.reserved, confirmed.status === 'recommended');
  assert.equal(confirmed.status, 'recommended');
  assert.equal(described.tone, 'confirmed');
  assert.match(described.space, /Space counted for you/);
});

test('a confirmed placement that still has a warning is not presented as a confirmed fit', () => {
  const alert = { code: 'shelter_needs_mismatch', severity: 'critical' as const, message: 'Support is not confirmed.' };
  const rec = recommendationFromPlan(plan('A', [alert], { placement_status: 'confirmed', capacity_reserved: true }), h(), [shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'unverified');
  assert.equal(rec.placement, 'confirmed');
  const described = describePlacement(rec.placement, rec.reserved, false);
  assert.equal(described.tone, 'attention');
  assert.match(described.label, /fit is not confirmed/i);
  assert.doesNotMatch(described.space, /Space counted for you/i);
});

test('a confirmed plan that reserved the last spaces is not reported full after the reservation', () => {
  // GET /shelters reflects post-reservation available_people: total 2, available 0.
  const postReservation = { ...shelter('A', true, true, 0), capacity: { total_people: 2, available_people: 0 } };
  const household = { ...h(), adults: 2, children: 0, pets: false };
  const rec = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed', capacity_reserved: true }), household, [shelterFromApi(postReservation)]);
  assert.equal(rec.status, 'recommended');
  assert.equal(rec.destination?.shelter.id, 'A');
  assert.equal(rec.destination?.spaceReserved, true);
  assert.equal(rec.destination?.spacesOk, true);
  assert.deepEqual(rec.destination?.blockers, []);
  assert.equal(availabilityReport(rec.destination!, 0), null);
  const described = describePlacement(rec.placement, rec.reserved, rec.status === 'recommended');
  assert.equal(described.tone, 'confirmed');
  assert.match(described.space, /Space counted for you/i);

  // Safety warnings and capability blockers still apply to the reserved placement.
  const warning = recommendationFromPlan(
    plan('A', [{ code: 'shelter_needs_mismatch', severity: 'critical', message: 'Needs support.' }], { placement_status: 'confirmed', capacity_reserved: true }),
    household, [shelterFromApi(postReservation)],
  );
  assert.equal(warning.status, 'unverified');
  assert.equal(warning.destination?.spaceReserved, true);

  // Without a confirmed reservation the same shelter is genuinely full.
  const unreserved = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed', capacity_reserved: false }), household, [shelterFromApi(postReservation)]);
  assert.equal(unreserved.status, 'unverified');
  assert.ok(unreserved.destination?.blockers.includes('Reported full'));
  assert.equal(unreserved.destination?.spaceReserved, undefined);
});

test('optional shelter resource counts stay unknown when omitted and explicit when reported', () => {
  const withoutCounts = shelterFromApi(shelter('A', true, true));
  assert.equal(withoutCounts.capabilities.refrigeration.state, 'unknown');
  assert.equal(withoutCounts.capabilities.poweredEquipment.state, 'unknown');
  const withCounts = shelterFromApi({
    ...shelter('A', true, true),
    capacity: { ...shelter('A', true, true).capacity, refrigerated_spaces: 0, powered_spaces: 4 },
  });
  assert.equal(withCounts.capabilities.refrigeration.state, 'not_available');
  assert.equal(withCounts.capabilities.poweredEquipment.state, 'confirmed');
});

test('report statuses replace sent bullets and keep failed retries', () => {
  const reports: ApiReport[] = [
    {
      id: 'report-new', family_id: 'fam_1', type: 'need_help', message: 'New help', status: 'acknowledged',
      client_request_id: 'msg-new', created_at: '2026-11-08T12:00:00Z',
    },
    {
      id: 'report-old', family_id: 'fam_1', type: 'need_help', message: 'Old help', status: 'resolved',
      client_request_id: 'msg-old', created_at: '2026-11-08T10:00:00Z',
    },
  ];
  const messages = mergeReportMessages([
    { id: 'msg-old', body: 'Old help', at: 0, state: 'sent', assistanceStatus: 'received' },
    { id: 'msg-failed', body: 'Retry me', at: localMinute('2026-11-08T11:00:00Z'), state: 'failed' },
  ], reports);
  assert.deepEqual(messages.map((message) => [message.id, message.assistanceStatus]),
    [['msg-old', 'resolved'], ['msg-failed', undefined], ['msg-new', 'acknowledged']]);
  // A sent bubble with no matching server report is stale after a fresh GET and must disappear.
  assert.equal(mergeReportMessages([
    { id: 'msg-gone', body: 'Reset away', at: 0, state: 'sent', assistanceStatus: 'received' },
  ], reports).some((message) => message.id === 'msg-gone'), false);
});

test('retrying a failed help message forwards its original client request id', () => {
  const message = { id: 'msg-retry', body: 'I need help with transport', at: 0, state: 'failed' as const };
  assert.deepEqual(retryIdentity(message), { body: 'I need help with transport', retryId: 'msg-retry' });
});

test('the backend plan decides the destination; other shelters are explained', () => {
  const list = [shelter('A', true, true), shelter('B', false, true), shelter('C', true, true, 0, 'full')].map(shelterFromApi);
  const rec = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed', reason: 'Has space for your whole household and matches your listed shelter needs.', instructions: ['Travel to Shelter A if local officials say it is safe to do so.'] }), h(), list);
  assert.equal(rec.status, 'recommended');
  assert.equal(rec.destination?.shelter.id, 'A');
  assert.equal(rec.reserved, true);
  assert.deepEqual(rec.destination?.blockers, []);
  assert.equal(rec.guidance.reason, 'Has space for your whole household and matches your listed shelter needs.');
  assert.deepEqual(rec.guidance.instructions, ['Travel to Shelter A if local officials say it is safe to do so.']);
  assert.match(rec.alternatives.find((a) => a.assessment.shelter.id === 'B')?.whyNot ?? '', /not wheelchair accessible/i);
  assert.match(rec.alternatives.find((a) => a.assessment.shelter.id === 'C')?.whyNot ?? '', /full/i);
});

test('backup power is never reported, so a household that needs it sees it as unresolved', () => {
  const household = { ...h(), poweredEquipment: 'yes' as const };
  const rec = recommendationFromPlan(plan('A'), household, [shelter('A', true, true)].map(shelterFromApi));
  assert.ok(rec.destination?.unresolved.includes('Backup power not confirmed'));
});

test('a needs-mismatch alert makes the plan unverified, and no_match means none', () => {
  const list = [shelter('B', false, true)].map(shelterFromApi);
  assert.equal(recommendationFromPlan(plan('B', [{ code: 'shelter_needs_mismatch', severity: 'critical', message: 'x' }]), h(), list).status, 'unverified');
  const none = recommendationFromPlan(plan(null), h(), list);
  assert.equal(none.status, 'none');
  assert.equal(none.reserved, false);
});

test('the plan reason, instructions and alert messages are preserved as guidance', () => {
  const alert = { code: 'shelter_needs_mismatch', severity: 'critical' as const, message: 'Shelter B does not list support for all of this household’s needs.' };
  const reason = 'This is the best listed destination available, but it may not match all your needs.';
  const instructions = ['Travel to Shelter B if local officials say it is safe to do so.', 'Confirm support for your listed needs at this shelter before traveling.'];
  const rec = recommendationFromPlan(plan('B', [alert], { reason, instructions }), h(), [shelter('B', false, true), shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'unverified');
  assert.equal(rec.guidance.reason, reason);
  assert.deepEqual(rec.guidance.instructions, instructions);
  assert.deepEqual(rec.guidance.alerts, [alert]);
  // The assigned shelter itself is retained, including its real name and address.
  assert.equal(rec.destination?.shelter.name, 'Shelter B');
  assert.equal(rec.destination?.shelter.address, 'B Road');
  // Alternatives remain available so the warned state can still explain the other shelters.
  assert.ok(rec.alternatives.some((a) => a.assessment.shelter.id === 'A'));
});

test('an overflow warning makes an otherwise fitting assignment unverified', () => {
  const alert = { code: 'shelter_capacity_overflow', severity: 'warning' as const, message: 'Shelter A has no reported free capacity.' };
  const rec = recommendationFromPlan(plan('A', [alert], { placement_status: 'confirmed', reason: 'Assigned despite its reported capacity limit.' }), h(), [shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'unverified');
  assert.equal(rec.destination?.shelter.id, 'A');
  assert.deepEqual(rec.destination?.blockers, []);
  assert.equal(rec.guidance.alerts[0]?.message, alert.message);
});

test('a true no-match keeps guidance and does not invent a destination', () => {
  const alert = { code: 'no_open_shelter', severity: 'critical' as const, message: 'No open or full shelter is listed. Arrange a safe destination immediately.' };
  const rec = recommendationFromPlan(plan(null, [alert], {
    reason: 'No open or full shelter is currently listed as a possible destination.',
    instructions: ['Check official local emergency updates.'],
  }), h(), [shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'none');
  assert.equal(rec.destination, null);
  assert.equal(rec.reserved, false);
  assert.equal(rec.guidance.reason, 'No open or full shelter is currently listed as a possible destination.');
  assert.deepEqual(rec.guidance.instructions, ['Check official local emergency updates.']);
  assert.deepEqual(rec.guidance.alerts, [alert]);
});

test('a recommended plan with no shelter object is still treated as no destination', () => {
  const rec = recommendationFromPlan(plan(null, [], {
    status: 'recommended',
    reason: 'A destination was expected but is missing from this plan.',
    instructions: ['Contact the coordination desk.'],
  }), h(), [shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'none');
  assert.equal(rec.destination, null);
  assert.equal(rec.reserved, false);
  assert.equal(rec.guidance.reason, 'A destination was expected but is missing from this plan.');
});

test('a plan-only open shelter keeps availability unknown instead of reporting full', () => {
  const rec = recommendationFromPlan(plan('Z', [], { placement_status: 'confirmed' }), h(), [shelter('A', true, true)].map(shelterFromApi));
  assert.equal(rec.status, 'recommended');
  assert.equal(rec.destination?.shelter.id, 'Z');
  assert.equal(rec.destination?.shelter.spaces, null);
  assert.equal(rec.destination?.spacesOk, null);
  assert.ok(rec.destination?.unresolved.includes('Available space not reported'));
  assert.ok(!rec.destination?.blockers.includes('Reported full'));
  assert.equal(availabilityReport(rec.destination!, 0), null);
  assert.ok(rec.alternatives.some((a) => a.assessment.shelter.id === 'A'));
});

test('a plan-only full shelter still reports zero spaces and can show timing', () => {
  const base = plan('Z');
  const rec = recommendationFromPlan(plan('Z', [], { shelter: { ...base.shelter!, status: 'full' } }), h(), []);
  assert.equal(rec.destination?.shelter.spaces, 0);
  assert.ok(rec.destination?.blockers.includes('Reported full'));
  const report = availabilityReport(rec.destination!, rec.destination!.shelter.spacesReportedAt + 10);
  assert.deepEqual(report, { at: rec.destination!.shelter.spacesReportedAt, stale: false });
  assert.equal(availabilityReport(rec.destination!, rec.destination!.shelter.spacesReportedAt + 61)?.stale, true);
});

test('describeChange explains a new destination and new unknowns', () => {
  const list = [shelter('A', true, true), shelter('D', true, true)].map(shelterFromApi);
  const before = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed' }), h(), list);
  const after = recommendationFromPlan(plan('D', [], { placement_status: 'confirmed' }), { ...h(), poweredEquipment: 'unknown' }, list);
  const lines = describeChange(before, after);
  assert.ok(lines.some((l) => l.includes('changed from Shelter A to Shelter D')));
  assert.ok(lines.some((l) => l.startsWith('Not yet known')));
  assert.deepEqual(describeChange(before, before), []);
});

test('describeChange keeps calling a warned shelter the assigned shelter', () => {
  const list = [shelter('A', true, true)].map(shelterFromApi);
  const before = recommendationFromPlan(plan('A', [], { placement_status: 'confirmed' }), h(), list);
  const after = recommendationFromPlan(plan('A', [{ code: 'shelter_needs_mismatch', severity: 'critical', message: 'Needs warning' }], { placement_status: 'confirmed' }), h(), list);
  const lines = describeChange(before, after);
  assert.ok(lines.some((l) => l.includes('Shelter A is still your assigned shelter')));
  assert.ok(!lines.some((l) => /possible option|did not select|not chosen/i.test(l)));
});

test('describeChange uses natural singular/plural and unknown wording for space counts', () => {
  const household = { ...h(), adults: 1, children: 0, pets: false };
  const recWith = (available: number | null) => recommendationFromPlan(
    plan('A', [], { placement_status: 'confirmed' }),
    household,
    available === null ? [] : [shelterFromApi(shelter('A', true, true, available))],
  );
  const one = describeChange(recWith(2), recWith(1));
  assert.ok(one.some((line) => line.includes('now reports 1 space available (was 2 spaces)')));
  assert.ok(!one.some((line) => line.includes('1 spaces')));
  const full = describeChange(recWith(2), recWith(0));
  assert.ok(full.some((line) => line.includes('now reports no spaces available (was 2 spaces)')));
  const unreported = describeChange(recWith(0), recWith(null));
  assert.ok(unreported.some((line) => line.includes('no longer reports available spaces (was no spaces)')));
  assert.ok(!unreported.some((line) => line.includes('undefined') || line.includes('null')));
});

test('a possible need the shelter lacks is unresolved instead of being dropped', () => {
  const household: ReturnType<typeof h> = {
    ...h(), structured: true, pets: false, petCount: null, mobility: 'independent',
    stepFreeAccess: false, equipmentPower: false, refrigeration: false, pickupRequired: false,
    poweredEquipment: 'no', transportHelp: 'no',
  };
  const withNoPets = shelterFromApi({
    ...shelter('P', true, true, 10),
    capacity: { total_people: 100, available_people: 10, pet_spaces: 0 },
  });
  const rec = recommendationFromPlan(plan('P', [], { placement_status: 'confirmed' }), household, [withNoPets]);
  const destination = rec.destination!;
  assert.deepEqual(destination.blockers, []);
  assert.ok(destination.unresolved.some((item) => item.includes('Pets not accepted') && item.includes('may matter')));
  assert.equal(destination.verified, false);
});

test('updates become broadcasts and the newest critical one is the instruction', () => {
  const updates = [
    { id: 'u1', disaster_id: 'dis_1', title: 'Evacuate', message: 'Go now', severity: 'critical' as const, published_at: '2026-11-08T09:00:00Z' },
    { id: 'u2', disaster_id: 'dis_1', title: 'Water', message: 'Boil', severity: 'info' as const, published_at: '2026-11-08T12:00:00Z' },
  ];
  assert.deepEqual(broadcastsFromUpdates(updates).map((b) => b.id), ['u2', 'u1']);
  const instruction = instructionFromUpdates(updates);
  assert.equal(instruction?.headline, 'Evacuate');
  assert.equal(instruction?.level, 'mandatory');
  assert.equal(instructionFromUpdates([updates[1]!]), null);
});

test('checklist follows the household profile and gives no medical treatment advice', () => {
  const ids = preparationSteps(h()).map((s) => s.id);
  assert.deepEqual(ids, ['medication', 'mobility', 'pets', 'children', 'transport', 'documents']);
  const minimal = preparationSteps({ ...h(), pets: false, children: 0, wheelchairEntrance: 'no', vehicle: 'no' });
  assert.deepEqual(minimal.map((s) => s.id), ['medication', 'transport', 'documents']);
  assert.ok(!preparationSteps(h()).some((s) => /dose|take \d|treat/i.test(`${s.title} ${s.detail ?? ''}`)));
});

test('local times format as HH:MM in the device time zone', () => {
  const d = new Date(2026, 10, 8, 9, 5);
  assert.equal(clock(localMinute(d)), '09:05');
});

const active = { phase: 'active' as const, started_at: '2026-11-08T10:00:00Z' };
const peace = { phase: 'peace' as const, started_at: null };

test('returning to peace clears every completed item, including saved items from a prior app session', () => {
  const checked = preparationSteps(h()).map((step) => step.id);
  const saved = JSON.parse(JSON.stringify({ checked, hurricane: active }));
  assert.deepEqual(checklistAfterSync(saved.checked, saved.hurricane, peace), []);
  assert.deepEqual(checklistAfterSync(checked, undefined, peace), []);
});

test('routine polling and reopening in the same phase preserve new checklist progress', () => {
  const checked = ['medication', 'documents'];
  assert.deepEqual(checklistAfterSync(checked, active, active), checked);
  assert.deepEqual(checklistAfterSync(checked, peace, peace), checked);
  assert.deepEqual(checklistAfterSync(checked, peace, active), checked);
  assert.deepEqual(checklistAfterSync(checked, undefined, active), checked);
});

test('a reset and new hurricane while the app was closed clears the old checklist', () => {
  assert.deepEqual(checklistAfterSync(['medication'], active, { ...active, started_at: '2026-11-09T10:00:00Z' }), []);
});
