import {
  dropUnbackedGasChecks,
  evaluatePermit,
  fireWatchTailView,
  getRequiredChecklist,
  HAZARD_CLASSES,
  PermitRecord,
} from '../core';
import { describeSaveWindowEnded } from '../core/display';
import { getEffectiveFacility } from './facilityService';
import { sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { isWorkActiveInJira } from './jiraStatus';
import {
  assertScopeChangeAllowed,
  AUTHENTICATED_SUPERVISOR_REASON,
  hasAuthenticatedSupervisor,
} from './failSafe';
import { assertIssueEditAccess } from './permissions';
import { IssuePermitState, SavePermitParamsInput, ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

/** E2E 7 Dec (E6): an empty or malformed time must never be stored as the permit window. */
function assertValidWindow(startTime: string, endTime: string): void {
  const start = typeof startTime === 'string' ? startTime.trim() : '';
  const end = typeof endTime === 'string' ? endTime.trim() : '';
  const startMs = ISO_INSTANT.test(start) ? Date.parse(start) : Number.NaN;
  const endMs = ISO_INSTANT.test(end) ? Date.parse(end) : Number.NaN;
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    throw new Error('Choose a valid start and end time for the work window.');
  }
  if (endMs <= startMs) {
    throw new Error('The end of the work window must be after the start.');
  }
}

function permitScopeKey(scope: {
  zoneId: string;
  startTime: string;
  endTime: string;
  hazards: readonly string[];
}): string {
  return [scope.zoneId, scope.startTime, scope.endTime, scope.hazards.slice().sort().join(',')].join('|');
}

export async function savePermitParameters(
  input: SavePermitParamsInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const normalizedProjectKey = boundedString(input.projectKey, 32).toUpperCase();
  assertValidWindow(input.startTime, input.endTime);
  // v3.9.0: the server refuses what the panel refuses: at least one known hazard class.
  if (
    !Array.isArray(input.hazards) ||
    input.hazards.length === 0 ||
    input.hazards.some((h) => !HAZARD_CLASSES.includes(h))
  ) {
    throw new Error('Select at least one hazard class (only the listed classes are accepted).');
  }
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

  // E2E 7 Dec (E1): the panel sends its checklist, sign-off and notes with every save. A second
  // click sent before the first save returned carries the checks of the scope the panel was
  // showing; if that scope is no longer the stored one, those checks belong to an old scope
  // and must not be applied (they would undo the reset of the first save).
  const clientIsStale = Boolean(
    existing && input.baseScope && permitScopeKey(input.baseScope) !== permitScopeKey(existing),
  );
  const clientChecks: Pick<
    SavePermitParamsInput,
    'completedChecklistIds' | 'supervisorSignOff' | 'supervisorName' | 'mitigationNotes' | 'isolationReference'
  > = clientIsStale ? {} : input;

  // Safety invariant: changing spatial/temporal/hazard scope on an ISSUED permit revokes ISSUED -> PENDING
  const scopeChanged =
    !existing ||
    existing.zoneId !== input.zoneId ||
    existing.startTime !== input.startTime ||
    existing.endTime !== input.endTime ||
    existing.hazards.slice().sort().join(',') !== input.hazards.slice().sort().join(',');

  // A started permit may only widen its scope; then it keeps its revocation hold and start of work.
  const startedWidening =
    existing && scopeChanged
      ? assertScopeChangeAllowed(existing, now.getTime(), isWorkActiveInJira(jiraIssue), input)
          .started
      : false;
  const freshScope = scopeChanged && !startedWidening;

  // F-19: a new or changed window that has already ended can never be issued; say so at save
  // time instead of letting the approver complete the checklist first. Saving other fields of an
  // unchanged scope stays possible.
  const endMsForSave = Date.parse(input.endTime);
  if (
    (scopeChanged || existing?.status === 'CANCELLED' || existing?.status === 'EXPIRED') &&
    !Number.isNaN(endMsForSave) &&
    endMsForSave <= now.getTime()
  ) {
    throw new Error(describeSaveWindowEnded(input.endTime));
  }

  const nextStatus =
    existing?.status === 'ISSUED' && !scopeChanged ? 'ISSUED' : 'PENDING';

  // SafeGate invariant (aligned with HSG250 guidance on revalidating permits when conditions change): changing zone, window, or hazard scope on an existing permit,
  // or reopening a CANCELLED/EXPIRED permit, invalidates prior physical gas-tests/LOTO checks and supervisor sign-off.
  const isReopeningTerminal =
    existing?.status === 'CANCELLED' || existing?.status === 'EXPIRED';
  // F-02 (v3.9.0): a closed hot-work permit keeps the zone under fire watch for the buffer after
  // the close. Reusing the ticket would erase that tail, so it waits until the watch is over.
  if (existing && isReopeningTerminal) {
    const tail = fireWatchTailView(existing);
    const tailEndMs = tail ? Date.parse(tail.endTime) + settings.bufferMinutes * 60_000 : null;
    if (tailEndMs !== null && !Number.isNaN(tailEndMs) && tailEndMs > now.getTime()) {
      throw new Error(
        `Permit ${existing.issueKey} was closed after hot work and its zone is under fire watch until ${new Date(tailEndMs).toISOString().slice(0, 16).replace('T', ' ')} UTC (SafeGate rule: the safety buffer after hot work ends). It can be reused for a new permit after that time.`,
      );
    }
  }
  const invalidatePhysicalVerifications = Boolean(
    existing && (scopeChanged || isReopeningTerminal),
  );
  const validChecklistIds = new Set(getRequiredChecklist(input.hazards).map((c) => c.id));
  const rawCompleted = invalidatePhysicalVerifications
    ? []
    : (clientChecks.completedChecklistIds ?? existing?.completedChecklistIds ?? []);
  const filteredCompleted = dropUnbackedGasChecks(
    rawCompleted.filter((id) => validChecklistIds.has(id)),
    { gasReadings: invalidatePhysicalVerifications ? [] : existing?.gasReadings },
  );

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

  // F-08 (v3.9.0): the supervisor sign-off is never taken from the panel request. It is kept
  // while the scope and the mitigation notes it covered stay the same, and voided otherwise.
  const nextMitigationNotes = invalidatePhysicalVerifications
    ? ''
    : clientChecks.mitigationNotes !== undefined
      ? boundedString(clientChecks.mitigationNotes, 2000)
      : (existing?.mitigationNotes ?? '');
  const keepSupervisor =
    Boolean(existing) &&
    !invalidatePhysicalVerifications &&
    nextMitigationNotes.trim() === (existing?.mitigationNotes ?? '').trim();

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
    supervisorSignOff: keepSupervisor ? Boolean(existing?.supervisorSignOff) : false,
    supervisorName: keepSupervisor ? existing?.supervisorName : undefined,
    supervisorAccountId: keepSupervisor ? existing?.supervisorAccountId : undefined,
    supervisorSignedAt: keepSupervisor ? existing?.supervisorSignedAt : undefined,
    supervisorSelfOverride: keepSupervisor ? existing?.supervisorSelfOverride : undefined,
    requestedBy: nextRequestedByAccountId,
    requestedByAccountId: nextRequestedByAccountId,
    requestedByDisplayName: nextRequestedByDisplayName,
    lastScopeEditedByAccountId: nextLastScopeEditedByAccountId,
    lastScopeEditedByDisplayName: nextLastScopeEditedByDisplayName,
    scopeEditorAccountIds: nextScopeEditorAccountIds,
    issuedBy: nextStatus === 'ISSUED' ? existing?.issuedBy : undefined,
    isDemo: existing?.isDemo,
    // A reopened CANCELLED/EXPIRED permit is a new authorization cycle: it carries no prior revocation.
    // A scope change is only allowed before any work started (assertScopeChangeAllowed), so the
    // new scope is a new request: it carries no prior revocation and no start of work.
    revokedAt:
      nextStatus === 'ISSUED' || isReopeningTerminal || freshScope ? undefined : existing?.revokedAt,
    workStartedAt:
      isReopeningTerminal || freshScope
        ? undefined
        : (existing?.workStartedAt ??
          (existing?.status === 'ISSUED' && isWorkActiveInJira(jiraIssue)
            ? now.toISOString()
            : undefined)),
    lastSavedAt: now.toISOString(),
    lastSaveResetNotice:
      invalidatePhysicalVerifications && (existing?.completedChecklistIds.length ?? 0) > 0
        ? 'Checklist reset because the permit scope changed.'
        : undefined,
    mitigationNotes: nextMitigationNotes,
    // Atmospheric tests and the isolation reference belong to the physical scope: a scope
    // change or a reopened permit starts without them.
    gasReadings: invalidatePhysicalVerifications ? [] : (existing?.gasReadings ?? []),
    isolationReference: invalidatePhysicalVerifications
      ? undefined
      : clientChecks.isolationReference !== undefined
        ? boundedString(clientChecks.isolationReference, 300) || undefined
        : existing?.isolationReference,
    // The Four-Eyes hand-off request stays while the permit waits; a scope change or an issued
    // permit no longer needs it.
    issuingAuthorityRequest:
      invalidatePhysicalVerifications || nextStatus !== 'PENDING'
        ? undefined
        : existing?.issuingAuthorityRequest,
    assignee: jiraIssue.assigneeDisplayName ?? existing?.assignee,
    team:
      input.team !== undefined
        ? boundedString(input.team, 100)
        : existing?.team ?? '',
  };

  // Pre-persist evaluation: if an ISSUED permit lost mandatory controls (e.g. scope edit, unchecked checklist,
  // or removed supervisor sign-off/name/mitigation), automatically revoke it to PENDING and log a REVOKED audit event.
  const simulatedPermits = [
    ...existingPermits.filter((p) => p.issueKey !== normalizedIssueKey),
    updatedPermit,
  ];
  const preCheckEval = evaluatePermit(updatedPermit, simulatedPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  if (preCheckEval.simopsStatus === 'RESTRICTED' && !hasAuthenticatedSupervisor(updatedPermit)) {
    preCheckEval.canApprove = false;
    preCheckEval.blockReasons.push(AUTHENTICATED_SUPERVISOR_REASON);
  }
  let autoRevoked = existing?.status === 'ISSUED' && updatedPermit.status === 'PENDING';
  if (updatedPermit.status === 'ISSUED' && !preCheckEval.canApprove) {
    updatedPermit.status = 'PENDING';
    updatedPermit.issuedBy = undefined;
    autoRevoked = true;
  }
  if (autoRevoked && !freshScope) {
    updatedPermit.revokedAt = now.toISOString();
  }

  const allPermits = await upsertProjectPermit(normalizedProjectKey, updatedPermit, storage);
  const evaluation = evaluatePermit(updatedPermit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const revokeActor = autoRevoked
    ? await resolveActorDisplayLabel({
        actorAccountId: input.actorAccountId,
        jira,
        jiraIssue,
      })
    : undefined;
  const zoneName = facility.zones.find((z) => z.id === updatedPermit.zoneId)?.name;
  const revokeDetail = scopeChanged
    ? 'Permit scope (zone, hazards, or shift window) was modified after issuance; physical controls and Four-Eyes sign-off must be re-verified.'
    : `Mandatory safety controls are no longer satisfied: ${preCheckEval.blockReasons.join(' | ')}`;

  const [lastSync] = await Promise.all([
    jira.syncPermitState(
      normalizedIssueKey,
      updatedPermit,
      evaluation,
      autoRevoked
        ? {
            auditEvent: 'REVOKED',
            actorName: revokeActor,
            note: `Permit REVOKED from ISSUED to PENDING: ${revokeDetail}`,
            isInProgressInJira: isWorkActiveInJira(jiraIssue),
            zoneName,
            nowMs: now.getTime(),
          }
        : {
            isInProgressInJira: isWorkActiveInJira(jiraIssue),
            zoneName,
            nowMs: now.getTime(),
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

  const builtState = await buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey: normalizedProjectKey,
    permit: updatedPermit,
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

  if (invalidatePhysicalVerifications && (existing?.completedChecklistIds.length ?? 0) > 0) {
    builtState.checklistResetNotice = 'Checklist reset because the permit scope changed.';
  }

  return builtState;
}

/**
 * Persists pre-work checklist progress in Forge KVS without modifying permit scope
 * or Four-Eyes scope editor history (so refreshing the Jira page preserves checked items).
 */
export async function saveChecklistProgress(
  input: {
    issueKey: string;
    projectKey: string;
    completedChecklistIds: string[];
    actorAccountId?: string;
    /** Scope the panel was showing when the ticks were made (review R1). Required. */
    baseScope?: SavePermitParamsInput['baseScope'];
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
    'update checklist progress',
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
  if (existing.status !== 'PENDING' && existing.status !== 'DRAFT') {
    throw new Error(
      `Checklist progress can only be updated while permit status is PENDING (current: ${existing.status}).`,
    );
  }

  // Review R1: a tick request queued before a scope change still carries the old scope. Those
  // ticks belong to the old scope and must not undo the checklist reset of the scope change.
  // A request without the scope (e.g. an old cached panel) cannot be checked, so it is refused.
  if (!input.baseScope) {
    throw new Error('Checklist progress could not be saved. Reload the SafeGate panel and try again.');
  }
  if (permitScopeKey(input.baseScope) !== permitScopeKey(existing)) {
    return buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: existing,
      allPermits: existingPermits,
      facility,
      settings,
      jiraIssue,
      jira,
      storage,
      actorAccountId: input.actorAccountId,
      now,
    });
  }

  const validChecklistIds = new Set(getRequiredChecklist(existing.hazards).map((item) => item.id));
  const filteredCompleted = dropUnbackedGasChecks(
    Array.from(
      new Set((input.completedChecklistIds ?? []).filter((id) => validChecklistIds.has(id))),
    ),
    existing,
  );
  // Review round 2: a scope save may have landed while this request was running; re-read the
  // permit just before writing so old ticks do not write back an old scope. This narrows the race
  // but cannot close it: KVS has no compare-and-set.
  const latest = (await listProjectPermits(normalizedProjectKey, storage)).find(
    (p) => p.issueKey === normalizedIssueKey,
  );
  if (!latest || permitScopeKey(latest) !== permitScopeKey(existing) || latest.status !== existing.status) {
    throw new Error('The permit changed while saving the checklist. Reload the SafeGate panel and try again.');
  }
  const updated: PermitRecord = {
    ...latest,
    completedChecklistIds: filteredCompleted,
  };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, updated, storage);

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey: normalizedProjectKey,
    permit: updated,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    storage,
    actorAccountId: input.actorAccountId,
    now,
  });
}
