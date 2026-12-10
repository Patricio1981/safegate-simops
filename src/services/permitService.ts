import { FacilityConfig, HazardClass, SafeWindowSlot } from '../core';
import { JiraIssueSnapshot, JiraSyncResult } from './jiraSync';
import { StorageAdapter } from './storage';

export type {
  ApprovePermitInput,
  ApplySafeWindowInput,
  ControlRoomState,
  IssuePermitState,
  PermitDraftSuggestion,
  SavePermitParamsInput,
  SeedDemoResult,
  ServiceDeps,
} from './serviceTypes';
export {
  acknowledgeEmergencyStop,
  getControlRoomState,
  triggerEmergencyStop,
  updateCustomFacility,
  updateFacilityConfig,
} from './controlRoomService';
export { DEMO_BLUEPRINTS, seedDemoFacility } from './demoBlueprints';
export { inferDraftFromIssueTitle, roundToNextHourUtc } from './draftInference';
export {
  boundedString,
  classifyGovernanceWarning,
  computeGovernanceWarning,
  isIssuedPermitExpired,
  isSyntheticDemoKey,
} from './governance';
export type { ClassifiedGovernanceWarning, GovernanceAlertCategory } from './governance';
export { clampEarliestStartToNow, findSafeWindowWithRestrictedFallback } from './safeWindows';
export { getEffectiveFacility } from './facilityService';
export { DEMO_REQUESTER_SENTINEL, getFourEyesActors, sanitizeActorAccountId } from './fourEyes';
export { buildIssueState, getIssuePermitState, resyncAffectedNeighbors } from './issueState';
export { saveChecklistProgress, savePermitParameters } from './savePermit';
export { approveAndIssuePermit } from './issuePermit';
export { signOffAsSupervisor } from './supervisorSignOff';
export {
  AUTHENTICATED_SUPERVISOR_REASON,
  evaluatePermitGas,
  hasAuthenticatedSupervisor,
  issuedPermitRevocationReasons,
  revokeIssuedPermitsThatLostClearance,
} from './failSafe';
export { applySafeWindow } from './rescheduling';
export { cancelPermit } from './cancelPermit';
export { buildIssuingAuthorityComment, notifyIssuingAuthority } from './issuingAuthority';
export {
  closePermit,
  getConfigAuditExport,
  recordGasReading,
  recordGasReadingOrReject,
  updateParameterProfile,
} from './evidence';

// Keep these imports/types visible to callers that import the service module directly.
export type ServiceStorageAdapter = StorageAdapter;
export type ServiceSafeWindow = SafeWindowSlot;
export type ServiceFacility = FacilityConfig;
export type ServiceHazard = HazardClass;
export type ServiceJiraIssue = JiraIssueSnapshot;
export type ServiceJiraSync = JiraSyncResult;
export { toPublicAuditEntry } from './auditEntries';
