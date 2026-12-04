import {
  evaluatePermit,
  findZone,
  getRequiredChecklist,
  HAZARD_CLASSES,
  HazardClass,
  isPermitEffectivelyExpired,
  PermitRecord,
  ProjectFacilitySettings,
  VALID_HAZARD_SET,
} from '../core';
import {
  boundedString,
  clampEarliestStartToNow,
  deriveProjectKeyFromIssueKey,
  findSafeWindowWithRestrictedFallback,
  forgeJiraSyncAdapter,
  getControlRoomState,
  getEffectiveFacility,
  getIssuePermitState,
  getProjectSettings,
  listProjectPermits,
  ServiceDeps,
} from '../services';
import {
  isRealJiraIssueKey,
  redactEvaluationConflicts,
  resolveIssueVisibility,
} from '../services/visibility';

function parseHazardsCsv(raw?: string): {
  validHazards: HazardClass[];
  unknownHazards: string[];
} {
  if (!raw || typeof raw !== 'string') {
    return { validHazards: [], unknownHazards: [] };
  }
  const tokens = Array.from(
    new Set(
      raw
        .split(/[,\s;]+/)
        .map((token) => token.trim().toUpperCase())
        .filter((token) => token.length > 0),
    ),
  );
  const validHazards = tokens.filter((token): token is HazardClass => VALID_HAZARD_SET.has(token));
  const unknownHazards = tokens.filter((token) => !VALID_HAZARD_SET.has(token));
  return { validHazards, unknownHazards };
}

export interface CheckPermitSafetyInput {
  issueKey?: string;
  projectKey?: string;
  zoneId?: string;
  hazards?: string;
  startTime?: string;
  endTime?: string;
}

export interface FindSafeWindowInput {
  issueKey?: string;
  projectKey?: string;
  zoneId?: string;
  hazards?: string;
  durationMinutes?: number;
  earliestStart?: string;
}

/** Upper bound on scheduled permits returned by the briefing, to keep the MCP payload small. */
const MAX_SCHEDULED_PERMITS = 50;

export interface GetSiteSafetyBriefingInput {
  projectKey: string;
}

export interface ForgeActionContext {
  accountId?: string;
  principal?: { accountId?: string } | string;
}

export interface ActionDeps extends ServiceDeps {
  actorAccountId?: string;
}

function extractActorAccountId(context?: ForgeActionContext): string | undefined {
  if (!context || typeof context !== 'object') return undefined;
  if (typeof context.accountId === 'string' && context.accountId.trim().length > 0) {
    return context.accountId.trim();
  }
  if (typeof context.principal === 'string' && context.principal.trim().length > 0) {
    return context.principal.trim();
  }
  if (
    context.principal &&
    typeof context.principal === 'object' &&
    typeof context.principal.accountId === 'string' &&
    context.principal.accountId.trim().length > 0
  ) {
    return context.principal.accountId.trim();
  }
  return undefined;
}

function formatActionError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stripAccountIdFromDisplayLabel(label?: string | null): string | null {
  if (!label || typeof label !== 'string') return null;
  const cleaned = label.replace(/\s*\([^)]+\)\s*$/, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function buildMcpSignOffPolicy(
  permit: PermitRecord | null | undefined,
  settings: ProjectFacilitySettings,
) {
  return {
    fourEyesRequired: true,
    issuerMustDifferFromRequesterAndScopeEditor: true,
    requestedByDisplayName: stripAccountIdFromDisplayLabel(permit?.requestedByDisplayName),
    lastScopeEditedByDisplayName: stripAccountIdFromDisplayLabel(
      permit?.lastScopeEditedByDisplayName,
    ),
    issuedByDisplayName: stripAccountIdFromDisplayLabel(permit?.issuedBy),
    projectAdminOverrideEnabled: Boolean(settings.allowSingleUserAdminOverride),
    mcpReadOnly: true,
    note: 'External MCP is intentionally read-only. Permit issuance requires independent human sign-off inside the Jira SafeGate panel under Four-Eyes Separation of Duties.',
  };
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Evaluates either an existing Jira issue permit or a proposed hypothetical work window
 * against the deterministic SafeGate SIMOPS engine.
 */
export async function checkPermitSafetyAction(
  payload: CheckPermitSafetyInput,
  deps: ActionDeps = {},
) {
  try {
    const issueKey = boundedString(payload?.issueKey, 64).toUpperCase();
    const explicitProject = boundedString(payload?.projectKey, 32).toUpperCase();
    const hasHypotheticalParams = Boolean(
      payload?.zoneId || payload?.hazards || payload?.startTime || payload?.endTime,
    );

    // Mode 1: Inspect an existing Jira issue permit
    if (issueKey && !hasHypotheticalParams) {
      const projectKey = explicitProject || deriveProjectKeyFromIssueKey(issueKey) || '';
      if (!projectKey) {
        return {
          ok: false,
          verdict: 'INVALID',
          deterministic: true,
          error: `Could not derive Jira project key from issue "${issueKey}". Provide a valid issueKey (e.g. PLAT-1).`,
        };
      }

      const state = await getIssuePermitState({ issueKey, projectKey, readOnly: true }, deps);
      if (!state.isConfigured || !state.permit || !state.evaluation) {
        return {
          ok: true,
          issueKey,
          projectKey,
          configured: false,
          verdict: 'INCOMPLETE',
          simopsStatus: 'INVALID',
          canApprove: false,
          deterministic: true,
          facility: state.facility.name,
          message: `Issue ${issueKey} is not yet configured with SafeGate permit parameters. Open the SafeGate SIMOPS panel on ${issueKey} to set zone, hazard classes, and UTC time window.`,
        };
      }

      const targetZone = findZone(state.facility, state.permit.zoneId);
      return {
        ok: true,
        issueKey,
        projectKey,
        configured: true,
        permitStatus: state.permit.status,
        zoneId: state.permit.zoneId,
        hazards: state.permit.hazards,
        windowUtc: {
          startTime: state.permit.startTime,
          endTime: state.permit.endTime,
        },
        verdict: state.evaluation.decision,
        simopsStatus: state.evaluation.simopsStatus,
        canApprove: state.evaluation.canApprove,
        deterministic: true,
        bufferMinutesApplied: state.evaluation.bufferMinutesApplied,
        intrinsicRestrictions: targetZone?.intrinsicRestrictions ?? [],
        conflicts: state.evaluation.conflicts.map((c) => ({
          conflictingIssueKey: c.conflictingIssueKey,
          conflictingTitle: c.conflictingTitle,
          conflictingZoneId: c.conflictingZoneId,
          severity: c.severity,
          relation: c.relation,
          reason: c.reason,
          overlapStart: c.overlapStart,
          overlapEnd: c.overlapEnd,
        })),
        requiredChecklist: state.evaluation.requiredChecklist.map((item) => ({
          id: item.id,
          hazard: item.hazard,
          label: item.label,
        })),
        missingChecklistIds: state.evaluation.missingChecklistIds,
        signOffPolicy: buildMcpSignOffPolicy(state.permit, state.settings),
        blockReasons: state.evaluation.blockReasons,
        governanceWarning: state.governanceWarning,
        suggestedSafeWindows: state.safeWindows,
        disclaimer:
          'Deterministic decision-support check (demonstration rules inspired by OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147, and NFPA 51B). Complements, and never replaces, certified e-PTW/LOTO or on-site gas testing.',
      };
    }

    // Mode 2: Pre-flight evaluation of proposed parameters before creating/editing a ticket
    const projectKey =
      explicitProject || (issueKey ? deriveProjectKeyFromIssueKey(issueKey) : null) || '';
    if (!projectKey) {
      return {
        ok: false,
        verdict: 'INCOMPLETE',
        deterministic: true,
        error:
          'Provide either an existing issueKey (e.g. PLAT-2) or projectKey + zoneId + hazards + startTime + endTime.',
      };
    }

    const jira = deps.jira ?? forgeJiraSyncAdapter;
    const canBrowse = await jira.checkProjectPermission(projectKey, 'BROWSE_PROJECTS');
    if (!canBrowse) {
      return {
        ok: false,
        mode: 'PRE_FLIGHT',
        projectKey,
        verdict: 'INCOMPLETE',
        deterministic: true,
        error: `Access denied: missing Jira BROWSE_PROJECTS permission on project "${projectKey}".`,
      };
    }

    const [settings, existingPermits] = await Promise.all([
      getProjectSettings(projectKey, deps.storage),
      listProjectPermits(projectKey, deps.storage),
    ]);
    const facility = await getEffectiveFacility(settings, deps.storage);

    // Issue visibility guard: if a real issueKey is supplied in pre-flight mode, verify the caller
    // can view that Jira issue before inheriting any stored fields from KVS.
    if (issueKey && isRealJiraIssueKey(issueKey)) {
      const visibleIssue = await jira.fetchIssue(issueKey);
      if (!visibleIssue) {
        return {
          ok: false,
          mode: 'PRE_FLIGHT',
          projectKey,
          verdict: 'INCOMPLETE',
          deterministic: true,
          error: `Access denied or issue not found: unable to read Jira issue "${issueKey}".`,
        };
      }
      if (
        visibleIssue.projectKey &&
        visibleIssue.projectKey.trim().toUpperCase() !== projectKey
      ) {
        return {
          ok: false,
          mode: 'PRE_FLIGHT',
          projectKey,
          verdict: 'INCOMPLETE',
          deterministic: true,
          error: `Cross-project issue access denied: issue "${issueKey}" does not belong to project "${projectKey}".`,
        };
      }
    }

    const existing = issueKey
      ? existingPermits.find((permit) => permit.issueKey === issueKey)
      : undefined;
    const parsedInputHazards =
      payload?.hazards !== undefined ? parseHazardsCsv(payload.hazards) : null;
    if (parsedInputHazards && parsedInputHazards.unknownHazards.length > 0) {
      return {
        ok: false,
        mode: 'PRE_FLIGHT',
        projectKey,
        facility: facility.name,
        verdict: 'INCOMPLETE',
        simopsStatus: 'INVALID',
        canApprove: false,
        deterministic: true,
        validationErrors: [
          {
            code: 'INVALID_HAZARD',
            field: 'hazards',
            message: `Unknown hazard class(es): ${parsedInputHazards.unknownHazards.join(', ')}. Valid hazards: ${HAZARD_CLASSES.join(', ')}.`,
          },
        ],
        error: `Fail-closed rejection — unknown hazard class(es): ${parsedInputHazards.unknownHazards.join(', ')}. Valid hazards: ${HAZARD_CLASSES.join(', ')}.`,
      };
    }

    // Partial hypothetical overrides inherit every omitted field from the existing permit.
    const candidate: PermitRecord = {
      id: issueKey || 'PROPOSED',
      issueKey: issueKey || 'PROPOSED',
      title: existing?.title ?? 'Proposed Permit Pre-Flight Check',
      zoneId: payload?.zoneId?.trim().toUpperCase() || existing?.zoneId || '',
      hazards: parsedInputHazards
        ? parsedInputHazards.validHazards
        : (existing?.hazards ?? []),
      startTime: payload?.startTime?.trim() || existing?.startTime || '',
      endTime: payload?.endTime?.trim() || existing?.endTime || '',
      // This is a proposed-scope pre-flight: physical verifications must be re-established
      // after any hypothetical change, so do not inherit lifecycle/checklist/sign-off state.
      status: 'PENDING',
      completedChecklistIds: [],
    };

    const rawEvaluation = evaluatePermit(candidate, existingPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
    const realConflictKeys = rawEvaluation.conflicts
      .map((c) => c.conflictingIssueKey)
      .filter((k) => k !== candidate.issueKey && isRealJiraIssueKey(k));
    const { visibleKeys } =
      realConflictKeys.length > 0
        ? await resolveIssueVisibility(realConflictKeys, jira)
        : { visibleKeys: null };
    const evaluation = redactEvaluationConflicts(rawEvaluation, candidate.issueKey, visibleKeys);

    let suggestedSafeWindows: ReturnType<typeof findSafeWindowWithRestrictedFallback> = [];
    const hasPairwiseConflict = evaluation.conflicts.some(
      (c) => c.source !== 'INTRINSIC_ZONE' && c.source !== 'INTRA_PERMIT',
    );
    if (
      (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'RESTRICTED') &&
      hasPairwiseConflict
    ) {
      const startMs = Date.parse(candidate.startTime);
      const endMs = Date.parse(candidate.endTime);
      const durationMinutes =
        !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
          ? Math.round((endMs - startMs) / 60000)
          : 120;
      const now = deps.now ? deps.now() : new Date();
      suggestedSafeWindows = findSafeWindowWithRestrictedFallback(
        {
          zoneId: candidate.zoneId,
          hazards: candidate.hazards,
          durationMinutes,
          earliestStart: clampEarliestStartToNow(candidate.startTime, now),
          bufferMinutes: settings.bufferMinutes,
          excludePermitId: issueKey || undefined,
          maxSuggestions: 3,
        },
        existingPermits,
        facility,
      );
    }

    const targetZone = findZone(facility, candidate.zoneId);
    return {
      ok: true,
      mode: 'PRE_FLIGHT',
      projectKey,
      facility: facility.name,
      verdict: evaluation.decision,
      simopsStatus: evaluation.simopsStatus,
      canApprove: evaluation.canApprove,
      deterministic: true,
      bufferMinutesApplied: evaluation.bufferMinutesApplied,
      intrinsicRestrictions: targetZone?.intrinsicRestrictions ?? [],
      validationErrors: evaluation.validationErrors,
      conflicts: evaluation.conflicts,
      blockReasons: evaluation.blockReasons,
      requiredChecklistCount: evaluation.requiredChecklist.length,
      requiredChecklist: evaluation.requiredChecklist.map((item) => ({
        id: item.id,
        hazard: item.hazard,
        label: item.label,
      })),
      signOffPolicy: buildMcpSignOffPolicy(existing ?? null, settings),
      suggestedSafeWindows,
    };
  } catch (err) {
    return {
      ok: false,
      verdict: 'INCOMPLETE',
      deterministic: true,
      error: formatActionError(err),
    };
  }
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Computes earliest conflict-free execution slots via deterministic interval sweep.
 */
export async function findSafeWindowAction(
  payload: FindSafeWindowInput,
  deps: ActionDeps = {},
) {
  try {
    const issueKey = boundedString(payload?.issueKey, 64).toUpperCase();
    const explicitProject = boundedString(payload?.projectKey, 32).toUpperCase();
    const projectKey =
      explicitProject || (issueKey ? deriveProjectKeyFromIssueKey(issueKey) : null) || '';

    if (!projectKey) {
      return {
        ok: false,
        deterministic: true,
        error:
          'Provide an existing issueKey (e.g. PLAT-2) or projectKey with zoneId, hazards, and durationMinutes.',
        windows: [],
      };
    }

    const jira = deps.jira ?? forgeJiraSyncAdapter;
    const canBrowse = await jira.checkProjectPermission(projectKey, 'BROWSE_PROJECTS');
    if (!canBrowse) {
      return {
        ok: false,
        deterministic: true,
        error: `Access denied: missing Jira BROWSE_PROJECTS permission on project "${projectKey}".`,
        windows: [],
      };
    }

    // Issue Security Level visibility guard: fail closed before reading stored KVS permit
    // fields (zoneId, hazards, duration) when a real Jira issueKey is referenced.
    if (issueKey && isRealJiraIssueKey(issueKey)) {
      const visibleIssue = await jira.fetchIssue(issueKey);
      if (!visibleIssue) {
        return {
          ok: false,
          deterministic: true,
          error: `Access denied or issue not found: unable to read Jira issue "${issueKey}".`,
          windows: [],
        };
      }
      if (
        visibleIssue.projectKey &&
        visibleIssue.projectKey.trim().toUpperCase() !== projectKey
      ) {
        return {
          ok: false,
          deterministic: true,
          error: `Cross-project issue access denied: issue "${issueKey}" does not belong to project "${projectKey}".`,
          windows: [],
        };
      }
    }

    const [settings, existingPermits] = await Promise.all([
      getProjectSettings(projectKey, deps.storage),
      listProjectPermits(projectKey, deps.storage),
    ]);
    const facility = await getEffectiveFacility(settings, deps.storage);
    const existing = issueKey ? existingPermits.find((p) => p.issueKey === issueKey) : undefined;

    const zoneId = boundedString(payload?.zoneId, 64).toUpperCase() || existing?.zoneId || '';
    const parsedInputHazards = payload?.hazards ? parseHazardsCsv(payload.hazards) : null;
    if (parsedInputHazards && parsedInputHazards.unknownHazards.length > 0) {
      return {
        ok: false,
        deterministic: true,
        error: `Fail-closed rejection — unknown hazard class(es): ${parsedInputHazards.unknownHazards.join(', ')}. Valid hazards: ${HAZARD_CLASSES.join(', ')}.`,
        windows: [],
      };
    }
    const hazards = parsedInputHazards ? parsedInputHazards.validHazards : (existing?.hazards ?? []);
    const now = deps.now ? deps.now() : new Date();
    const requestedEarliestStart =
      boundedString(payload?.earliestStart, 64) || existing?.startTime || now.toISOString();
    const earliestStart = clampEarliestStartToNow(requestedEarliestStart, now);

    let durationMinutes = Number(payload?.durationMinutes);
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      if (existing) {
        const s = Date.parse(existing.startTime);
        const e = Date.parse(existing.endTime);
        durationMinutes =
          !Number.isNaN(s) && !Number.isNaN(e) && e > s ? Math.round((e - s) / 60000) : 120;
      } else {
        durationMinutes = 120;
      }
    }

    if (!zoneId || hazards.length === 0) {
      return {
        ok: false,
        deterministic: true,
        error:
          'Missing zoneId or valid hazard classes. Valid hazards: HOT_WORK, FLAMMABLE_LINE, CONFINED_SPACE, ELECTRICAL_LOTO, OVERHEAD_CRANE, PRESSURE_NDT.',
        windows: [],
      };
    }

    const windows = findSafeWindowWithRestrictedFallback(
      {
        zoneId,
        hazards,
        durationMinutes,
        earliestStart,
        bufferMinutes: settings.bufferMinutes,
        excludePermitId: existing?.id,
        maxSuggestions: 3,
      },
      existingPermits,
      facility,
    );

    const targetZone = findZone(facility, zoneId);
    return {
      ok: true,
      projectKey,
      issueKey: issueKey || null,
      facility: facility.name,
      zoneId,
      hazards,
      durationMinutes,
      bufferMinutesApplied: settings.bufferMinutes,
      deterministic: true,
      intrinsicRestrictions: targetZone?.intrinsicRestrictions ?? [],
      requiredChecklist: getRequiredChecklist(hazards).map((item) => ({
        id: item.id,
        hazard: item.hazard,
        label: item.label,
      })),
      signOffPolicy: buildMcpSignOffPolicy(existing ?? null, settings),
      windows,
    };
  } catch (err) {
    return {
      ok: false,
      deterministic: true,
      error: formatActionError(err),
      windows: [],
    };
  }
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Generates the shift-handover safety briefing, active collisions, red zones, topology zones,
 * valid hazard classes, and governance alerts.
 */
export async function getSiteSafetyBriefingAction(
  payload: GetSiteSafetyBriefingInput,
  deps: ActionDeps = {},
) {
  try {
    const projectKey = boundedString(payload?.projectKey, 32).toUpperCase();
    if (!projectKey) {
      return {
        ok: false,
        deterministic: true,
        error: 'projectKey is required (for example, PLAT).',
      };
    }

    const room = await getControlRoomState({ projectKey }, deps);
    return {
      ok: true,
      deterministic: true,
      projectKey: room.projectKey,
      facility: room.facility.name,
      presetId: room.settings.presetId,
      bufferMinutes: room.settings.bufferMinutes,
      zones: room.facility.zones.map((z) => ({
        id: z.id,
        name: z.name,
        level: z.level,
        adjacentZones: z.adjacentZones,
        zonesBelow: z.zonesBelow,
        zonesAbove: z.zonesAbove,
        intrinsicRestrictions: z.intrinsicRestrictions ?? [],
      })),
      validHazardClasses: [...HAZARD_CLASSES],
      kpis: room.kpis,
      redZones: room.briefing.redZones,
      activeConflicts: room.briefing.activeConflicts,
      unmappedPermits: room.unmappedPermits.map((p) => ({
        issueKey: p.issueKey,
        title: p.title,
        zoneId: p.zoneId,
        status: p.status,
      })),
      governanceAlerts: room.governanceAlerts,
      emergencyStop: room.emergencyStop
        ? {
            active: true,
            reason: room.emergencyStop.reason,
            triggeredAt: room.emergencyStop.triggeredAt,
            revokedIssueKeys: room.emergencyStop.revokedIssueKeys,
          }
        : null,
      scheduledPermits: room.permits
        .filter(
          (p) =>
            (p.status === 'ISSUED' || p.status === 'PENDING') &&
            !isPermitEffectivelyExpired(p, Date.parse(room.briefing.generatedAt)),
        )
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
        .slice(0, MAX_SCHEDULED_PERMITS)
        .map((p) => ({
          issueKey: p.issueKey,
          title: p.title,
          zoneId: p.zoneId,
          hazards: p.hazards,
          startTime: p.startTime,
          endTime: p.endTime,
          status: p.status,
          verdict: room.evaluations[p.issueKey]?.simopsStatus ?? null,
        })),
      expiringWithinTwoHours: room.briefing.expiringWithinTwoHours.map((p) => ({
        issueKey: p.issueKey,
        title: p.title,
        zoneId: p.zoneId,
        endTime: p.endTime,
      })),
      overduePermits: room.briefing.overduePermits.map((p) => ({
        issueKey: p.issueKey,
        title: p.title,
        zoneId: p.zoneId,
        status: p.status,
        endTime: p.endTime,
      })),
      generatedAt: room.briefing.generatedAt,
    };
  } catch (err) {
    return {
      ok: false,
      deterministic: true,
      error: formatActionError(err),
    };
  }
}

/**
 * Forge manifest read-only MCP action entrypoints accepting standard `(payload, context)` signature.
 * Ensures Forge runtime context is never confused with test ServiceDeps and derives
 * actor identity strictly server-side from `context.accountId` / `context.principal`.
 */
export async function handleCheckPermitSafety(
  payload: CheckPermitSafetyInput,
  context?: ForgeActionContext,
) {
  return checkPermitSafetyAction(payload, {
    actorAccountId: extractActorAccountId(context),
  });
}

export async function handleFindSafeWindow(
  payload: FindSafeWindowInput,
  context?: ForgeActionContext,
) {
  return findSafeWindowAction(payload, {
    actorAccountId: extractActorAccountId(context),
  });
}

export async function handleGetSiteSafetyBriefing(
  payload: GetSiteSafetyBriefingInput,
  context?: ForgeActionContext,
) {
  return getSiteSafetyBriefingAction(payload, {
    actorAccountId: extractActorAccountId(context),
  });
}
