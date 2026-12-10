import { evaluatePermit, PermitRecord } from '../core';
import { getEffectiveFacility } from './facilityService';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertIssueEditAccess } from './permissions';
import { IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

export async function cancelPermit(
  input: {
    issueKey: string;
    projectKey: string;
    actorName?: string;
    actorAccountId?: string;
    reason?: string;
  },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const normalizedProjectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(
    jira,
    normalizedIssueKey,
    normalizedProjectKey,
    'cancel a permit',
  );

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);

  const facility = await getEffectiveFacility(settings, storage);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit ${normalizedIssueKey} is not configured.`);
  }

  const resolvedActor = await resolveActorDisplayLabel({
    actorAccountId: input.actorAccountId,
    explicitActorName: input.actorName,
    jira,
    jiraIssue,
  });

  const cancelled: PermitRecord = {
    ...existing,
    status: 'CANCELLED',
    closeReason: 'REVOKED',
    closedAt: now.toISOString(),
    closedByDisplayName: resolvedActor,
    closeNote: boundedString(input.reason, 500) || undefined,
    lastSavedAt: undefined,
    lastSaveResetNotice: undefined,
  };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, cancelled, storage);
  const evaluation = evaluatePermit(cancelled, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const zoneName = facility.zones.find((z) => z.id === cancelled.zoneId)?.name;
  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, cancelled, evaluation, {
      auditEvent: 'CANCELLED',
      actorName: resolvedActor,
      nowMs: now.getTime(),
      zoneName,
      note: boundedString(input.reason, 500) || 'Permit revoked from SafeGate panel.',
    }),
    resyncAffectedNeighbors(
      normalizedIssueKey,
      existingPermits,
      allPermits,
      facility,
      settings.bufferMinutes,
      jira,
    ),
  ]);

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey: normalizedProjectKey,
    permit: cancelled,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    storage,
    actorAccountId: input.actorAccountId,
    now,
    lastSync,
  });
}
