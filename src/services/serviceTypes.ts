import type {
  BuiltInFacilityPresetId,
  FacilityConfig,
  FacilityPresetId,
  HazardClass,
  PermitEvaluationResult,
  PermitRecord,
  SafeWindowSlot,
  SiteSafetyBriefing,
} from '../core';
import type { JiraIssueSnapshot, JiraSyncAdapter, JiraSyncResult } from './jiraSync';
import type { ProjectFacilitySettings, StorageAdapter } from './storage';

export interface ServiceDeps {
  storage?: StorageAdapter;
  jira?: JiraSyncAdapter;
  now?: () => Date;
}

export interface PermitDraftSuggestion {
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team: string;
  reason: string;
}

export interface FourEyesStatus {
  isSelfRequester: boolean;
  isScopeEditor?: boolean;
  isFourEyesBlocked?: boolean;
  projectAdminOverrideEnabled?: boolean;
  canAdminSelfApprove: boolean;
  requestedBy?: string;
  requestedByDisplayName?: string;
  lastScopeEditedBy?: string;
  lastScopeEditedByDisplayName?: string;
}

export interface IssuePermitState {
  issueKey: string;
  projectKey: string;
  isConfigured: boolean;
  permit: PermitRecord | null;
  suggestedDraft: PermitDraftSuggestion;
  evaluation: PermitEvaluationResult | null;
  safeWindows: SafeWindowSlot[];
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  jiraIssue: JiraIssueSnapshot | null;
  governanceWarning: string | null;
  fourEyes?: FourEyesStatus;
  totalProjectPermits: number;
  lastSync?: JiraSyncResult;
}

export interface SavePermitParamsInput {
  issueKey: string;
  projectKey: string;
  title?: string;
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team?: string;
  completedChecklistIds?: string[];
  supervisorSignOff?: boolean;
  supervisorName?: string;
  mitigationNotes?: string;
  actorAccountId?: string;
}

export interface ApprovePermitInput {
  issueKey: string;
  projectKey: string;
  completedChecklistIds: string[];
  supervisorSignOff?: boolean;
  supervisorName?: string;
  mitigationNotes?: string;
  actorName?: string;
  actorAccountId?: string;
  allowSelfApprovalOverride?: boolean;
}

export interface ApplySafeWindowInput {
  issueKey: string;
  projectKey: string;
  startTime: string;
  endTime: string;
  actorName?: string;
  actorAccountId?: string;
  requireClearOnly?: boolean;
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
  unmappedPermits: PermitRecord[];
  topologyUpdateWarning?: string;
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  governanceAlerts: Array<{
    issueKey: string;
    jiraStatusName: string;
    permitStatus: PermitRecord['status'];
    simopsStatus: PermitEvaluationResult['simopsStatus'];
    message: string;
  }>;
  kpis: {
    activePermits: number;
    issuedPermits: number;
    prohibitedCollisions: number;
    restrictedGates: number;
    expiringSoon: number;
    governanceAlerts: number;
  };
}

export interface SeedDemoResult {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  realIssueKeys: string[];
  usedRealJiraIssues: boolean;
  controlRoom: ControlRoomState;
}