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
    extension?: {
      issue?: { key?: string };
      project?: { key?: string };
    };
  };
}) {
  const issueKey =
    (typeof req.payload?.issueKey === 'string' && req.payload.issueKey.trim()) ||
    req.context?.extension?.issue?.key ||
    '';
  const projectKey =
    (typeof req.payload?.projectKey === 'string' && req.payload.projectKey.trim()) ||
    req.context?.extension?.project?.key ||
    (issueKey ? issueKey.split('-')[0] : '');

  return { issueKey, projectKey };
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
    mitigationNotes: p.mitigationNotes,
  });
});

resolver.define('approveAndIssuePermit', async (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as {
    completedChecklistIds?: string[];
    supervisorSignOff?: boolean;
    mitigationNotes?: string;
    actorName?: string;
  };

  return approveAndIssuePermit({
    issueKey,
    projectKey,
    completedChecklistIds: Array.isArray(p.completedChecklistIds) ? p.completedChecklistIds : [],
    supervisorSignOff: Boolean(p.supervisorSignOff),
    mitigationNotes: p.mitigationNotes,
    actorName: p.actorName,
  });
});

resolver.define('applySafeWindow', async (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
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
    actorName: p.actorName,
  });
});

resolver.define('cancelPermit', async (req) => {
  const { issueKey, projectKey } = resolveIssueContext(req);
  if (!issueKey || !projectKey) {
    throw new Error('Missing Jira issueKey or projectKey.');
  }

  const p = (req.payload ?? {}) as { reason?: string; actorName?: string };
  return cancelPermit({
    issueKey,
    projectKey,
    reason: p.reason,
    actorName: p.actorName,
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
