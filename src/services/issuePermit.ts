import {
  evaluateGasReadings,
  evaluatePermit,
  isolationReferenceRequired,
  isPermitEffectivelyExpired,
  PermitRecord,
  resolveProfile,
} from '../core';
import { getEffectiveFacility } from './facilityService';
import { getFourEyesActors, sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertIssueEditAccess } from './permissions';
import { ApprovePermitInput, IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  appendConfigAuditEntry,
  forgeKvsAdapter,
  getEmergencyStopState,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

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

  const [settings, existingPermits, emergencyStop] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    getEmergencyStopState(normalizedProjectKey, storage),
  ]);

  const facility = await getEffectiveFacility(settings, storage);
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
    isolationReference:
      input.isolationReference !== undefined
        ? boundedString(input.isolationReference, 300) || undefined
        : existing.isolationReference,
  };

  // Deterministic safety invariant: ONLY src/core/evaluatePermit can authorize issuance
  const evaluation = evaluatePermit(candidate, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const isExpiredWindow = isPermitEffectivelyExpired(candidate, now.getTime());
  if (isExpiredWindow) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(
      'Permit shift window has already expired (endTime <= current UTC time). Reschedule to a future window before issuing.',
    );
  }

  // Emergency Stop is a project-wide brake: no permit may be issued until a Project Admin
  // acknowledges it in the Control Room (the same state that shows the red banner there).
  if (emergencyStop?.active) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(
      `Emergency Stop is ACTIVE for this project (${emergencyStop.reason}). Permits cannot be issued until a Project Admin acknowledges it in the Control Room.`,
    );
  }

  // Evidence gates (v3.7.0): a recent in-limit atmospheric test for hot work / confined space,
  // and an isolation / LOTO reference where the work depends on isolation.
  const gasEvaluation = evaluateGasReadings(
    candidate,
    resolveProfile(settings.parameterOverrides),
    now.getTime(),
  );
  if (!gasEvaluation.ok) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(...gasEvaluation.blockReasons);
  }
  if (
    isolationReferenceRequired(candidate.hazards) &&
    (candidate.isolationReference ?? '').trim().length < 3
  ) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(
      'Record the isolation / LOTO reference (lockbox ID, isolation certificate or tag numbers) before issuing a LOTO, line-break or confined-space permit.',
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

  // Four-Eyes Separation of Duties: the Issuing Authority must differ from BOTH the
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
      ...withIssueBlockReasons(
        await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: keptPending,
        allPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        storage,
        actorAccountId: input.actorAccountId,
        now,
        lastSync,
        }),
        evaluation.blockReasons,
      ),
    };
  }

  const resolvedActor = resolvedActorLabel;
  const issuedPermit: PermitRecord = {
    ...candidate,
    status: 'ISSUED',
    issuedBy: resolvedActor,
    revokedAt: undefined,
    lastSavedAt: undefined,
    lastSaveResetNotice: undefined,
  };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, issuedPermit, storage);

  // Post-write conflict re-check: fail closed if a concurrent write rendered the permit non-approvable,
  // including an Emergency Stop triggered after the first read (T07).
  const [postWriteEvaluation, stopAfterWrite] = await Promise.all([
    Promise.resolve(
      evaluatePermit(issuedPermit, allPermits, facility, {
        bufferMinutes: settings.bufferMinutes,
      }),
    ),
    getEmergencyStopState(normalizedProjectKey, storage),
  ]);
  if (stopAfterWrite?.active) {
    postWriteEvaluation.canApprove = false;
    postWriteEvaluation.blockReasons.push(
      `Emergency Stop was triggered while this permit was being issued (${stopAfterWrite.reason}). The permit stays PENDING.`,
    );
  }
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
      ...withIssueBlockReasons(
        await buildIssueState({
          issueKey: normalizedIssueKey,
          projectKey: normalizedProjectKey,
          permit: revertedPending,
          allPermits: revertedPermits,
          facility,
          settings,
          jiraIssue,
          jira,
          storage,
          actorAccountId: input.actorAccountId,
          now,
          lastSync,
        }),
        postWriteEvaluation.blockReasons,
      ),
    };
  }

  const zoneName = facility.zones.find((z) => z.id === issuedPermit.zoneId)?.name;
  if (usedAdminSelfApprovalOverride) {
    await appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: normalizedActorAccountId || 'unknown',
        actorDisplayName: resolvedActor,
        eventType: 'SELF_APPROVAL_OVERRIDE_USED',
        previousPresetId: settings.presetId,
        nextPresetId: settings.presetId,
        previousBufferMinutes: settings.bufferMinutes,
        nextBufferMinutes: settings.bufferMinutes,
        overrideReason: `Single-user admin override used to issue ${normalizedIssueKey} (issuer is also the requester or a scope editor)`,
      },
      storage,
    );
  }
  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, issuedPermit, postWriteEvaluation, {
      auditEvent: 'ISSUED',
      actorName: resolvedActor,
      zoneName,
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
      storage,
      actorAccountId: input.actorAccountId,
      now,
      lastSync,
    })),
  };
}

/**
 * The panel state re-evaluates the permit from storage; issuance-time reasons (Four-Eyes,
 * Emergency Stop, gas test, isolation reference) are added so the panel shows why issuing failed.
 */
function withIssueBlockReasons(state: IssuePermitState, reasons: string[]): IssuePermitState {
  if (!state.evaluation || reasons.length === 0) return state;
  const merged = Array.from(new Set([...state.evaluation.blockReasons, ...reasons]));
  return { ...state, evaluation: { ...state.evaluation, canApprove: false, blockReasons: merged } };
}
