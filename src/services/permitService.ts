import {
  evaluatePermit,
  FacilityConfig,
  getRequiredChecklist,
  HazardClass,
  isSyntheticDemoKey,
  PermitRecord,
  SafeWindowSlot,
} from '../core';
import { inferDraftFromIssueTitle } from './draftInference';
import { getEffectiveFacility } from './facilityService';
import { boundedString, computeGovernanceWarning } from './governance';
import {
  forgeJiraSyncAdapter,
  JiraIssueSnapshot,
  JiraSyncAdapter,
  JiraSyncResult,
  resolveActorDisplayLabel,
} from './jiraSync';
import { assertIssueEditAccess, assertProjectPermission } from './permissions';
import { clampEarliestStartToNow, findSafeWindowWithRestrictedFallback } from './safeWindows';
import {
  ApprovePermitInput,
  ApplySafeWindowInput,
  FourEyesStatus,
  IssuePermitState,
  SavePermitParamsInput,
  ServiceDeps,
} from './serviceTypes';
import {
  deriveProjectKeyFromIssueKey,
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  ProjectFacilitySettings,
  StorageAdapter,
  upsertProjectPermit,
} from './storage';
import {
  isRealJiraIssueKey,
  redactEvaluationConflicts,
  resolveIssueVisibility,
} from './visibility';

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
export { getControlRoomState, updateFacilityConfig } from './controlRoomService';
export { DEMO_BLUEPRINTS, seedDemoFacility } from './demoBlueprints';
export { inferDraftFromIssueTitle, roundToNextHourUtc } from './draftInference';
export {
  boundedString,
  computeGovernanceWarning,
  isPermitLiveExpired,
  isSyntheticDemoKey,
} from './governance';
export { clampEarliestStartToNow, findSafeWindowWithRestrictedFallback } from './safeWindows';
export { getEffectiveFacility } from './facilityService';

export const DEMO_REQUESTER_SENTINEL = 'safegate-demo-requester';

function sanitizeActorAccountId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === DEMO_REQUESTER_SENTINEL) return undefined;
  return trimmed;
}

function getFourEyesActors(permit: PermitRecord): {
  requesterId?: string;
  scopeEditorId?: string;
  blockedIds: Set<string>;
} {
  const requesterId = permit.requestedByAccountId || permit.requestedBy;
  const scopeEditorId = permit.lastScopeEditedByAccountId;
  const blockedIds = new Set<string>();
  if (requesterId && requesterId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
    blockedIds.add(requesterId);
  }
  if (scopeEditorId && scopeEditorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
    blockedIds.add(scopeEditorId);
  }
  for (const editorId of permit.scopeEditorAccountIds ?? []) {
    if (editorId && editorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
      blockedIds.add(editorId);
    }
  }
  return { requesterId, scopeEditorId, blockedIds };
}

async function buildIssueState(params: {
  issueKey: string;
  projectKey: string;
  permit: PermitRecord | null;
  allPermits: PermitRecord[];
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  jiraIssue: JiraIssueSnapshot | null;
  jira: JiraSyncAdapter;
  actorAccountId?: string;
  now: Date;
  lastSync?: JiraSyncResult;
}): Promise<IssuePermitState> {
  const {
    issueKey,
    projectKey,
    permit,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    actorAccountId,
    now,
    lastSync,
  } = params;

  const suggestedDraft = inferDraftFromIssueTitle(
    jiraIssue?.summary ?? issueKey,
    facility,
    allPermits,
    now,
  );

  if (!permit) {
    return {
      issueKey,
      projectKey,
      isConfigured: false,
      permit: null,
      suggestedDraft,
      evaluation: null,
      safeWindows: [],
      facility,
      settings,
      jiraIssue,
      governanceWarning: null,
      totalProjectPermits: allPermits.length,
      lastSync,
    };
  }

  const rawEvaluation = evaluatePermit(permit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  if (permit.status !== 'ISSUED' && permit.status !== 'CANCELLED') {
    const endMs = Date.parse(permit.endTime);
    if (Number.isNaN(endMs) || endMs <= now.getTime()) {
      rawEvaluation.canApprove = false;
      rawEvaluation.blockReasons.push(
        'Permit shift window has already expired (endTime <= current UTC time). Reschedule to a future window before issuing.',
      );
    }
    if (
      rawEvaluation.simopsStatus === 'RESTRICTED' &&
      !(permit.supervisorName && permit.supervisorName.trim().length > 0)
    ) {
      rawEvaluation.canApprove = false;
      rawEvaluation.blockReasons.push(
        'Named Shift Supervisor identification is required to authorize RESTRICTED SIMOPS operations (UK HSE HSG250).',
      );
    }
  }

  // Enforce Jira Issue Security Level visibility on conflicting neighbor tickets (H6)
  const realConflictKeys = rawEvaluation.conflicts
    .map((c) => c.conflictingIssueKey)
    .filter((k) => k !== issueKey && isRealJiraIssueKey(k));
  const { visibleKeys } =
    realConflictKeys.length > 0
      ? await resolveIssueVisibility(realConflictKeys, jira)
      : { visibleKeys: null };
  const evaluation = redactEvaluationConflicts(rawEvaluation, issueKey, visibleKeys);

  let fourEyes: FourEyesStatus | undefined;
  const normalizedActor = sanitizeActorAccountId(actorAccountId) || '';
  const { requesterId, scopeEditorId, blockedIds } = getFourEyesActors(permit);
  if ((requesterId || scopeEditorId) && normalizedActor) {
    const isSelfRequester = Boolean(
      requesterId &&
        requesterId.toLowerCase() !== DEMO_REQUESTER_SENTINEL &&
        requesterId === normalizedActor,
    );
    const isScopeEditor = Boolean(
      scopeEditorId &&
        scopeEditorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL &&
        scopeEditorId === normalizedActor,
    );
    const isFourEyesBlocked = blockedIds.has(normalizedActor);
    const projectAdminOverrideEnabled = Boolean(settings.allowSingleUserAdminOverride);
    const canAdminSelfApprove =
      isFourEyesBlocked && projectAdminOverrideEnabled
        ? await jira.checkProjectPermission(projectKey, 'ADMINISTER_PROJECTS')
        : false;
    fourEyes = {
      isSelfRequester,
      isScopeEditor,
      isFourEyesBlocked,
      projectAdminOverrideEnabled,
      canAdminSelfApprove,
      requestedBy: requesterId,
      requestedByDisplayName: permit.requestedByDisplayName,
      lastScopeEditedBy: scopeEditorId,
      lastScopeEditedByDisplayName: permit.lastScopeEditedByDisplayName,
    };
  }

  let safeWindows: SafeWindowSlot[] = [];
  if (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'RESTRICTED') {
    const startMs = Date.parse(permit.startTime);
    const endMs = Date.parse(permit.endTime);
    const durationMinutes =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
        ? Math.round((endMs - startMs) / 60000)
        : 120;

    safeWindows = findSafeWindowWithRestrictedFallback(
      {
        zoneId: permit.zoneId,
        hazards: permit.hazards,
        durationMinutes,
        earliestStart: clampEarliestStartToNow(permit.startTime, now),
        bufferMinutes: settings.bufferMinutes,
        excludePermitId: permit.id,
        maxSuggestions: 3,
      },
      allPermits,
      facility,
    );
  }

  const governanceWarning = computeGovernanceWarning(permit, evaluation, jiraIssue, now);

  return {
    issueKey,
    projectKey,
    isConfigured: true,
    permit,
    suggestedDraft,
    evaluation,
    safeWindows,
    facility,
    settings,
    jiraIssue,
    governanceWarning,
    fourEyes,
    totalProjectPermits: allPermits.length,
    lastSync,
  };
}

/**
 * Re-synchronizes Jira labels and safegate.simops issue properties for any active neighbor
 * permit whose SIMOPS status or conflict set changed as a result of mutating `changedIssueKey`.
 */
async function resyncAffectedNeighbors(
  changedIssueKey: string,
  previousPermits: PermitRecord[],
  nextPermits: PermitRecord[],
  facility: FacilityConfig,
  bufferMinutes: number,
  jira: JiraSyncAdapter,
): Promise<void> {
  const prevByKey = new Map(previousPermits.map((p) => [p.issueKey, p]));
  const tasks: Array<Promise<unknown>> = [];

  for (const neighbor of nextPermits) {
    if (neighbor.issueKey === changedIssueKey) continue;
    if (neighbor.status === 'CANCELLED' || neighbor.status === 'EXPIRED') continue;
    if (isSyntheticDemoKey(neighbor.issueKey)) continue;

    const prevNeighbor = prevByKey.get(neighbor.issueKey);
    const prevEval = prevNeighbor
      ? evaluatePermit(prevNeighbor, previousPermits, facility, { bufferMinutes })
      : null;
    const nextEval = evaluatePermit(neighbor, nextPermits, facility, { bufferMinutes });

    const prevInvolved = Boolean(
      prevEval?.conflicts.some((c) => c.conflictingIssueKey === changedIssueKey),
    );
    const nextInvolved = nextEval.conflicts.some(
      (c) => c.conflictingIssueKey === changedIssueKey,
    );
    const statusChanged = !prevEval || prevEval.simopsStatus !== nextEval.simopsStatus;

    if (prevInvolved || nextInvolved || statusChanged) {
      tasks.push(jira.syncPermitState(neighbor.issueKey, neighbor, nextEval));
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

export async function getIssuePermitState(
  input: { issueKey: string; projectKey?: string; actorAccountId?: string },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const jiraIssue = await jira.fetchIssue(normalizedIssueKey);
  if (!jiraIssue) {
    throw new Error(
      `Access denied or issue not found: unable to read Jira issue "${normalizedIssueKey}".`,
    );
  }

  const projectKey = (
    input.projectKey ||
    jiraIssue.projectKey ||
    deriveProjectKeyFromIssueKey(normalizedIssueKey) ||
    ''
  )
    .trim()
    .toUpperCase();

  if (!projectKey) {
    throw new Error(`Unable to determine Jira project key for issue "${normalizedIssueKey}".`);
  }

  const jiraProjectKey = jiraIssue.projectKey.trim().toUpperCase();
  if (jiraProjectKey && jiraProjectKey !== projectKey) {
    throw new Error(
      `Cross-project issue access denied: issue "${normalizedIssueKey}" belongs to project "${jiraProjectKey}", not "${projectKey}".`,
    );
  }

  await assertProjectPermission(jira, projectKey, 'BROWSE_PROJECTS');

  const [settings, allPermits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const facility = getEffectiveFacility(settings);
  const permit = allPermits.find((p) => p.issueKey === normalizedIssueKey) ?? null;

  // Re-sync safegate.simops issue property & managed labels (including simops-invalidated)
  // on panel load so any manual property tampering or status drift is reconciled from KVS.
  let lastSync: JiraSyncResult | undefined;
  if (permit && !isSyntheticDemoKey(normalizedIssueKey)) {
    const rawEval = evaluatePermit(permit, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
    try {
      lastSync = await jira.syncPermitState(normalizedIssueKey, permit, rawEval, {
        isInProgressInJira: jiraIssue.statusCategoryKey === 'indeterminate',
      });
    } catch {
      // Best-effort reconciliation; read-only viewers still see the authoritative KVS state.
    }
  }

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey,
    permit,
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

  const facility = getEffectiveFacility(settings);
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

  // Pre-persist evaluation (H1): if an ISSUED permit lost mandatory controls (e.g. unchecked checklist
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

export async function approveAndIssuePermit(
  input: ApprovePermitInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState & { approved: boolean }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const normalizedProjectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(
    jira,
    normalizedIssueKey,
    normalizedProjectKey,
    'issue a permit',
  );

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit parameters must be saved before issuing ${normalizedIssueKey}.`);
  }
  if (existing.status !== 'PENDING') {
    throw new Error(
      `Permit ${normalizedIssueKey} has status "${existing.status}" and cannot be issued directly. Only PENDING permits may be approved; reopen and re-verify physical controls first.`,
    );
  }

  const candidate: PermitRecord = {
    ...existing,
    completedChecklistIds: Array.from(new Set(input.completedChecklistIds)),
    supervisorSignOff: Boolean(input.supervisorSignOff),
    supervisorName: boundedString(input.supervisorName, 120) || existing.supervisorName,
    mitigationNotes:
      input.mitigationNotes !== undefined
        ? boundedString(input.mitigationNotes, 2000)
        : (existing.mitigationNotes ?? ''),
  };

  // Deterministic safety invariant: ONLY src/core/evaluatePermit can authorize issuance
  const evaluation = evaluatePermit(candidate, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const endMs = Date.parse(candidate.endTime);
  const isExpiredWindow = Number.isNaN(endMs) || endMs <= now.getTime();
  if (isExpiredWindow) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(
      'Permit shift window has already expired (endTime <= current UTC time). Reschedule to a future window before issuing.',
    );
  }

  const missingSupervisorName =
    evaluation.simopsStatus === 'RESTRICTED' &&
    !(candidate.supervisorName && candidate.supervisorName.trim().length > 0);
  if (missingSupervisorName) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(
      'Named Shift Supervisor identification is required to authorize RESTRICTED SIMOPS operations.',
    );
  }

  // Four-Eyes Separation of Duties (H4): the Issuing Authority must differ from BOTH the
  // Permit Requester and the last Scope Editor, unless the project-level toggle
  // `allowSingleUserAdminOverride` is enabled AND the caller holds ADMINISTER_PROJECTS.
  let usedAdminSelfApprovalOverride = false;
  const normalizedActorAccountId = sanitizeActorAccountId(input.actorAccountId) || '';
  const { blockedIds } = getFourEyesActors(existing);
  if (normalizedActorAccountId && blockedIds.has(normalizedActorAccountId)) {
    const projectOverrideEnabled = Boolean(settings.allowSingleUserAdminOverride);
    const isProjectAdmin = projectOverrideEnabled
      ? await jira.checkProjectPermission(normalizedProjectKey, 'ADMINISTER_PROJECTS')
      : false;
    const canAdminOverride =
      projectOverrideEnabled && isProjectAdmin && input.allowSelfApprovalOverride !== false;
    if (canAdminOverride) {
      usedAdminSelfApprovalOverride = true;
    } else {
      evaluation.canApprove = false;
      evaluation.blockReasons.push(
        !projectOverrideEnabled
          ? 'Four-Eyes Separation of Duties: the Permit Issuer must be a different Jira user from both the Permit Requester and the last Scope Editor. Enable "Allow single-user admin override" in Control Room (Project Admin only) if single-user override is required.'
          : 'Four-Eyes Separation of Duties: single-user self-approval override requires Jira ADMINISTER_PROJECTS permission and explicit confirmation.',
      );
    }
  }

  const resolvedActorLabel =
    (await resolveActorDisplayLabel({
      actorAccountId: input.actorAccountId,
      explicitActorName: input.actorName,
      jira,
      jiraIssue,
    })) || 'Jira Permit Coordinator';

  if (!evaluation.canApprove) {
    const keptPending: PermitRecord = { ...candidate, status: 'PENDING', issuedBy: undefined };
    const allPermits = await upsertProjectPermit(normalizedProjectKey, keptPending, storage);
    const lastSync = await jira.syncPermitState(normalizedIssueKey, keptPending, evaluation, {
      auditEvent: 'BLOCKED',
      actorName: resolvedActorLabel,
      note: evaluation.blockReasons.join(' | '),
    });

    return {
      approved: false,
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: keptPending,
        allPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        actorAccountId: input.actorAccountId,
        now,
        lastSync,
      })),
    };
  }

  const resolvedActor = resolvedActorLabel;
  const issuedPermit: PermitRecord = {
    ...candidate,
    status: 'ISSUED',
    issuedBy: resolvedActor,
  };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, issuedPermit, storage);

  // Post-write conflict re-check: fail closed if a concurrent write rendered the permit non-approvable
  const postWriteEvaluation = evaluatePermit(issuedPermit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  if (!postWriteEvaluation.canApprove) {
    const revertedPending: PermitRecord = { ...candidate, status: 'PENDING', issuedBy: undefined };
    const revertedPermits = await upsertProjectPermit(
      normalizedProjectKey,
      revertedPending,
      storage,
    );
    const lastSync = await jira.syncPermitState(
      normalizedIssueKey,
      revertedPending,
      postWriteEvaluation,
      {
        auditEvent: 'BLOCKED',
        actorName: resolvedActor,
        note: `Concurrent SIMOPS conflict detected on post-write verification: ${postWriteEvaluation.blockReasons.join(' | ')}`,
      },
    );
    return {
      approved: false,
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: revertedPending,
        allPermits: revertedPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        actorAccountId: input.actorAccountId,
        now,
        lastSync,
      })),
    };
  }

  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, issuedPermit, postWriteEvaluation, {
      auditEvent: 'ISSUED',
      actorName: resolvedActor,
      note: usedAdminSelfApprovalOverride
        ? 'ADMIN_SELF_APPROVAL_OVERRIDE: Issued by requester under explicit Project Admin single-user override.'
        : undefined,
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

  return {
    approved: true,
    ...(await buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: issuedPermit,
      allPermits,
      facility,
      settings,
      jiraIssue,
      jira,
      actorAccountId: input.actorAccountId,
      now,
      lastSync,
    })),
  };
}

export async function applySafeWindow(
  input: ApplySafeWindowInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState & { rescheduled: boolean; rejectionReason?: string }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const normalizedProjectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(
    jira,
    normalizedIssueKey,
    normalizedProjectKey,
    'reschedule a permit',
  );

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit ${normalizedIssueKey} is not configured yet.`);
  }

  if (existing.status === 'CANCELLED') {
    return {
      rescheduled: false,
      rejectionReason:
        'Cancelled permits cannot be rescheduled. Reopen the permit explicitly via Save Permit Parameters before selecting a new window.',
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        actorAccountId: input.actorAccountId,
        now,
      })),
    };
  }

  const rescheduleActorId = sanitizeActorAccountId(input.actorAccountId);
  const resolvedActor = await resolveActorDisplayLabel({
    actorAccountId: rescheduleActorId,
    explicitActorName: input.actorName,
    jira,
    jiraIssue,
  });

  const rescheduleEditorSet = new Set<string>(existing.scopeEditorAccountIds ?? []);
  if (existing.lastScopeEditedByAccountId) {
    rescheduleEditorSet.add(existing.lastScopeEditedByAccountId);
  }
  if (rescheduleActorId) {
    rescheduleEditorSet.add(rescheduleActorId);
  }

  // Re-verify candidate window deterministically before mutating anything;
  // rescheduling changes permit temporal scope, resets physical pre-work verifications & supervisor
  // sign-off (HSG250), and records the rescheduling user as last scope editor for Four-Eyes (H4).
  const proposed: PermitRecord = {
    ...existing,
    startTime: boundedString(input.startTime, 64),
    endTime: boundedString(input.endTime, 64),
    status: 'PENDING',
    completedChecklistIds: [],
    supervisorSignOff: false,
    supervisorName: undefined,
    issuedBy: undefined,
    mitigationNotes: '',
    lastScopeEditedByAccountId: rescheduleActorId || existing.lastScopeEditedByAccountId,
    lastScopeEditedByDisplayName: rescheduleActorId
      ? resolvedActor
      : existing.lastScopeEditedByDisplayName,
    scopeEditorAccountIds: Array.from(rescheduleEditorSet),
  };

  const preCheck = evaluatePermit(proposed, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const endMs = Date.parse(proposed.endTime);
  const isExpiredWindow = Number.isNaN(endMs) || endMs <= now.getTime();
  const blockedByRestrictedPolicy =
    Boolean(input.requireClearOnly) && preCheck.simopsStatus === 'RESTRICTED';
  if (
    preCheck.simopsStatus === 'PROHIBITED' ||
    preCheck.simopsStatus === 'INVALID' ||
    blockedByRestrictedPolicy ||
    isExpiredWindow
  ) {
    const expiryReason = isExpiredWindow
      ? 'Proposed shift window has already expired (endTime <= current UTC time).'
      : '';
    const restrictedReason = blockedByRestrictedPolicy
      ? 'Only verified conflict-free (CLEAR) slots are allowed under this policy; RESTRICTED slots must be reviewed and applied in the Jira SafeGate panel.'
      : '';
    const combinedReasons = [expiryReason, restrictedReason, ...preCheck.blockReasons]
      .filter(Boolean)
      .join(' ');
    return {
      rescheduled: false,
      rejectionReason: `Proposed window is not safe (${isExpiredWindow ? 'EXPIRED' : preCheck.simopsStatus}): ${combinedReasons}`,
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        actorAccountId: input.actorAccountId,
        now,
      })),
    };
  }

  const allPermits = await upsertProjectPermit(normalizedProjectKey, proposed, storage);
  const slotStatusLabel =
    preCheck.simopsStatus === 'RESTRICTED'
      ? 'RESTRICTED slot (requires mitigation controls, checklist re-verification & named supervisor sign-off)'
      : 'verified conflict-free (CLEAR) slot (physical pre-work checklist re-verification required)';
  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, proposed, preCheck, {
      auditEvent: 'RESCHEDULED',
      actorName: resolvedActor,
      note: `Previous window ${existing.startTime}–${existing.endTime} moved to ${slotStatusLabel}: ${proposed.startTime}–${proposed.endTime}.`,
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

  return {
    rescheduled: true,
    ...(await buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: proposed,
      allPermits,
      facility,
      settings,
      jiraIssue,
      jira,
      actorAccountId: input.actorAccountId,
      now,
      lastSync,
    })),
  };
}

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

  const facility = getEffectiveFacility(settings);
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

  const cancelled: PermitRecord = { ...existing, status: 'CANCELLED' };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, cancelled, storage);
  const evaluation = evaluatePermit(cancelled, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, cancelled, evaluation, {
      auditEvent: 'CANCELLED',
      actorName: resolvedActor,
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
    actorAccountId: input.actorAccountId,
    now,
    lastSync,
  });
}

// Keep these imports/types visible to callers that import the service module directly.
export type ServiceStorageAdapter = StorageAdapter;
export type ServiceSafeWindow = SafeWindowSlot;
export type ServiceFacility = FacilityConfig;
export type ServiceHazard = HazardClass;
export type ServiceJiraIssue = JiraIssueSnapshot;
export type ServiceJiraSync = JiraSyncResult;