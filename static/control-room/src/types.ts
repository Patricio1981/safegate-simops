import type {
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
  ZoneNode,
  ZoneRelation,
} from '../../../src/core/types';

export type {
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