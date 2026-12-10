import {
  evaluateGasReadings,
  evaluatePermit,
  FacilityConfig,
  isolationReferenceRequired,
  resolveProfile,
  isPermitEffectivelyExpired,
  isSyntheticDemoKey,
  PermitRecord,
  SafeWindowSlot,
} from '../core';
import { describeWindowEnded } from '../core/display';
import { inferDraftFromIssueTitle } from './draftInference';
import {
  AUTHENTICATED_SUPERVISOR_REASON,
  evaluatePermitGas,
  hasAuthenticatedSupervisor,
  issuedPermitRevocationReasons,
  stampWorkStarted,
} from './failSafe';
import { getEffectiveFacility } from './facilityService';
import {
  DEMO_REQUESTER_SENTINEL,
  getFourEyesActors,
  sanitizeActorAccountId,
} from './fourEyes';
import { boundedString, classifyGovernanceWarning } from './governance';
import {
  computeDesiredLabels,
  forgeJiraSyncAdapter,
  JiraIssueSnapshot,
  JiraSyncAdapter,
  JiraSyncResult,
  managedLabelsMatch,
} from './jiraSync';
import { isWorkActiveInJira } from './jiraStatus';
import { assertProjectPermission } from './permissions';
import { cloneWindowFor } from './cloneWindow';
import { clampEarliestStartToNow, findSafeWindowWithRestrictedFallback } from './safeWindows';
import { FourEyesStatus, IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  deriveProjectKeyFromIssueKey,
  forgeKvsAdapter,
  getEmergencyStopState,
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

type GasEvaluation = ReturnType<typeof evaluateGasReadings>;
type PermitEvaluation = ReturnType<typeof evaluatePermit>;

export const ISOLATION_REFERENCE_BLOCK_REASON =
  'Record the isolation / LOTO reference (lockbox ID, isolation certificate or tag numbers) before issuing a LOTO, line-break or confined-space permit.';

/**
 * Evidence gates (v3.7.0) applied identically by the issue panel / MCP state and by the server
 * issue path (P-06: every surface shows the same verdict): a recent in-limit atmospheric test for
 * hot work / confined space, and an isolation / LOTO reference where the work depends on isolation.
 */
export function applyEvidenceGates(
  evaluation: PermitEvaluation,
  permit: PermitRecord,
  gasEvaluation: GasEvaluation,
): void {
  if (!gasEvaluation.ok) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(...gasEvaluation.blockReasons);
  }
  if (
    isolationReferenceRequired(permit.hazards) &&
    (permit.isolationReference ?? '').trim().length < 3
  ) {
    evaluation.canApprove = false;
    evaluation.blockReasons.push(ISOLATION_REFERENCE_BLOCK_REASON);
  }
}

export async function buildIssueState(params: {
  issueKey: string;
  projectKey: string;
  permit: PermitRecord | null;
  allPermits: PermitRecord[];
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  jiraIssue: JiraIssueSnapshot | null;
  jira: JiraSyncAdapter;
  /** Storage used to read the project Emergency Stop so every panel response carries it. */
  storage?: StorageAdapter;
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
    storage,
    actorAccountId,
    now,
    lastSync,
  } = params;

  const activeStop = await getEmergencyStopState(projectKey, storage ?? forgeKvsAdapter);
  const emergencyStop = activeStop?.active ? activeStop : null;

  const suggestedDraft = inferDraftFromIssueTitle(
    jiraIssue?.summary ?? issueKey,
    facility,
    allPermits,
    now,
    settings.bufferMinutes,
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
      emergencyStop,
      totalProjectPermits: allPermits.length,
      parameterProfile: resolveProfile(settings.parameterOverrides),
      lastSync,
    };
  }

  const rawEvaluation = evaluatePermit(permit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  // v3.9.0: tests before the last Emergency Stop are void (F-03); before issue, the age is
  // measured when the window opens (F-09), as the issue path does.
  const gasEvaluation = evaluatePermitGas(permit, settings, now.getTime(), activeStop, {
    measureAtStart: permit.status !== 'ISSUED',
  });

  if (permit.status !== 'ISSUED' && permit.status !== 'CANCELLED') {
    applyEvidenceGates(rawEvaluation, permit, gasEvaluation);
    if (isPermitEffectivelyExpired(permit, now.getTime())) {
      rawEvaluation.canApprove = false;
      rawEvaluation.blockReasons.push(
        describeWindowEnded(permit.endTime),
      );
    }
    if (rawEvaluation.simopsStatus === 'RESTRICTED' && !hasAuthenticatedSupervisor(permit)) {
      rawEvaluation.canApprove = false;
      rawEvaluation.blockReasons.push(AUTHENTICATED_SUPERVISOR_REASON);
    }
    if (emergencyStop) {
      rawEvaluation.canApprove = false;
      rawEvaluation.blockReasons.push(
        `Emergency Stop is ACTIVE for this project (${emergencyStop.reason}). Permits cannot be issued until a Project Admin acknowledges it in the Control Room.`,
      );
    }
  }

  // Enforce Jira Issue Security Level visibility on conflicting neighbor tickets
  const realConflictKeys = [...rawEvaluation.conflicts, ...(rawEvaluation.advisories ?? [])]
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
  if ((requesterId || scopeEditorId || blockedIds.size > 0) && normalizedActor) {
    const isSelfRequester = Boolean(
      requesterId &&
        requesterId.toLowerCase() !== DEMO_REQUESTER_SENTINEL &&
        requesterId === normalizedActor,
    );
    const isScopeEditor = Boolean(
      (scopeEditorId &&
        scopeEditorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL &&
        scopeEditorId === normalizedActor) ||
        (permit.scopeEditorAccountIds ?? []).some(
          (editorId) =>
            editorId &&
            editorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL &&
            editorId === normalizedActor,
        ),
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
  const hasPairwiseConflict = evaluation.conflicts.some(
    (c) => c.source !== 'INTRINSIC_ZONE' && c.source !== 'INTRA_PERMIT',
  );
  if (
    (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'RESTRICTED') &&
    hasPairwiseConflict
  ) {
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

  // Cancelled permits have no conflict panel, but "Clone as New Permit" needs a conflict-free
  // window to propose (E14). The first such slot is returned in safeWindows.
  if (permit.status === 'CANCELLED') {
    const cloneSlot = cloneWindowFor(permit, allPermits, facility, now, settings.bufferMinutes);
    if (cloneSlot) {
      const durMs = Date.parse(cloneSlot.endTime) - Date.parse(cloneSlot.startTime);
      safeWindows = [
        {
          startTime: cloneSlot.startTime,
          endTime: cloneSlot.endTime,
          durationMinutes: Math.round(durMs / 60000),
          simopsStatus: 'CLEAR',
        },
      ];
    }
  }

  const permitZoneName = facility.zones.find((z) => z.id === permit.zoneId)?.name;
  const classifiedWarning = classifyGovernanceWarning(permit, evaluation, jiraIssue, now, {
    startWindowPolicy: settings.startWindowPolicy,
    zoneName: permitZoneName,
  });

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
    governanceWarning: classifiedWarning?.message ?? null,
    governanceWarningCategory: classifiedWarning?.category ?? null,
    ...(permit.status === 'PENDING' &&
    permit.lastSavedAt &&
    now.getTime() - Date.parse(permit.lastSavedAt) < 60_000
      ? {
          recentSave: {
            savedAt: permit.lastSavedAt,
            checklistResetNotice: permit.lastSaveResetNotice,
          },
        }
      : {}),
    fourEyes,
    emergencyStop,
    totalProjectPermits: allPermits.length,
    parameterProfile: resolveProfile(settings.parameterOverrides),
    gasEvaluation,
    isolationRequired: isolationReferenceRequired(permit.hazards),
    lastSync,
  };
}

/**
 * Re-synchronizes Jira labels and safegate.simops issue properties for any active neighbor
 * permit whose SIMOPS status or conflict set changed as a result of mutating `changedIssueKey`.
 */
export async function resyncAffectedNeighbors(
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
  input: { issueKey: string; projectKey?: string; actorAccountId?: string; readOnly?: boolean },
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

  const [settings, initialPermits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  let allPermits = initialPermits;
  const facility = await getEffectiveFacility(settings, storage);
  let permit = allPermits.find((p) => p.issueKey === normalizedIssueKey) ?? null;

  // Reconcile stale ISSUED permits that lost clearance (e.g., after a partial topology update)
  // and re-sync safegate.simops issue property & managed labels on panel load.
  // Skipped when readOnly=true (e.g. read-only MCP tool invocations).
  let lastSync: JiraSyncResult | undefined;
  let labelsReconciledOnLoad = false;
  if (permit && !input.readOnly) {
    let rawEval = evaluatePermit(permit, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
    let wasAutoRevoked = false;
    let autoRevokeReasons: string[] = [];

    // v3.9.0: an ISSUED permit whose ticket is In Progress records the start of work once, so a
    // later revocation or cancellation keeps the zone held even if work began before the window.
    if (permit.status === 'ISSUED' && !permit.workStartedAt && isWorkActiveInJira(jiraIssue)) {
      try {
        const fresh = await stampWorkStarted(
          projectKey,
          normalizedIssueKey,
          storage,
          now.toISOString(),
        );
        if (fresh) {
          permit = fresh;
          allPermits = allPermits.map((p) => (p.issueKey === fresh.issueKey ? fresh : p));
        }
      } catch {
        // Best effort: the validator also records it when it lets the ticket start.
      }
    }

    if (permit.status === 'ISSUED' && !isPermitEffectivelyExpired(permit, now.getTime())) {
      // v3.9.0: the same checks as every other revocation path (conflicts, authenticated
      // supervisor for RESTRICTED, atmosphere out of limits), so the panel and the validator agree.
      const reconcileStop = await getEmergencyStopState(projectKey, storage);
      const reasons = issuedPermitRevocationReasons(
        permit,
        allPermits,
        facility,
        settings,
        now.getTime(),
        reconcileStop,
      );
      if (reasons.length > 0) {
        autoRevokeReasons = reasons;
        const downgraded: PermitRecord = {
          ...permit,
          status: 'PENDING',
          issuedBy: undefined,
          revokedAt: now.toISOString(),
          lastSavedAt: undefined,
          lastSaveResetNotice: undefined,
        };
        try {
          allPermits = await upsertProjectPermit(projectKey, downgraded, storage);
          permit = allPermits.find((p) => p.issueKey === normalizedIssueKey) ?? downgraded;
          rawEval = evaluatePermit(permit, allPermits, facility, {
            bufferMinutes: settings.bufferMinutes,
          });
          wasAutoRevoked = true;
        } catch {
          // Best-effort KVS reconciliation; live workflow gate still blocks transitions.
        }
      }
    }

    if (!isSyntheticDemoKey(normalizedIssueKey)) {
      // F-12: the Jira issue view loads its labels before this panel reconciles them. When the
      // stored labels were stale (e.g. ptw-issued on a naturally expired permit), say so, so the
      // panel can ask Jira to refresh the issue view once.
      const labelsWereStale = !managedLabelsMatch(
        jiraIssue.labels ?? [],
        computeDesiredLabels(permit, rawEval, now.getTime(), {
          isInProgressInJira: isWorkActiveInJira(jiraIssue),
        }),
      );
      try {
        lastSync = await jira.syncPermitState(normalizedIssueKey, permit, rawEval, {
          nowMs: now.getTime(),
          isInProgressInJira: isWorkActiveInJira(jiraIssue),
          ...(wasAutoRevoked
            ? {
                auditEvent: 'REVOKED' as const,
                actorName: 'SafeGate System Reconciliation',
                note: `Auto-downgraded from ISSUED to PENDING on panel reconciliation: ${autoRevokeReasons.join(' | ')}`,
              }
            : {}),
        });
        labelsReconciledOnLoad = labelsWereStale && lastSync?.labelsSynced !== false;
      } catch {
        // Best-effort reconciliation; read-only viewers still see the authoritative KVS state.
      }
    }
  }

  const state = await buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey,
    permit,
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
  return { ...state, labelsReconciledOnLoad };
}
