import type {
  BuiltInFacilityPresetId,
  GasEvaluation,
  ResolvedProfile,
  FacilityConfig,
  FacilityPresetId,
  HazardClass,
  PermitEvaluationResult,
  PermitRecord,
  SafeWindowSlot,
  SiteSafetyBriefing,
  StartWindowPolicy,
} from '../core';
import type { GovernanceAlertCategory } from './governance';
import type { JiraIssueSnapshot, JiraSyncAdapter, JiraSyncResult } from './jiraSync';
import type { EmergencyStopState, ProjectFacilitySettings, StorageAdapter } from './storage';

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
  governanceWarningCategory?: GovernanceAlertCategory | null;
  checklistResetNotice?: string;
  /** Set for 60 s after a panel save, so the result message survives the Jira panel refresh. */
  recentSave?: { savedAt: string; checklistResetNotice?: string };
  fourEyes?: FourEyesStatus;
  /** Active project-wide Emergency Stop, if any. While set, no permit may be issued. */
  emergencyStop?: EmergencyStopState | null;
  totalProjectPermits: number;
  lastSync?: JiraSyncResult;
  /** Project parameter profile in force (US reference profile plus stricter project overrides). */
  parameterProfile?: ResolvedProfile;
  /** Atmospheric test status of this permit against the profile. */
  gasEvaluation?: GasEvaluation;
  /** True when issuing this permit needs an isolation / LOTO reference. */
  isolationRequired?: boolean;
  /** True when this panel load corrected stale SafeGate labels on the Jira issue (F-12). */
  labelsReconciledOnLoad?: boolean;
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
  isolationReference?: string;
  /** Scope the panel was showing when the user clicked Save; checks from a stale panel are ignored. */
  baseScope?: { zoneId: string; startTime: string; endTime: string; hazards: HazardClass[] };
  actorAccountId?: string;
}

export interface ApprovePermitInput {
  issueKey: string;
  projectKey: string;
  completedChecklistIds: string[];
  supervisorSignOff?: boolean;
  supervisorName?: string;
  mitigationNotes?: string;
  isolationReference?: string;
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

export interface ControlRoomState {
  projectKey: string;
  canAdministerProject?: boolean;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  emergencyStop?: EmergencyStopState | null;
  /** What an Emergency Stop would revoke right now (all ISSUED permits in the project). */
  emergencyStopPreview: { issuedTotal: number; issuedPastWindowEnd: number };
  customFacilityVersion?: number;
  customFacilityClonedFrom?: BuiltInFacilityPresetId;
  hasCustomFacility?: boolean;
  referencedZoneIds?: string[];
  activeZoneIds?: string[];
  presets?: Record<BuiltInFacilityPresetId, FacilityConfig>;
  configAudit?: PublicConfigAuditEntry[];
  /** How many configuration events SafeGate keeps per project. */
  auditRetentionLimit?: number;
  parameterProfile?: ResolvedProfile;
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
    category: GovernanceAlertCategory;
    message: string;
  }>;
  /**
   * F-01 (v3.9.0): active permits whose latest valid atmospheric test is outside the profile
   * limits. Shown as an alarm; an ISSUED permit in this list is revoked on record.
   */
  atmosphereAlarms: Array<{
    issueKey: string;
    zoneId: string;
    zoneName?: string;
    permitStatus: PermitRecord['status'];
    takenAt: string;
    summary: string;
  }>;
  /** F-03 (v3.9.0): when the last Emergency Stop was triggered (active or not), for refresh. */
  lastEmergencyStopAt: string | null;
  kpis: {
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
  };
}

export interface SeedDemoResult {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  realIssueKeys: string[];
  usedRealJiraIssues: boolean;
  controlRoom: ControlRoomState;
}