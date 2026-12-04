import { evaluatePermit, getRequiredChecklist, PermitRecord } from '../core';
import { getEffectiveFacility } from './facilityService';
import { sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertIssueEditAccess } from './permissions';
import { IssuePermitState, SavePermitParamsInput, ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

export async function savePermitParameters(
  input: SavePermitParamsInput,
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
    'save permit parameters',
  );

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);

  const facility = await getEffectiveFacility(settings, storage);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);

  // Safety invariant: changing spatial/temporal/hazard scope on an ISSUED permit revokes ISSUED -> PENDING
  const scopeChanged =
    !existing ||
    existing.zoneId !== input.zoneId ||
    existing.startTime !== input.startTime ||
    existing.endTime !== input.endTime ||
    existing.hazards.slice().sort().join(',') !== input.hazards.slice().sort().join(',');

  const nextStatus =
    existing?.status === 'ISSUED' && !scopeChanged ? 'ISSUED' : 'PENDING';

  // UK HSE HSG250 / IOGP 577 invariant: changing zone, window, or hazard scope on an existing permit,
  // or reopening a CANCELLED/EXPIRED permit, invalidates prior physical gas-tests/LOTO checks and supervisor sign-off.
  const isReopeningTerminal =
    existing?.status === 'CANCELLED' || existing?.status === 'EXPIRED';
  const invalidatePhysicalVerifications = Boolean(
    existing && (scopeChanged || isReopeningTerminal),
  );
  const validChecklistIds = new Set(getRequiredChecklist(input.hazards).map((c) => c.id));
  const rawCompleted = invalidatePhysicalVerifications
    ? []
    : (input.completedChecklistIds ?? existing?.completedChecklistIds ?? []);
  const filteredCompleted = rawCompleted.filter((id) => validChecklistIds.has(id));

  const actorId = sanitizeActorAccountId(input.actorAccountId);
  const actorDisplayLabel = actorId
    ? await resolveActorDisplayLabel({
        actorAccountId: actorId,
        jira,
        jiraIssue,
      })
    : undefined;

  const existingRequesterId = existing?.requestedByAccountId || existing?.requestedBy;
  let nextRequestedByAccountId: string | undefined;
  let nextRequestedByDisplayName: string | undefined;
  let nextLastScopeEditedByAccountId: string | undefined;
  let nextLastScopeEditedByDisplayName: string | undefined;
  let nextScopeEditorAccountIds: string[];

  if (!existing || isReopeningTerminal) {
    nextRequestedByAccountId = actorId;
    nextRequestedByDisplayName = actorDisplayLabel;
    nextLastScopeEditedByAccountId = undefined;
    nextLastScopeEditedByDisplayName = undefined;
    nextScopeEditorAccountIds = [];
  } else if (scopeChanged) {
    nextRequestedByAccountId = existingRequesterId || actorId;
    nextRequestedByDisplayName =
      existing.requestedByDisplayName ||
      (nextRequestedByAccountId === actorId ? actorDisplayLabel : undefined);
    nextLastScopeEditedByAccountId = actorId || existing.lastScopeEditedByAccountId;
    nextLastScopeEditedByDisplayName = actorId
      ? actorDisplayLabel
      : existing.lastScopeEditedByDisplayName;
    const editorSet = new Set<string>(existing.scopeEditorAccountIds ?? []);
    if (existing.lastScopeEditedByAccountId) {
      editorSet.add(existing.lastScopeEditedByAccountId);
    }
    if (actorId) {
      editorSet.add(actorId);
    }
    nextScopeEditorAccountIds = Array.from(editorSet);
  } else {
    nextRequestedByAccountId = existingRequesterId;
    nextRequestedByDisplayName = existing.requestedByDisplayName;
    nextLastScopeEditedByAccountId = existing.lastScopeEditedByAccountId;
    nextLastScopeEditedByDisplayName = existing.lastScopeEditedByDisplayName;
    nextScopeEditorAccountIds = existing.scopeEditorAccountIds ?? [];
  }

  const updatedPermit: PermitRecord = {
    id: normalizedIssueKey,
    issueKey: normalizedIssueKey,
    title:
      boundedString(input.title, 200) ||
      boundedString(jiraIssue.summary, 200) ||
      existing?.title ||
      normalizedIssueKey,
    zoneId: boundedString(input.zoneId, 64),
    hazards: Array.from(new Set(input.hazards)),
    startTime: boundedString(input.startTime, 64),
    endTime: boundedString(input.endTime, 64),
    status: nextStatus,
    completedChecklistIds: filteredCompleted,
    supervisorSignOff: invalidatePhysicalVerifications
      ? false
      : (input.supervisorSignOff ?? existing?.supervisorSignOff ?? false),
    supervisorName: invalidatePhysicalVerifications
      ? undefined
      : input.supervisorName !== undefined
        ? boundedString(input.supervisorName, 120) || undefined
        : existing?.supervisorName,
    requestedBy: nextRequestedByAccountId,
    requestedByAccountId: nextRequestedByAccountId,
    requestedByDisplayName: nextRequestedByDisplayName,
    lastScopeEditedByAccountId: nextLastScopeEditedByAccountId,
    lastScopeEditedByDisplayName: nextLastScopeEditedByDisplayName,
    scopeEditorAccountIds: nextScopeEditorAccountIds,
    issuedBy: nextStatus === 'ISSUED' ? existing?.issuedBy : undefined,
    isDemo: existing?.isDemo,
    mitigationNotes: invalidatePhysicalVerifications
      ? ''
      : (input.mitigationNotes !== undefined
          ? boundedString(input.mitigationNotes, 2000)
          : (existing?.mitigationNotes ?? '')),
    assignee: jiraIssue.assigneeDisplayName ?? existing?.assignee,
    team: boundedString(input.team, 100) || existing?.team || 'Operations Crew',
  };

  // Pre-persist evaluation: if an ISSUED permit lost mandatory controls (e.g. unchecked checklist
  // or removed supervisor sign-off/name/mitigation), automatically downgrade it to PENDING and log an audit event.
  const simulatedPermits = [
    ...existingPermits.filter((p) => p.issueKey !== normalizedIssueKey),
    updatedPermit,
  ];
  const preCheckEval = evaluatePermit(updatedPermit, simulatedPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  const missingRestrictedSupervisorName =
    preCheckEval.simopsStatus === 'RESTRICTED' &&
    !(updatedPermit.supervisorName && updatedPermit.supervisorName.trim().length > 0);
  if (missingRestrictedSupervisorName) {
    preCheckEval.canApprove = false;
    preCheckEval.blockReasons.push(
      'Named Shift Supervisor identification is required to maintain RESTRICTED SIMOPS authorization.',
    );
  }
  let autoDowngraded = false;
  if (updatedPermit.status === 'ISSUED' && !preCheckEval.canApprove) {
    updatedPermit.status = 'PENDING';
    updatedPermit.issuedBy = undefined;
    autoDowngraded = true;
  }

  const allPermits = await upsertProjectPermit(normalizedProjectKey, updatedPermit, storage);
  const evaluation = evaluatePermit(updatedPermit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const downgradeActor = autoDowngraded
    ? await resolveActorDisplayLabel({
        actorAccountId: input.actorAccountId,
        jira,
        jiraIssue,
      })
    : undefined;

  const [lastSync] = await Promise.all([
    jira.syncPermitState(
      normalizedIssueKey,
      updatedPermit,
      evaluation,
      autoDowngraded
        ? {
            auditEvent: 'REVOKED',
            actorName: downgradeActor,
            note: `Auto-downgraded from ISSUED to PENDING because mandatory safety controls are no longer satisfied: ${preCheckEval.blockReasons.join(' | ')}`,
            isInProgressInJira: jiraIssue.statusCategoryKey === 'indeterminate',
          }
        : {
            isInProgressInJira: jiraIssue.statusCategoryKey === 'indeterminate',
          },
    ),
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
    permit: updatedPermit,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    actorAccountId: input.actorAccountId,
    now,
    lastSync,
  });
}
