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
  ValidationError,
  ZoneHazardRestriction,
  ZoneNode,
  ZoneRelation,
} from '../../../src/core/types';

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
  ValidationError,
  ZoneHazardRestriction,
  ZoneNode,
  ZoneRelation,
};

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
  canAdministerProject?: boolean;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  customFacilityVersion?: number;
  customFacilityClonedFrom?: BuiltInFacilityPresetId;
  hasCustomFacility?: boolean;
  referencedZoneIds?: string[];
  activeZoneIds?: string[];
  presets?: Record<BuiltInFacilityPresetId, FacilityConfig>;
  permits: PermitRecord[];
  unmappedPermits?: PermitRecord[];
  topologyUpdateWarning?: string;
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