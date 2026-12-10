import { evaluatePermit, isPermitEffectivelyExpired, PermitRecord } from '../core';
import {
  AUTHENTICATED_SUPERVISOR_REASON,
  evaluatePermitGas,
  hasAuthenticatedSupervisor,
} from './failSafe';
import { describeWindowEnded, SELF_APPROVAL_DEVIATES_DISCLOSURE } from '../core/display';
import { getEffectiveFacility } from './facilityService';
import { getFourEyesActors, sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { applyEvidenceGates, buildIssueState, resyncAffectedNeighbors } from './issueState';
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

  // F-08 (v3.9.0): the supervisor sign-off is never taken from this request. Only the
  // supervisor's own sign-off (signOffAsSupervisor) sets it, and a change to the mitigation notes
  // here voids it, because the supervisor signed off on the notes as they were.
  const nextMitigation =
    input.mitigationNotes !== undefined
      ? boundedString(input.mitigationNotes, 2000)
      : (existing.mitigationNotes ?? '');
  const mitigationChanged = nextMitigation.trim() !== (existing.mitigationNotes ?? '').trim();
  const candidate: PermitRecord = {
    ...existing,
    completedChecklistIds: Array.from(new Set(input.completedChecklistIds)),
    ...(mitigationChanged
      ? {
          supervisorSignOff: false,
          supervisorName: undefined,
          supervisorAccountId: undefined,
          supervisorSignedAt: undefined,
          supervisorSelfOverride: undefined,
        }
      : {}),
    mitigationNotes: nextMitigation,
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
      describeWindowEnded(candidate.endTime),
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
  // and an isolation / LOTO reference where the work depends on isolation. v3.9.0: tests taken
  // before the last Emergency Stop are void (F-03), and a permit issued ahead of its window needs
  // a test that is still within the validity when the window opens (F-09).
  const gasEvaluation = evaluatePermitGas(candidate, settings, now.getTime(), emergencyStop, {
    measureAtStart: true,
  });
  applyEvidenceGates(evaluation, candidate, gasEvaluation);

  if (evaluation.simopsStatus === 'RESTRICTED') {
    if (!hasAuthenticatedSupervisor(candidate)) {
      evaluation.canApprove = false;
      evaluation.blockReasons.push(AUTHENTICATED_SUPERVISOR_REASON);
    }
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

  // F-08: requester, Shift Supervisor and issuer are three people. The supervisor may also
  // issue only under the audited single-user admin override.
  if (
    evaluation.simopsStatus === 'RESTRICTED' &&
    candidate.supervisorAccountId &&
    normalizedActorAccountId &&
    candidate.supervisorAccountId === normalizedActorAccountId
  ) {
    const overrideOn = Boolean(settings.allowSingleUserAdminOverride);
    const isAdmin = overrideOn
      ? await jira.checkProjectPermission(normalizedProjectKey, 'ADMINISTER_PROJECTS')
      : false;
    if (overrideOn && isAdmin && input.allowSelfApprovalOverride !== false) {
      usedAdminSelfApprovalOverride = true;
    } else {
      evaluation.canApprove = false;
      evaluation.blockReasons.push(
        'The Shift Supervisor who signed off cannot also issue this permit: ask another Jira user to issue it.',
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
      nowMs: now.getTime(),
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
        nowMs: now.getTime(),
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
        overrideReason: `Single-user admin override used to issue ${normalizedIssueKey} (issuer is also the requester or a scope editor). ${SELF_APPROVAL_DEVIATES_DISCLOSURE}`,
      },
      storage,
    );
  }
  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, issuedPermit, postWriteEvaluation, {
      auditEvent: 'ISSUED',
      actorName: resolvedActor,
      nowMs: now.getTime(),
      zoneName,
      note: usedAdminSelfApprovalOverride
        ? `ADMIN_SELF_APPROVAL_OVERRIDE: Issued by requester under explicit Project Admin single-user override. ${SELF_APPROVAL_DEVIATES_DISCLOSURE}`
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
