import Resolver from '@forge/resolver';
import { FacilityPresetId, HazardClass } from '../core';
import { getEngineHealth } from '../core/health';
import {
  applySafeWindow,
  approveAndIssuePermit,
  cancelPermit,
  getControlRoomState,
  getIssuePermitState,
  savePermitParameters,
  seedDemoFacility,
  updateFacilityConfig,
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
  const contextIssueKey = req.context?.extension?.issue?.key?.trim() || '';
  const payloadIssueKey =
    typeof req.payload?.issueKey === 'string' ? req.payload.issueKey.trim() : '';
  const issueKey = contextIssueKey || payloadIssueKey;

  const contextProjectKey = req.context?.extension?.project?.key?.trim() || '';
  const payloadProjectKey =
    typeof req.payload?.projectKey === 'string' ? req.payload.projectKey.trim() : '';
  const projectKey =
    contextProjectKey || payloadProjectKey || (issueKey ? issueKey.split('-')[0] : '');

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

resolver.define('getSkeletonStatus', (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
  return {
    ...getEngineHealth(),
    issueKey: issueKey || null,
    projectKey: projectKey || null,
    timestampUtc: new Date().toISOString(),
  };
});

resolver.define('getIssuePermitState', async (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
  if (!issueKey) {
    throw new Error('Missing Jira issue key in context.');
  }
  return getIssuePermitState({ issueKey, projectKey });
});

resolver.define('savePermitParameters', async (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as {
    title?: string;
    zoneId?: string;
    hazards?: HazardClass[];
    startTime?: string;
    endTime?: string;
    team?: string;
    completedChecklistIds?: string[];
    supervisorSignOff?: boolean;
    supervisorName?: string;
    mitigationNotes?: string;
  };

  return savePermitParameters({
    issueKey,
    projectKey,
    title: p.title,
    zoneId: p.zoneId ?? '',
    hazards: Array.isArray(p.hazards) ? p.hazards : [],
    startTime: p.startTime ?? '',
    endTime: p.endTime ?? '',
    team: p.team,
    completedChecklistIds: Array.isArray(p.completedChecklistIds)
      ? p.completedChecklistIds
      : undefined,
    supervisorSignOff: p.supervisorSignOff,
    supervisorName: p.supervisorName,
    mitigationNotes: p.mitigationNotes,
  });
});

resolver.define('approveAndIssuePermit', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as {
    completedChecklistIds?: string[];
    supervisorSignOff?: boolean;
    supervisorName?: string;
    mitigationNotes?: string;
    actorName?: string;
  };

  return approveAndIssuePermit({
    issueKey,
    projectKey,
    completedChecklistIds: Array.isArray(p.completedChecklistIds) ? p.completedChecklistIds : [],
    supervisorSignOff: Boolean(p.supervisorSignOff),
    supervisorName: p.supervisorName,
    mitigationNotes: p.mitigationNotes,
    actorName: p.actorName?.trim() || (accountId ? `Jira Account ${accountId}` : undefined),
  });
});

resolver.define('applySafeWindow', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as {
    startTime?: string;
    endTime?: string;
    actorName?: string;
  };

  if (!p.startTime || !p.endTime) {
    throw new Error('Both startTime and endTime are required to apply a safe window.');
  }

  return applySafeWindow({
    issueKey,
    projectKey,
    startTime: p.startTime,
    endTime: p.endTime,
    actorName: p.actorName?.trim() || (accountId ? `Jira Account ${accountId}` : undefined),
  });
});

resolver.define('cancelPermit', async (req) => {
  const { issueKey, projectKey, accountId } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as { reason?: string; actorName?: string };
  return cancelPermit({
    issueKey,
    projectKey,
    reason: p.reason,
    actorName: p.actorName?.trim() || (accountId ? `Jira Account ${accountId}` : undefined),
  });
});

resolver.define('getControlRoomState', async (req) => {
  const { projectKey } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }
  return getControlRoomState({ projectKey });
});

resolver.define('updateFacilityConfig', async (req) => {
  const { projectKey } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }

  const p = (req.payload ?? {}) as { presetId?: FacilityPresetId; bufferMinutes?: number };
  const presetId: FacilityPresetId =
    p.presetId === 'DATA_CENTER' ? 'DATA_CENTER' : 'ENERGY_PLANT';

  return updateFacilityConfig({
    projectKey,
    presetId,
    bufferMinutes: typeof p.bufferMinutes === 'number' ? p.bufferMinutes : 30,
  });
});

resolver.define('seedDemoFacility', async (req) => {
  const { projectKey } = resolveIssueContext(req);
  if (!projectKey) {
    throw new Error('Missing Jira projectKey in context.');
  }

  const p = (req.payload ?? {}) as { presetId?: FacilityPresetId };
  const presetId: FacilityPresetId =
    p.presetId === 'DATA_CENTER' ? 'DATA_CENTER' : 'ENERGY_PLANT';

  return seedDemoFacility({ projectKey, presetId });
});

export const handler = resolver.getDefinitions();
