export const HAZARD_CLASSES = [
  'HOT_WORK',
  'FLAMMABLE_LINE',
  'CONFINED_SPACE',
  'ELECTRICAL_LOTO',
  'OVERHEAD_CRANE',
  'PRESSURE_NDT',
] as const;

export type HazardClass = (typeof HAZARD_CLASSES)[number];

export type SimopsCompatibility = 'ALLOWED' | 'RESTRICTED' | 'PROHIBITED';

export type SimopsStatus = 'CLEAR' | 'RESTRICTED' | 'PROHIBITED' | 'INVALID';

export type PermitDecision = 'CLEAR' | 'RESTRICTED' | 'PROHIBITED' | 'INCOMPLETE';

export type PermitLifecycleStatus = 'DRAFT' | 'PENDING' | 'ISSUED' | 'CANCELLED' | 'EXPIRED';

export type ZoneRelation =
  | 'SAME_ZONE'
  | 'ADJACENT_ZONE'
  | 'VERTICAL_ABOVE'
  | 'VERTICAL_BELOW'
  | 'NONE';

export type ValidationErrorCode =
  | 'INVALID_ZONE'
  | 'INVALID_TIME_WINDOW'
  | 'MISSING_HAZARDS'
  | 'INVALID_HAZARD'
  | 'UNMAPPED_NEIGHBOR_ZONE'
  | 'CORRUPT_NEIGHBOR_PERMIT';

export interface ValidationError {
  code: ValidationErrorCode;
  field: string;
  message: string;
}

export interface ZoneHazardRestriction {
  hazard: HazardClass;
  severity: 'RESTRICTED' | 'PROHIBITED';
  reason: string;
}

export interface ZoneNode {
  id: string;
  name: string;
  level: 'GROUND' | 'ELEVATED' | 'ROOF' | 'ISOLATED';
  adjacentZones: string[];
  zonesBelow: string[];
  zonesAbove: string[];
  intrinsicRestrictions?: ZoneHazardRestriction[];
}

export type BuiltInFacilityPresetId = 'ENERGY_PLANT' | 'DATA_CENTER';

export type FacilityPresetId = BuiltInFacilityPresetId | 'CUSTOM';

export interface FacilityConfig {
  id: string;
  name: string;
  defaultBufferMinutes: number;
  zones: ZoneNode[];
}

export interface CustomFacilityDocument {
  version: number;
  updatedAt: string;
  clonedFromPresetId: BuiltInFacilityPresetId;
  facility: FacilityConfig;
}

export type StartWindowPolicy = 'FLEXIBLE' | 'STRICT_15M' | 'STRICT_30M';

export interface ProjectFacilitySettings {
  projectKey: string;
  presetId: FacilityPresetId;
  bufferMinutes: number;
  /** Project overrides of the US reference parameter profile (stricter only, see parameterProfile.ts). */
  parameterOverrides?: Partial<Record<string, number>>;
  allowSingleUserAdminOverride?: boolean;
  startWindowPolicy?: StartWindowPolicy;
  /**
   * F-04 (v3.9.0): when true (the default), the workflow validator blocks a guarded transition
   * on a ticket that has no SafeGate permit. Turning it off needs an audited justification.
   */
  permitRequired?: boolean;
  updatedAt: string;
}

export interface ChecklistItem {
  id: string;
  hazard: HazardClass;
  label: string;
  mandatory: true;
}

export interface PermitRecord {
  id: string;
  issueKey: string;
  title: string;
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  status: PermitLifecycleStatus;
  completedChecklistIds: string[];
  supervisorSignOff?: boolean;
  /** Display name of the Shift Supervisor. Set only by the supervisor's own sign-off (v3.9.0). */
  supervisorName?: string;
  /**
   * F-08 (v3.9.0): the Jira user who signed off as Shift Supervisor in their own session.
   * RESTRICTED permits need it; a typed name is not enough.
   */
  supervisorAccountId?: string;
  supervisorSignedAt?: string;
  /** The supervisor signed under the Project Admin single-user override (audited). */
  supervisorSelfOverride?: boolean;
  requestedBy?: string;
  requestedByAccountId?: string;
  requestedByDisplayName?: string;
  lastScopeEditedByAccountId?: string;
  lastScopeEditedByDisplayName?: string;
  scopeEditorAccountIds?: string[];
  issuedBy?: string;
  isDemo?: boolean;
  mitigationNotes?: string;
  assignee?: string;
  team?: string;
  /** Set when an ISSUED permit was revoked back to PENDING; cleared when issued again. */
  revokedAt?: string;
  /**
   * v3.9.0: when SafeGate first saw work under way on this permit (the workflow validator let the
   * ticket move to In Progress, or the ticket was In Progress while the permit was ISSUED). Work
   * can start before the window under the Flexible start policy, so "started" is the earlier of
   * this and the window start. Cleared when the scope changes (allowed only before any start).
   */
  workStartedAt?: string;
  /** When the scope was last saved from the panel, and the checklist-reset notice that save produced. */
  lastSavedAt?: string;
  lastSaveResetNotice?: string;
  /** Atmospheric tests recorded for this permit (most recent last). Cleared when the scope changes. */
  gasReadings?: GasReadingRecord[];
  /** Isolation / LOTO reference: lockbox ID, isolation certificate or tag numbers. */
  isolationReference?: string;
  /** Why a CANCELLED permit was closed: normal hand-back after work, or revoked/cancelled. */
  closeReason?: 'COMPLETED' | 'REVOKED';
  closedAt?: string;
  closedByDisplayName?: string;
  closeNote?: string;
  /**
   * Four-Eyes hand-off (v3.8.0, T23): the second Jira user asked to issue this permit. Shown with
   * the Jira User component (name, never the raw accountId). Cleared when the scope changes.
   */
  issuingAuthorityRequest?: {
    accountId: string;
    requestedAt: string;
    requestedByDisplayName?: string;
  };
}

export interface GasReadingRecord {
  id: string;
  takenAt: string;
  o2Pct: number;
  lelPct: number;
  h2sPpm: number;
  coPpm: number;
  detectorId: string;
  testerName: string;
  recordedAt: string;
  recordedByDisplayName?: string;
}

export interface ConflictDetail {
  conflictingPermitId: string;
  conflictingIssueKey: string;
  conflictingTitle: string;
  conflictingZoneId: string;
  severity: 'RESTRICTED' | 'PROHIBITED';
  relation: Exclude<ZoneRelation, 'NONE'>;
  candidateHazard: HazardClass;
  existingHazard: HazardClass;
  reason: string;
  overlapStart: string;
  overlapEnd: string;
  source?: 'PAIRWISE' | 'INTRINSIC_ZONE' | 'INTRA_PERMIT' | 'FIRE_WATCH_TAIL';
}

export interface PermitEvaluationOptions {
  bufferMinutes?: number;
}

export interface PermitEvaluationResult {
  permitId: string;
  issueKey: string;
  decision: PermitDecision;
  simopsStatus: SimopsStatus;
  canApprove: boolean;
  conflicts: ConflictDetail[];
  validationErrors: ValidationError[];
  requiredChecklist: ChecklistItem[];
  missingChecklistIds: string[];
  requiresSupervisorSignOff: boolean;
  blockReasons: string[];
  bufferMinutesApplied: number;
  /**
   * F-13 (v3.9.0): overlaps with other unapproved PENDING requests. They do not change the
   * verdict; whichever request is issued first blocks the other.
   */
  advisories?: ConflictDetail[];
}

export interface SafeWindowRequest {
  zoneId: string;
  hazards: HazardClass[];
  durationMinutes: number;
  earliestStart: string;
  searchHorizonHours?: number;
  bufferMinutes?: number;
  allowRestricted?: boolean;
  maxSuggestions?: number;
  excludePermitId?: string;
}

export interface SafeWindowSlot {
  startTime: string;
  endTime: string;
  durationMinutes: number;
  simopsStatus: 'CLEAR' | 'RESTRICTED';
}

export interface SiteSafetyBriefing {
  facilityId: string;
  facilityName: string;
  generatedAt: string;
  activePermitsCount: number;
  prohibitedPairsCount: number;
  restrictedPairsCount: number;
  expiringWithinTwoHours: PermitRecord[];
  overduePermits: PermitRecord[];
  redZones: string[];
  activeConflicts: Array<{
    permitA: string;
    permitB: string;
    severity: 'RESTRICTED' | 'PROHIBITED';
    relation: Exclude<ZoneRelation, 'NONE'>;
    reason: string;
  }>;
}
