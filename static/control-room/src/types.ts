import type {
  BuiltInFacilityPresetId,
  ConflictDetail,
  FacilityConfig,
  FacilityPresetId,
  HazardClass,
  PermitDecision,
  PermitEvaluationResult,
  PermitLifecycleStatus,
  PermitRecord,
  ProjectFacilitySettings,
  SimopsStatus,
  SiteSafetyBriefing,
  StartWindowPolicy,
  ValidationError,
  ZoneHazardRestriction,
  ZoneNode,
  ZoneRelation,
} from '../../../src/core/types';
import type { ResolvedProfile } from '../../../src/core/parameterProfile';

export type {
  BuiltInFacilityPresetId,
  ConflictDetail,
  FacilityConfig,
  FacilityPresetId,
  HazardClass,
  PermitDecision,
  PermitEvaluationResult,
  PermitLifecycleStatus,
  PermitRecord,
  ProjectFacilitySettings,
  SimopsStatus,
  SiteSafetyBriefing,
  StartWindowPolicy,
  ValidationError,
  ZoneHazardRestriction,
  ZoneNode,
  ZoneRelation,
};

export interface EmergencyStopState {
  active: boolean;
  reason: string;
  triggeredAt: string;
  triggeredByDisplayName: string;
  revokedIssueKeys: string[];
  acknowledgedAt?: string;
  acknowledgedByDisplayName?: string;
  allClearNote?: string;
}

export interface PublicConfigAuditEntry {
  timestamp: string;
  actorDisplayName: string;
  eventType?:
    | 'CONFIG_CHANGE'
    | 'EMERGENCY_STOP'
    | 'EMERGENCY_STOP_ACKNOWLEDGED'
    | 'SELF_APPROVAL_OVERRIDE_USED'
    | 'PARAMETER_CHANGE'
    | 'DEMO_SEED';
  previousPresetId: FacilityPresetId;
  nextPresetId: FacilityPresetId;
  previousBufferMinutes: number;
  nextBufferMinutes: number;
  previousAllowSingleUserAdminOverride?: boolean;
  nextAllowSingleUserAdminOverride?: boolean;
  previousStartWindowPolicy?: StartWindowPolicy;
  nextStartWindowPolicy?: StartWindowPolicy;
  previousPermitRequired?: boolean;
  nextPermitRequired?: boolean;
  overrideReason?: string;
  topologyVersion?: number;
  zonesChanged?: string[];
  removedRestrictions?: string[];
  emergencyStopReason?: string;
  revokedIssueKeys?: string[];
  parameterId?: string;
  previousValue?: number;
  nextValue?: number;
  /** DEMO_SEED: issue keys created by the demo seeder and how many were seeded as ISSUED. */
  seededIssueKeys?: string[];
  seededIssuedCount?: number;
}

export type GovernanceAlertCategory =
  | 'NO_ISSUED_PERMIT'
  | 'EARLY_START'
  | 'REVOKED_IN_PROGRESS'
  | 'CLOSED_IN_PROGRESS'
  | 'WINDOW_ENDED_IN_PROGRESS';

export interface GovernanceAlert {
  issueKey: string;
  jiraStatusName: string;
  permitStatus: PermitLifecycleStatus;
  simopsStatus: SimopsStatus;
  category?: GovernanceAlertCategory;
  message: string;
}

export interface ControlRoomKpis {
  activePermits: number;
  issuedPermits: number;
  /** PENDING permits whose window has not ended (not yet authorized work). */
  pendingPermits: number;
  /** ISSUED permits whose window ended without hand-back and that are not already listed as a governance alert (work must stop / be closed out). */
  pendingHandBack: number;
  prohibitedCollisions: number;
  restrictedGates: number;
  expiringSoon: number;
  governanceAlerts: number;
}

export interface ControlRoomState {
  projectKey: string;
  canAdministerProject?: boolean;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  emergencyStop?: EmergencyStopState | null;
  /** What an Emergency Stop would revoke right now (all ISSUED permits in the project). */
  emergencyStopPreview?: { issuedTotal: number; issuedPastWindowEnd: number };
  customFacilityVersion?: number;
  customFacilityClonedFrom?: BuiltInFacilityPresetId;
  hasCustomFacility?: boolean;
  referencedZoneIds?: string[];
  activeZoneIds?: string[];
  presets?: Record<BuiltInFacilityPresetId, FacilityConfig>;
  configAudit?: PublicConfigAuditEntry[];
  auditRetentionLimit?: number;
  parameterProfile?: ResolvedProfile;
  permits: PermitRecord[];
  unmappedPermits?: PermitRecord[];
  topologyUpdateWarning?: string;
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  governanceAlerts: GovernanceAlert[];
  /** F-01 (v3.9.0): live permits whose latest valid atmospheric test is outside the limits. */
  atmosphereAlarms?: AtmosphereAlarm[];
  /** F-03 (v3.9.0): when the last Emergency Stop was triggered, active or not. */
  lastEmergencyStopAt?: string | null;
  kpis: ControlRoomKpis;
}

export interface AtmosphereAlarm {
  issueKey: string;
  zoneId: string;
  zoneName?: string;
  permitStatus: PermitLifecycleStatus;
  takenAt: string;
  summary: string;
}

export interface SeedDemoResult {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  realIssueKeys?: string[];
  usedRealJiraIssues: boolean;
  controlRoom: ControlRoomState;
}