// Resident app model. Kept separate from the UI so the rules and API mapping can be tested without React.

/** A household answer that may be unknown ("Not sure"). */
export type Answer = 'yes' | 'no' | 'unknown';

/** What a shelter has reported about one capability. */
export type CapabilityState = 'confirmed' | 'not_available' | 'unknown';

export type Requirement = 'wheelchairEntrance' | 'pets' | 'children' | 'poweredEquipment' | 'refrigeration';

/** The coordination plan's placement confidence, when the service reports it. */
export type PlacementStatus = 'confirmed' | 'provisional' | 'requires_intervention';

export interface Household {
  id: string;
  adults: number;
  children: number;
  pets: boolean;
  mobility: 'independent' | 'assisted' | 'wheelchair' | null;
  stepFreeAccess: boolean | null;
  equipmentPower: boolean | null;
  refrigeration: boolean | null;
  pickupRequired: boolean | null;
  petCount: number | null;
  /** True when the profile carries the structured requirement fields, even when they are explicitly unknown. */
  structured: boolean;
  wheelchairEntrance: Answer;
  poweredEquipment: Answer;
  vehicle: Answer;
  transportHelp: Answer;
  location: { label: string; lat: number; lng: number };
}

export interface Capability {
  state: CapabilityState;
  /** What exactly was reported, in plain language. */
  detail: string;
}

export interface Shelter {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  status: 'open' | 'closed';
  /** Spaces reported available, or null when not reported. */
  spaces: number | null;
  /** Local wall-clock minute (see `localMinute`) the shelter record was last updated. */
  spacesReportedAt: number;
  capabilities: Record<Requirement, Capability>;
}

export interface OfficialInstruction {
  id: string;
  level: 'mandatory' | 'advisory';
  headline: string;
  details: string;
  authority: string;
  issuedAt: number;
}

export interface Broadcast {
  id: string;
  title: string;
  body: string;
  authority: string;
  severity: 'critical' | 'attention' | 'info';
  at: number;
}

export type MessageState = 'sending' | 'sent' | 'failed';

export interface Message {
  id: string;
  body: string;
  at: number;
  state: MessageState;
  assistanceStatus?: 'received' | 'acknowledged' | 'resolved';
}

export interface SystemNotice {
  id: string;
  at: number;
  title: string;
  lines: string[];
}

/** One requirement checked against one shelter. */
export interface RequirementCheck {
  requirement: Requirement;
  /** required, or possibly (the household answered "Not sure"). */
  need: 'required' | 'possibly';
  state: CapabilityState;
  label: string;
  detail: string;
}

export interface ShelterAssessment {
  shelter: Shelter;
  checks: RequirementCheck[];
  spacesOk: boolean | null;
  /** True when the coordination plan already counted space for this household here. */
  spaceReserved?: boolean;
  /** Reasons the shelter cannot be used at all. */
  blockers: string[];
  /** Things that could not be confirmed. */
  unresolved: string[];
  eligible: boolean;
  verified: boolean;
}

/** A warning carried by the coordination plan. The message is shown verbatim. */
export interface PlanAlert {
  code: string;
  severity: 'warning' | 'critical';
  message: string;
}

/** Guidance from the coordination plan, kept separate from the app's fit checks. */
export interface PlanGuidance {
  /** Why the plan made this assignment, in the coordinators' words. */
  reason: string;
  /** Ordered actions the plan asks the household to take. */
  instructions: string[];
  /** Capacity or needs warnings attached to the assignment. */
  alerts: PlanAlert[];
}

export interface Recommendation {
  /** recommended: a confirmed fit. unverified: the plan's shelter has warnings, unconfirmed or unmet needs. none: no destination. */
  status: 'recommended' | 'unverified' | 'none';
  /** The plan's own placement confidence. Absent for older plans that do not report it. */
  placement: PlacementStatus | null;
  /** The shelter selected by the coordination plan. Set whenever the plan assigned one, including when unverified. */
  destination: ShelterAssessment | null;
  alternatives: { assessment: ShelterAssessment; whyNot: string }[];
  /** Household-side unknowns that affect the choice. */
  householdUnknowns: string[];
  /** The coordinators' plan counted space for this household. Still not a confirmed placement. */
  reserved: boolean;
  /** The plan's reason, instructions and alert messages, preserved for display. */
  guidance: PlanGuidance;
}
