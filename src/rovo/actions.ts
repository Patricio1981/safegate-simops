import {
  evaluatePermit,
  findNextSafeWindow,
  getFacilityPreset,
  HAZARD_CLASSES,
  HazardClass,
  PermitRecord,
} from '../core';
import {
  applySafeWindow,
  boundedString,
  deriveProjectKeyFromIssueKey,
  forgeJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  getProjectSettings,
  listProjectPermits,
  ServiceDeps,
} from '../services';

const VALID_HAZARD_SET = new Set<string>(HAZARD_CLASSES);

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

export interface GetSiteSafetyBriefingInput {
  projectKey: string;
}

export interface ReschedulePermitWindowInput {
  issueKey: string;
  startTime: string;
  endTime: string;
  confirmed?: boolean;
  actorName?: string;
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Evaluates either an existing Jira issue permit or a proposed hypothetical work window
 * against the deterministic SafeGate SIMOPS engine.
 */
export async function checkPermitSafetyAction(
  payload: CheckPermitSafetyInput,
  deps: ServiceDeps = {},
) {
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

    const state = await getIssuePermitState({ issueKey, projectKey }, deps);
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
      missingChecklistIds: state.evaluation.missingChecklistIds,
      blockReasons: state.evaluation.blockReasons,
      governanceWarning: state.governanceWarning,
      suggestedSafeWindows: state.safeWindows,
      disclaimer:
        'Deterministic decision-support check (demonstration rules inspired by OSHA 1910.252/146/147, NFPA 51B, IOGP Report 577 & ISO 45001:2018 Clauses 6.1.2/8.1). Verify physical LOTO and gas tests on site.',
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
      error: 'Provide either an existing issueKey (e.g. PLAT-2) or projectKey + zoneId + hazards + startTime + endTime.',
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
  const baseFacility = getFacilityPreset(settings.presetId);
  const facility = { ...baseFacility, defaultBufferMinutes: settings.bufferMinutes };

  const { validHazards: parsedHazards, unknownHazards } = parseHazardsCsv(payload?.hazards);
  if (unknownHazards.length > 0) {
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
          message: `Unknown hazard class(es): ${unknownHazards.join(', ')}. Valid hazards: ${HAZARD_CLASSES.join(', ')}.`,
        },
      ],
      error: `Fail-closed rejection — unknown hazard class(es): ${unknownHazards.join(', ')}. Valid hazards: ${HAZARD_CLASSES.join(', ')}.`,
    };
  }

  const candidate: PermitRecord = {
    id: issueKey || 'PROPOSED',
    issueKey: issueKey || 'PROPOSED',
    title: 'Proposed Permit Pre-Flight Check',
    zoneId: payload?.zoneId?.trim().toUpperCase() || '',
    hazards: parsedHazards,
    startTime: payload?.startTime?.trim() || '',
    endTime: payload?.endTime?.trim() || '',
    status: 'PENDING',
    completedChecklistIds: [],
  };

  const evaluation = evaluatePermit(candidate, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  let suggestedSafeWindows: ReturnType<typeof findNextSafeWindow> = [];
  if (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'RESTRICTED') {
    const startMs = Date.parse(candidate.startTime);
    const endMs = Date.parse(candidate.endTime);
    const durationMinutes =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
        ? Math.round((endMs - startMs) / 60000)
        : 120;
    suggestedSafeWindows = findNextSafeWindow(
      {
        zoneId: candidate.zoneId,
        hazards: candidate.hazards,
        durationMinutes,
        earliestStart: candidate.startTime,
        bufferMinutes: settings.bufferMinutes,
        excludePermitId: issueKey || undefined,
        maxSuggestions: 3,
      },
      existingPermits,
      facility,
    );
  }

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
    validationErrors: evaluation.validationErrors,
    conflicts: evaluation.conflicts,
    blockReasons: evaluation.blockReasons,
    requiredChecklistCount: evaluation.requiredChecklist.length,
    suggestedSafeWindows,
  };
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Computes earliest conflict-free execution slots via deterministic interval sweep.
 */
export async function findSafeWindowAction(
  payload: FindSafeWindowInput,
  deps: ServiceDeps = {},
) {
  const issueKey = boundedString(payload?.issueKey, 64).toUpperCase();
  const explicitProject = boundedString(payload?.projectKey, 32).toUpperCase();
  const projectKey =
    explicitProject || (issueKey ? deriveProjectKeyFromIssueKey(issueKey) : null) || '';

  if (!projectKey) {
    return {
      ok: false,
      deterministic: true,
      error: 'Provide an existing issueKey (e.g. PLAT-2) or projectKey with zoneId, hazards, and durationMinutes.',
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

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(projectKey, deps.storage),
    listProjectPermits(projectKey, deps.storage),
  ]);
  const baseFacility = getFacilityPreset(settings.presetId);
  const facility = { ...baseFacility, defaultBufferMinutes: settings.bufferMinutes };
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
  const earliestStart =
    boundedString(payload?.earliestStart, 64) ||
    existing?.startTime ||
    (deps.now ? deps.now() : new Date()).toISOString();

  let durationMinutes = Number(payload?.durationMinutes);
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    if (existing) {
      const s = Date.parse(existing.startTime);
      const e = Date.parse(existing.endTime);
      durationMinutes = !Number.isNaN(s) && !Number.isNaN(e) && e > s ? Math.round((e - s) / 60000) : 120;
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

  const windows = findNextSafeWindow(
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
    windows,
  };
}

/**
 * Shared read-only action (rovo:mcp + rovo:skill):
 * Generates the shift-handover safety briefing, active collisions, red zones, and governance alerts.
 */
export async function getSiteSafetyBriefingAction(
  payload: GetSiteSafetyBriefingInput,
  deps: ServiceDeps = {},
) {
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
    kpis: room.kpis,
    redZones: room.briefing.redZones,
    activeConflicts: room.briefing.activeConflicts,
    governanceAlerts: room.governanceAlerts,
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
}

/**
 * Controlled internal Rovo Skill action (NOT exposed on external rovo:mcp):
 * Reschedules an existing permit into a deterministically verified conflict-free window.
 * Safety invariants:
 * - Requires explicit confirmation (`confirmed: true`).
 * - Re-evaluates target slot via src/core/evaluatePermit (rejects PROHIBITED/INVALID).
 * - Always leaves permit status as PENDING — NEVER issues (ISSUED) a permit autonomously.
 */
export async function reschedulePermitWindowAction(
  payload: ReschedulePermitWindowInput,
  deps: ServiceDeps = {},
) {
  const issueKey = boundedString(payload?.issueKey, 64).toUpperCase();
  const startTime = boundedString(payload?.startTime, 64);
  const endTime = boundedString(payload?.endTime, 64);

  if (!issueKey || !startTime || !endTime) {
    return {
      ok: false,
      rescheduled: false,
      deterministic: true,
      error: 'issueKey, startTime (ISO-8601 UTC), and endTime (ISO-8601 UTC) are required.',
    };
  }

  if (payload?.confirmed !== true) {
    return {
      ok: false,
      rescheduled: false,
      requiresConfirmation: true,
      deterministic: true,
      message: `Explicit confirmation is required before rescheduling ${issueKey} to ${startTime} – ${endTime}. Ask the Permit Coordinator to confirm and re-invoke with confirmed=true.`,
    };
  }

  const projectKey = deriveProjectKeyFromIssueKey(issueKey);
  if (!projectKey) {
    return {
      ok: false,
      rescheduled: false,
      deterministic: true,
      error: `Invalid Jira issueKey format: "${issueKey}".`,
    };
  }

  const result = await applySafeWindow(
    {
      issueKey,
      projectKey,
      startTime,
      endTime,
      actorName: payload.actorName || 'Rovo SafeGate Coordinator (Confirmed)',
    },
    deps,
  );

  return {
    ok: result.rescheduled,
    rescheduled: result.rescheduled,
    deterministic: true,
    issueKey,
    permitStatus: result.permit?.status ?? 'PENDING',
    simopsStatus: result.evaluation?.simopsStatus ?? 'INVALID',
    rejectionReason: result.rejectionReason ?? null,
    nextStep: result.rescheduled
      ? `Permit ${issueKey} rescheduled to verified safe window (${startTime} – ${endTime}). Status remains PENDING — human Permit Coordinator must verify pre-work checklist and click Approve & Issue Permit in Jira.`
      : result.rejectionReason,
  };
}
