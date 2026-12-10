import type { PublicConfigAuditEntry } from './serviceTypes';
import type { FacilityConfigAuditEntry } from './storage';

/** Public shape of a configuration audit event: never carries the actor's Jira accountId. */
export function toPublicAuditEntry(entry: FacilityConfigAuditEntry): PublicConfigAuditEntry {
  return {
    timestamp: entry.timestamp,
    actorDisplayName: entry.actorDisplayName || 'Project Admin',
    eventType: entry.eventType,
    previousPresetId: entry.previousPresetId,
    nextPresetId: entry.nextPresetId,
    previousBufferMinutes: entry.previousBufferMinutes,
    nextBufferMinutes: entry.nextBufferMinutes,
    previousAllowSingleUserAdminOverride: entry.previousAllowSingleUserAdminOverride,
    nextAllowSingleUserAdminOverride: entry.nextAllowSingleUserAdminOverride,
    previousStartWindowPolicy: entry.previousStartWindowPolicy,
    nextStartWindowPolicy: entry.nextStartWindowPolicy,
    previousPermitRequired: entry.previousPermitRequired,
    nextPermitRequired: entry.nextPermitRequired,
    overrideReason: entry.overrideReason,
    topologyVersion: entry.topologyVersion,
    zonesChanged: entry.zonesChanged,
    removedRestrictions: entry.removedRestrictions,
    emergencyStopReason: entry.emergencyStopReason,
    revokedIssueKeys: entry.revokedIssueKeys,
    parameterId: entry.parameterId,
    previousValue: entry.previousValue,
    nextValue: entry.nextValue,
    seededIssueKeys: entry.seededIssueKeys,
    seededIssuedCount: entry.seededIssuedCount,
  };
}
