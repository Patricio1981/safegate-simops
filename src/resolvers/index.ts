import Resolver from '@forge/resolver';
import { HazardClass } from '../core';
import {
  acknowledgeEmergencyStop,
  applySafeWindow,
  approveAndIssuePermit,
  boundedString,
  cancelPermit,
  closePermit,
  getConfigAuditExport,
  getControlRoomState,
  getIssuePermitState,
  notifyIssuingAuthority,
  recordGasReadingOrReject,
  saveChecklistProgress,
  savePermitParameters,
  seedDemoFacility,
  signOffAsSupervisor,
  triggerEmergencyStop,
  updateCustomFacility,
  updateFacilityConfig,
  updateParameterProfile,
} from '../services';

const resolver = new Resolver();

function resolveIssueContext(req: {
  payload?: Record<string, unknown>;
  context?: {
    accountId?: string;
    extension?: {
      issue?: { key?: string };
      project?: { key?: string };
    };
  };
}) {
  // Security invariant (forge-context-identifier-payload-fallback):
  // Never fall back to caller-supplied payload.issueKey or payload.projectKey.
  const issueKey = req.context?.extension?.issue?.key?.trim() || '';
  const contextProjectKey = req.context?.extension?.project?.key?.trim() || '';
  const projectKey = contextProjectKey || (issueKey ? issueKey.split('-')[0] : '');

  if (
    contextProjectKey &&
    issueKey &&
    issueKey.split('-')[0]?.toUpperCase() !== contextProjectKey.toUpperCase()
  ) {
    throw new Error(
      `Cross-project issue access denied: issue "${issueKey}" does not belong to project "${contextProjectKey}".`,
    );
  }

  const accountId = req.context?.accountId?.trim() || '';
  return { issueKey, projectKey, accountId };
}

resolver.define('getIssuePermitState', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey) {
    throw new Error('Missing Jira issue key in context.');
  }
  return getIssuePermitState({ issueKey, projectKey, actorAccountId: accountId || undefined });
});

export function buildSavePermitInput(req: {
  payload?: Record<string, unknown>;
  context?: {
    accountId?: string;
    extension?: {
      issue?: { key?: string };
      project?: { key?: string };
    };
  };
}) {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to save permit parameters.');
  }

  const p = (req.payload ?? {}) as {
    title?: unknown;
    zoneId?: unknown;
    hazards?: unknown;
    startTime?: unknown;
    endTime?: unknown;
    team?: unknown;
    completedChecklistIds?: unknown;
    supervisorSignOff?: unknown;
    supervisorName?: unknown;
    mitigationNotes?: unknown;
    isolationReference?: unknown;
    baseScope?: unknown;
  };

  // Security invariant (CWE-290): requester identity is derived strictly from Forge
  // req.context.accountId; any requestedBy / requestedByAccountId / demo sentinel in payload is ignored.
  return {
    issueKey,
    projectKey,
    title: typeof p.title === 'string' ? boundedString(p.title, 200) : undefined,
    zoneId: boundedString(p.zoneId, 64),
    hazards: Array.isArray(p.hazards) ? (p.hazards as HazardClass[]) : [],
    startTime: boundedString(p.startTime, 64),
    endTime: boundedString(p.endTime, 64),
    team: typeof p.team === 'string' ? boundedString(p.team, 100) : undefined,
    completedChecklistIds: Array.isArray(p.completedChecklistIds)
      ? p.completedChecklistIds.filter((id): id is string => typeof id === 'string')
      : undefined,
    supervisorSignOff: typeof p.supervisorSignOff === 'boolean' ? p.supervisorSignOff : undefined,
    supervisorName:
      typeof p.supervisorName === 'string' ? boundedString(p.supervisorName, 120) : undefined,
    mitigationNotes:
      typeof p.mitigationNotes === 'string' ? boundedString(p.mitigationNotes, 2000) : undefined,
    isolationReference:
      typeof p.isolationReference === 'string'
        ? boundedString(p.isolationReference, 300)
        : undefined,
    baseScope: parseBaseScope(p.baseScope),
    actorAccountId: accountId,
  };
}

/** Scope the panel showed when Save was clicked (E2E 7 Dec, E1). Malformed values are dropped. */
function parseBaseScope(
  raw: unknown,
): { zoneId: string; startTime: string; endTime: string; hazards: HazardClass[] } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const b = raw as Record<string, unknown>;
  if (
    typeof b.zoneId !== 'string' ||
    typeof b.startTime !== 'string' ||
    typeof b.endTime !== 'string' ||
    !Array.isArray(b.hazards) ||
    !b.hazards.every((h) => typeof h === 'string')
  ) {
    return undefined;
  }
  return {
    zoneId: boundedString(b.zoneId, 64),
    startTime: boundedString(b.startTime, 64),
    endTime: boundedString(b.endTime, 64),
    hazards: (b.hazards as HazardClass[]).slice(0, 20),
  };
}

resolver.define('savePermitParameters', async (req) => {
  return savePermitParameters(buildSavePermitInput(req));
});

resolver.define('saveChecklistProgress', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to update checklist progress.');
  }
  const p = (req.payload ?? {}) as { completedChecklistIds?: unknown; baseScope?: unknown };
  const completedChecklistIds = Array.isArray(p.completedChecklistIds)
    ? p.completedChecklistIds.filter((id): id is string => typeof id === 'string')
    : [];
  return saveChecklistProgress({
    issueKey,
    projectKey,
    completedChecklistIds,
    actorAccountId: accountId,
    baseScope: parseBaseScope(p.baseScope),
  });
});

resolver.define('approveAndIssuePermit', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to issue a permit.');
  }

  const p = (req.payload ?? {}) as {
    completedChecklistIds?: unknown;
    supervisorSignOff?: unknown;
    supervisorName?: unknown;
    mitigationNotes?: unknown;
    isolationReference?: unknown;
    allowSelfApprovalOverride?: unknown;
  };

  // Security invariant (CWE-290): actor identity is always derived server-side from Forge req.context.accountId
  return approveAndIssuePermit({
    issueKey,
    projectKey,
    completedChecklistIds: Array.isArray(p.completedChecklistIds)
      ? p.completedChecklistIds.filter((id): id is string => typeof id === 'string')
      : [],
    supervisorSignOff: Boolean(p.supervisorSignOff),
    supervisorName:
      typeof p.supervisorName === 'string' ? boundedString(p.supervisorName, 120) : undefined,
    mitigationNotes:
      typeof p.mitigationNotes === 'string' ? boundedString(p.mitigationNotes, 2000) : undefined,
    isolationReference:
      typeof p.isolationReference === 'string'
        ? boundedString(p.isolationReference, 300)
        : undefined,
    actorAccountId: accountId,
    allowSelfApprovalOverride: Boolean(p.allowSelfApprovalOverride),
  });
});

resolver.define('applySafeWindow', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to reschedule a permit.');
  }

  const p = (req.payload ?? {}) as {
    startTime?: unknown;
    endTime?: unknown;
  };

  const startTime = boundedString(p.startTime, 64);
  const endTime = boundedString(p.endTime, 64);
  if (!startTime || !endTime) {
    throw new Error('Both startTime and endTime are required to apply a safe window.');
  }

  return applySafeWindow({
    issueKey,
    projectKey,
    startTime,
    endTime,
    actorAccountId: accountId,
  });
});

resolver.define('cancelPermit', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to cancel a permit.');
  }

  const p = (req.payload ?? {}) as { reason?: unknown };
  return cancelPermit({
    issueKey,
    projectKey,
    reason: typeof p.reason === 'string' ? boundedString(p.reason, 500) : undefined,
    actorAccountId: accountId,
  });
});

// F-08 (v3.9.0): the Shift Supervisor is the signed-in user from the Forge context, never a
// value from the payload.
resolver.define('signOffAsSupervisor', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to sign off as Shift Supervisor.');
  }
  const p = (req.payload ?? {}) as { mitigationNotes?: unknown };
  return signOffAsSupervisor({
    issueKey,
    projectKey,
    actorAccountId: accountId,
    mitigationNotes:
      typeof p.mitigationNotes === 'string' ? boundedString(p.mitigationNotes, 2000) : undefined,
  });
});

resolver.define('recordGasReading', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to record a gas reading.');
  }
  const p = (req.payload ?? {}) as { reading?: Record<string, unknown> };
  const r = p.reading ?? {};
  // Validation failures are returned as data: Forge truncates long thrown messages.
  return recordGasReadingOrReject({
    issueKey,
    projectKey,
    actorAccountId: accountId,
    reading: {
      takenAt: typeof r.takenAt === 'string' ? boundedString(r.takenAt, 64) : undefined,
      o2Pct: r.o2Pct,
      lelPct: r.lelPct,
      h2sPpm: r.h2sPpm,
      coPpm: r.coPpm,
      detectorId: typeof r.detectorId === 'string' ? boundedString(r.detectorId, 60) : '',
      testerName: typeof r.testerName === 'string' ? boundedString(r.testerName, 80) : '',
    },
  });
});

resolver.define('notifyIssuingAuthority', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to notify an Issuing Authority.');
  }
  const p = (req.payload ?? {}) as { issuingAuthorityAccountId?: unknown };
  return notifyIssuingAuthority({
    issueKey,
    projectKey,
    actorAccountId: accountId,
    issuingAuthorityAccountId:
      typeof p.issuingAuthorityAccountId === 'string'
        ? boundedString(p.issuingAuthorityAccountId, 128)
        : '',
  });
});

resolver.define('closePermit', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to close a permit.');
  }
  const p = (req.payload ?? {}) as { note?: unknown };
  return closePermit({
    issueKey,
    projectKey,
    actorAccountId: accountId,
    note: typeof p.note === 'string' ? boundedString(p.note, 500) : undefined,
  });
});

resolver.define('updateParameterProfile', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to change the parameter profile.');
  }
  const p = (req.payload ?? {}) as { parameterId?: unknown; value?: unknown; justification?: unknown };
  if (typeof p.parameterId !== 'string') {
    throw new Error('parameterId is required.');
  }
  if (p.value !== null && typeof p.value !== 'number') {
    throw new Error('value must be a number, or null to reset to the default.');
  }
  return updateParameterProfile({
    projectKey,
    parameterId: boundedString(p.parameterId, 40),
    value: p.value as number | null,
    justification:
      typeof p.justification === 'string' ? boundedString(p.justification, 300) : undefined,
    actorAccountId: accountId,
  });
});

resolver.define('getConfigAuditExport', async (req) => {
  const { projectKey } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  return getConfigAuditExport({ projectKey });
});

resolver.define('getControlRoomState', async (req) => {
  const { projectKey } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  return getControlRoomState({ projectKey });
});

resolver.define('updateFacilityConfig', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to update facility config.');
  }

  const p = (req.payload ?? {}) as {
    presetId?: unknown;
    bufferMinutes?: unknown;
    allowSingleUserAdminOverride?: unknown;
    startWindowPolicy?: unknown;
    permitRequired?: unknown;
    overrideReason?: unknown;
  };
  if (p.presetId !== 'ENERGY_PLANT' && p.presetId !== 'DATA_CENTER' && p.presetId !== 'CUSTOM') {
    throw new Error(
      `Invalid facility presetId "${String(p.presetId ?? '')}". Expected ENERGY_PLANT, DATA_CENTER, or CUSTOM.`,
    );
  }
  const startWindowPolicy =
    p.startWindowPolicy === 'FLEXIBLE' ||
    p.startWindowPolicy === 'STRICT_15M' ||
    p.startWindowPolicy === 'STRICT_30M'
      ? p.startWindowPolicy
      : undefined;

  return updateFacilityConfig({
    projectKey,
    presetId: p.presetId,
    bufferMinutes: typeof p.bufferMinutes === 'number' ? p.bufferMinutes : undefined,
    allowSingleUserAdminOverride:
      typeof p.allowSingleUserAdminOverride === 'boolean'
        ? p.allowSingleUserAdminOverride
        : undefined,
    startWindowPolicy,
    permitRequired: typeof p.permitRequired === 'boolean' ? p.permitRequired : undefined,
    overrideReason:
      typeof p.overrideReason === 'string' ? boundedString(p.overrideReason, 300) : undefined,
    actorAccountId: accountId,
  });
});

resolver.define('updateCustomFacility', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to customize facility zones.');
  }

  const p = (req.payload ?? {}) as {
    facility?: {
      name?: string;
      zones?: Array<{
        id?: string;
        name?: string;
        level?: string;
        adjacentZones?: string[];
        zonesBelow?: string[];
        zonesAbove?: string[];
        intrinsicRestrictions?: Array<{
          hazard?: string;
          severity?: string;
          reason?: string;
        }>;
      }>;
    };
    clonedFromPresetId?: unknown;
    confirmRemovedRestrictions?: unknown;
  };

  if (!p.facility || typeof p.facility !== 'object') {
    throw new Error('Custom facility payload is required.');
  }

  const clonedFromPresetId =
    p.clonedFromPresetId === 'ENERGY_PLANT' || p.clonedFromPresetId === 'DATA_CENTER'
      ? p.clonedFromPresetId
      : undefined;

  return updateCustomFacility({
    projectKey,
    facility: p.facility,
    clonedFromPresetId,
    confirmRemovedRestrictions: Boolean(p.confirmRemovedRestrictions),
    actorAccountId: accountId,
  });
});

resolver.define('seedDemoFacility', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to seed a demo facility.');
  }

  const p = (req.payload ?? {}) as { presetId?: unknown; confirmReplace?: unknown };
  if (p.presetId !== 'ENERGY_PLANT' && p.presetId !== 'DATA_CENTER') {
    throw new Error(
      `Invalid facility presetId "${String(p.presetId ?? '')}". Expected ENERGY_PLANT or DATA_CENTER.`,
    );
  }

  return seedDemoFacility({
    projectKey,
    presetId: p.presetId,
    confirmReplace: Boolean(p.confirmReplace),
    actorAccountId: accountId,
  });
});

resolver.define('triggerEmergencyStop', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error('Authenticated Jira account context is required to trigger an Emergency Stop.');
  }
  const p = (req.payload ?? {}) as { reason?: unknown };
  return triggerEmergencyStop({
    projectKey,
    reason: typeof p.reason === 'string' ? boundedString(p.reason, 300) : '',
    actorAccountId: accountId,
  });
});

resolver.define('acknowledgeEmergencyStop', async (req) => {
  const { projectKey, accountId } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  if (!accountId) {
    throw new Error(
      'Authenticated Jira account context is required to acknowledge an Emergency Stop.',
    );
  }
  const p = (req.payload ?? {}) as { allClearNote?: unknown };
  return acknowledgeEmergencyStop({
    projectKey,
    actorAccountId: accountId,
    allClearNote: typeof p.allClearNote === 'string' ? boundedString(p.allClearNote, 500) : '',
  });
});

export const handler = resolver.getDefinitions();
