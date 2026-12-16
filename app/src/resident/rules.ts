// Plain-language checks of a household's needs against a shelter. No scores: hard blockers exclude a
// site, and anything that could not be confirmed is listed. The backend plan chooses the destination;
// these rules explain it and the other shelters.
import type { Household, PlacementStatus, Recommendation, Requirement, RequirementCheck, Shelter, ShelterAssessment } from './types';

/** Shelter data older than this (minutes) is shown as possibly out of date. */
export const STALE_AFTER_MINUTES = 60;

const LABELS: Record<Requirement, { needed: string; met: string; unmet: string; unknown: string }> = {
  wheelchairEntrance: {
    needed: 'Wheelchair-accessible entrance required',
    met: 'Wheelchair-accessible entrance confirmed',
    unmet: 'Entrance is not wheelchair accessible',
    unknown: 'Wheelchair access not confirmed',
  },
  pets: {
    needed: 'Space for pets',
    met: 'Pets accepted',
    unmet: 'Pets not accepted',
    unknown: 'Pet policy not confirmed',
  },
  children: {
    needed: 'Families with children',
    met: 'Families with children accepted',
    unmet: 'Not set up for children',
    unknown: 'Child facilities not confirmed',
  },
  poweredEquipment: {
    needed: 'Power for essential equipment',
    met: 'Backup power for essential equipment confirmed',
    unmet: 'No backup power for essential equipment',
    unknown: 'Backup power not confirmed',
  },
  refrigeration: {
    needed: 'Refrigerated storage',
    met: 'Refrigerated storage confirmed',
    unmet: 'No refrigerated storage',
    unknown: 'Refrigerated storage not confirmed',
  },
};

/** Requirements this household has, with "possibly" for answers of "Not sure". */
export function householdNeeds(h: Household): { requirement: Requirement; need: 'required' | 'possibly' }[] {
  const out: { requirement: Requirement; need: 'required' | 'possibly' }[] = [];
  // The backend treats any accessibility note as requiring a wheelchair-accessible shelter.
  const noteNeedsWheelchair = h.wheelchairEntrance !== 'no';
  if (h.structured) {
    // Notes still count in structured mode; ignoring them would disagree with the allocator.
    if (h.mobility === 'wheelchair' || h.stepFreeAccess === true || noteNeedsWheelchair) out.push({ requirement: 'wheelchairEntrance', need: 'required' });
    else if (h.stepFreeAccess === null) out.push({ requirement: 'wheelchairEntrance', need: 'possibly' });
    if (h.petCount !== null ? h.petCount > 0 : h.pets) out.push({ requirement: 'pets', need: 'required' });
    else if (h.petCount === null) out.push({ requirement: 'pets', need: 'possibly' });
    if (h.equipmentPower === true) out.push({ requirement: 'poweredEquipment', need: 'required' });
    else if (h.equipmentPower === null) out.push({ requirement: 'poweredEquipment', need: 'possibly' });
    if (h.refrigeration === true) out.push({ requirement: 'refrigeration', need: 'required' });
    else if (h.refrigeration === null) out.push({ requirement: 'refrigeration', need: 'possibly' });
  } else {
    if (noteNeedsWheelchair) out.push({ requirement: 'wheelchairEntrance', need: 'required' });
    if (h.pets) out.push({ requirement: 'pets', need: 'required' });
    if (h.poweredEquipment === 'yes') out.push({ requirement: 'poweredEquipment', need: 'required' });
    if (h.poweredEquipment === 'unknown') out.push({ requirement: 'poweredEquipment', need: 'possibly' });
  }
  if (h.children > 0) out.push({ requirement: 'children', need: 'required' });
  return out;
}

export function householdSize(h: Household) {
  return h.adults + h.children;
}

/** Availability timing is only meaningful when a space count was actually reported. */
export function availabilityReport(assessment: ShelterAssessment, now: number) {
  if (assessment.spaceReserved || assessment.shelter.spaces === null) return null;
  const at = assessment.shelter.spacesReportedAt;
  return { at, stale: now - at > STALE_AFTER_MINUTES };
}

/** Household-side answers of "Not sure" that affect which shelters fit. */
export function householdUnknowns(h: Household): string[] {
  if (h.structured) {
    const out: string[] = [];
    if (h.wheelchairEntrance === 'unknown') out.push('Whether anyone needs a wheelchair-accessible entrance');
    if (h.stepFreeAccess === null && h.mobility !== 'wheelchair') out.push('Whether anyone needs step-free access');
    if (h.equipmentPower === null) out.push('Whether anyone needs power for essential equipment');
    if (h.refrigeration === null) out.push('Whether refrigerated storage is needed');
    if (h.petCount === null) out.push('How many pets are coming');
    if (h.pickupRequired === null) out.push('Whether pickup assistance is needed');
    return out;
  }
  const out: string[] = [];
  if (h.wheelchairEntrance === 'unknown') out.push('Whether anyone needs a wheelchair-accessible entrance');
  if (h.poweredEquipment === 'unknown') out.push('Whether anyone needs power for essential equipment');
  return out;
}

export function assess(h: Household, shelter: Shelter, options: { spaceReserved?: boolean } = {}): ShelterAssessment {
  const checks: RequirementCheck[] = householdNeeds(h).map(({ requirement, need }) => {
    const capability = shelter.capabilities[requirement];
    const words = LABELS[requirement];
    const label = capability.state === 'confirmed' ? words.met : capability.state === 'not_available' ? words.unmet : words.unknown;
    return { requirement, need, state: capability.state, label, detail: capability.detail };
  });

  const blockers: string[] = [];
  const unresolved: string[] = [];
  for (const check of checks) {
    if (check.state === 'not_available') {
      if (check.need === 'required') blockers.push(check.label);
      // A possible need the shelter cannot meet is unresolved, never silently dropped.
      else unresolved.push(`${check.label} (this may matter for your household)`);
    } else if (check.state === 'unknown') unresolved.push(check.label);
  }
  if (shelter.status !== 'open') blockers.push('Shelter is closed');

  let spacesOk: boolean | null = null;
  if (options.spaceReserved) {
    spacesOk = true;
  } else if (shelter.spaces === null) unresolved.push('Available space not reported');
  else {
    spacesOk = shelter.spaces >= householdSize(h);
    if (!spacesOk) blockers.push(shelter.spaces === 0 ? 'Reported full' : `Only ${shelter.spaces} spaces reported`);
  }

  const eligible = blockers.length === 0;
  return {
    shelter, checks, spacesOk,
    ...(options.spaceReserved ? { spaceReserved: true } : {}),
    blockers, unresolved, eligible, verified: eligible && unresolved.length === 0,
  };
}

export interface PlacementDescription {
  /** What the plan says about the placement itself, never about the fit of this shelter. */
  label: string;
  tone: 'confirmed' | 'attention' | 'critical' | 'neutral';
  /** What still has to happen before the household treats this as settled. */
  explanation: string;
  /** The reservation statement. Unresolved cases never claim a confirmed space. */
  space: string;
}

/** Describe the plan's placement status without turning an unresolved case into a confirmation. */
export function describePlacement(placement: PlacementStatus | null, reserved: boolean, confirmedFit: boolean): PlacementDescription {
  if (placement === 'confirmed' && confirmedFit) {
    return {
      label: 'Placement confirmed by the coordination plan.',
      tone: 'confirmed',
      explanation: '',
      space: reserved ? 'Space counted for you in the coordinators’ plan.' : 'No separate space count was reported.',
    };
  }
  if (placement === 'confirmed') {
    return {
      label: 'Placement confirmed, but the fit is not confirmed.',
      tone: 'attention',
      explanation: 'The plan reports the shelter placement as confirmed, but a warning or unmet need is still unresolved. Confirm support before you travel.',
      space: reserved ? 'A space was counted in the plan, but it is not a confirmed reservation while the warning is unresolved.' : 'No space is reserved.',
    };
  }
  if (placement === 'provisional') {
    return {
      label: 'Provisional placement · not confirmed',
      tone: 'attention',
      explanation: 'The coordination plan assigned this shelter provisionally. It is not a confirmed placement yet; confirm support and space before you travel.',
      space: reserved ? 'A space was counted in the plan, but this provisional placement is not a confirmed reservation.' : 'Placement not confirmed. No space is reserved.',
    };
  }
  if (placement === 'requires_intervention') {
    return {
      label: 'Requires intervention before travel',
      tone: 'critical',
      explanation: 'The coordination plan assigned this shelter but flagged unresolved needs. Contact the coordination desk before you travel.',
      space: reserved ? 'A space was counted in the plan, but this placement requires intervention and is not a confirmed reservation.' : 'Placement not confirmed. No space is reserved.',
    };
  }
  return {
    label: 'Placement status not reported · not confirmed',
    tone: 'attention',
    explanation: 'This plan does not report whether the placement is confirmed. Treat the shelter as assigned, not confirmed, and confirm support before you travel.',
    space: reserved ? 'A space was counted in the plan, but the placement status is not reported, so it is not a confirmed reservation.' : 'Placement not confirmed. No space is reserved.',
  };
}

/** Why a shelter was not the destination, in one sentence. */
export function whyNot(alt: ShelterAssessment): string {
  if (alt.blockers.length) return alt.blockers.join('. ') + '.';
  const softUnmet = alt.checks.filter((c) => c.need === 'possibly' && c.state === 'not_available');
  if (softUnmet.length) return `${softUnmet.map((c) => c.label).join('. ')}. This may matter for your household.`;
  if (alt.unresolved.length) return `Could not confirm: ${alt.unresolved.join(', ').toLowerCase()}.`;
  return 'Not chosen by the coordinators’ allocation plan.';
}

/** Plain-language differences between two recommendations, for the "What changed" notice. */
export function describeChange(before: Recommendation | null, after: Recommendation): string[] {
  if (!before) return [];
  const lines: string[] = [];
  const b = before.destination;
  const a = after.destination;
  const sameDestination = b?.shelter.id === a?.shelter.id;
  if (!sameDestination) {
    if (a && b) {
      lines.push(after.status === 'recommended'
        ? `Recommended destination changed from ${b.shelter.name} to ${a.shelter.name}.`
        : `${b.shelter.name} can no longer be recommended. ${a.shelter.name} is now the assigned shelter, but its fit is not fully confirmed.`);
    } else if (a) {
      lines.push(after.status === 'recommended'
        ? `${a.shelter.name} is now the recommended destination.`
        : `${a.shelter.name} is now the assigned shelter, but its fit is not fully confirmed.`);
    } else if (b) lines.push(`${b.shelter.name} can no longer be recommended.`);
  } else if (a && b && a.shelter.spaces !== b.shelter.spaces) {
    const beforeSpaces = b.shelter.spaces === null ? 'not reported'
      : b.shelter.spaces === 0 ? 'no spaces'
      : `${b.shelter.spaces} ${b.shelter.spaces === 1 ? 'space' : 'spaces'}`;
    if (a.shelter.spaces === null) {
      lines.push(`${a.shelter.name} no longer reports available spaces (was ${beforeSpaces}).`);
    } else {
      const nowSpaces = a.shelter.spaces === 0 ? 'no spaces available'
        : `${a.shelter.spaces} ${a.shelter.spaces === 1 ? 'space' : 'spaces'} available`;
      lines.push(`${a.shelter.name} now reports ${nowSpaces} (was ${beforeSpaces}).`);
    }
  }
  if (before.status !== after.status && sameDestination) {
    if (after.placement === 'provisional') lines.push(after.destination
      ? `${after.destination.shelter.name} is assigned provisionally; the placement is not confirmed.`
      : 'No destination can be fully confirmed for your household right now.');
    else if (after.placement === 'requires_intervention') lines.push(`${after.destination?.shelter.name ?? 'The assigned shelter'} needs intervention before it can be confirmed.`);
    else if (after.status === 'unverified') lines.push(after.destination
      ? `${after.destination.shelter.name} is still your assigned shelter, but a plan warning means its fit is not fully confirmed.`
      : 'No destination can be fully confirmed for your household right now.');
    if (after.status === 'none') lines.push('No suitable destination is currently available.');
    if (after.status === 'recommended' && before.status !== 'recommended') lines.push('A destination that meets your listed requirements is available.');
  }
  for (const u of after.householdUnknowns.filter((x) => !before.householdUnknowns.includes(x))) lines.push(`Not yet known: ${u.toLowerCase()}.`);
  return lines;
}
