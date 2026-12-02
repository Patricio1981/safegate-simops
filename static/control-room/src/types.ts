export type HazardClass =
  | 'HOT_WORK'
  | 'FLAMMABLE_LINE'
  | 'CONFINED_SPACE'
  | 'ELECTRICAL_LOTO'
  | 'OVERHEAD_CRANE'
  | 'PRESSURE_NDT';

export type SimopsStatus = 'CLEAR' | 'RESTRICTED' | 'PROHIBITED' | 'INVALID';

export type PermitDecision = 'CLEAR' | 'RESTRICTED' | 'PROHIBITED' | 'INCOMPLETE';

export type PermitLifecycleStatus = 'DRAFT' | 'PENDING' | 'ISSUED' | 'CANCELLED' | 'EXPIRED';

export type ZoneRelation =
  | 'SAME_ZONE'
  | 'ADJACENT_ZONE'
  | 'VERTICAL_ABOVE'
  | 'VERTICAL_BELOW'
  | 'NONE';

export interface ValidationError {
  code: 'INVALID_ZONE' | 'INVALID_TIME_WINDOW' | 'MISSING_HAZARDS' | 'INVALID_HAZARD';
  field: string;
  message: string;
}

export interface ZoneNode {
  id: string;
  name: string;
  level: 'GROUND' | 'ELEVATED' | 'ROOF' | 'ISOLATED';
  adjacentZones: string[];
  zonesBelow: string[];
  zonesAbove: string[];
}

export type FacilityPresetId = 'ENERGY_PLANT' | 'DATA_CENTER';

export interface FacilityConfig {
  id: string;
  name: string;
  defaultBufferMinutes: number;
  zones: ZoneNode[];
}

export interface ProjectFacilitySettings {
  projectKey: string;
  presetId: FacilityPresetId;
  bufferMinutes: number;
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
  supervisorName?: string;
  issuedBy?: string;
  mitigationNotes?: string;
  assignee?: string;
  team?: string;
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
}

export interface ActiveBriefingConflict {
  permitA: string;
  permitB: string;
  severity: 'RESTRICTED' | 'PROHIBITED';
  relation: Exclude<ZoneRelation, 'NONE'>;
  reason: string;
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
  activeConflicts: ActiveBriefingConflict[];
}

export interface GovernanceAlert {
  issueKey: string;
  jiraStatusName: string;
  permitStatus: PermitLifecycleStatus;
  simopsStatus: SimopsStatus;
  message: string;
}

export interface ControlRoomKpis {
  activePermits: number;
  issuedPermits: number;
  prohibitedCollisions: number;
  restrictedGates: number;
  expiringSoon: number;
  governanceAlerts: number;
}

export interface ControlRoomState {
  projectKey: string;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  permits: PermitRecord[];
  unmappedPermits?: PermitRecord[];
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  governanceAlerts: GovernanceAlert[];
  kpis: ControlRoomKpis;
}

export interface SeedDemoResult {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  realIssueKeys?: string[];
  usedRealJiraIssues: boolean;
  controlRoom: ControlRoomState;
}
