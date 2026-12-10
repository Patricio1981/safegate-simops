import { getMissingChecklistIds, getRequiredChecklist } from './checklists';
import {
  DEFAULT_BUFFER_MINUTES,
  findZone,
  getMultiLevelVerticalRelation,
  getZoneRelation,
} from './facilities';
import { evaluateHazardPair } from './matrix';
import { VALID_HAZARD_SET } from './display';
import {
  ConflictDetail,
  FacilityConfig,
  HazardClass,
  PermitEvaluationOptions,
  PermitEvaluationResult,
  PermitRecord,
  SafeWindowRequest,
  SafeWindowSlot,
  SiteSafetyBriefing,
  ValidationError,
  ZoneRelation,
} from './types';

const ISO_WITH_TZ_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseIsoTimestampMs(value: string): number | null {
  if (!value || !ISO_WITH_TZ_REGEX.test(value.trim())) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function isBlockingPermitStatus(status: PermitRecord['status']): boolean {
  return status === 'ISSUED' || status === 'PENDING';
}

/**
 * Who blocks whom (v3.9.0, F-13): only an ISSUED permit (or the fire-watch tail of a completed
 * hot-work permit, which counts as ISSUED) blocks a candidate. An unapproved PENDING request
 * authorizes no work, so it cannot block another request: the overlap is reported as an
 * advisory, and whichever is issued first then blocks the other.
 */
export function shouldExistingBlockCandidate(
  _candidateStatus: PermitRecord['status'],
  existingStatus: PermitRecord['status'],
): boolean {
  return existingStatus === 'ISSUED';
}

/**
 * Fail-closed data checks (corrupt or unmapped neighbors) keep the wider pre-v3.9.0 scope: any
 * active neighbor counts, except a PENDING one under an already-ISSUED candidate.
 */
function shouldNeighborDataHoldCandidate(
  candidateStatus: PermitRecord['status'],
  existingStatus: PermitRecord['status'],
): boolean {
  if (!isBlockingPermitStatus(existingStatus)) return false;
  return !(candidateStatus === 'ISSUED' && existingStatus === 'PENDING');
}

/**
 * F-02 (v3.9.0): closing a hot-work permit ends the work, not the hazard. Smouldering material
 * needs a fire watch after the work stops, so a closed hot-work permit under which work may have
 * run keeps blocking as HOT_WORK from its start until the close time, plus the site safety
 * buffer (SafeGate rule: the buffer is the post-hot-work fire watch, see the parameter profile).
 *
 * "Work may have run" means: closed as work completed, or cancelled/revoked after its window
 * opened while it was or had been issued (issuedBy or revokedAt on record). A request that was
 * never issued, or one cancelled before its window opened, leaves no tail. With no close time on
 * record, the window end is used (fail closed).
 */
export function fireWatchTailView(permit: PermitRecord): PermitRecord | null {
  if (permit.status !== 'CANCELLED') return null;
  if (!Array.isArray(permit.hazards) || !permit.hazards.includes('HOT_WORK')) return null;
  const startMs = parseIsoTimestampMs(permit.startTime);
  const endMs = parseIsoTimestampMs(permit.endTime);
  const closedMs = permit.closedAt ? parseIsoTimestampMs(permit.closedAt) : null;
  const tailEndMs = closedMs ?? endMs;
  if (tailEndMs === null) return null;
  if (permit.closeReason !== 'COMPLETED') {
    const wasIssued = Boolean(permit.issuedBy) || Boolean(permit.revokedAt);
    if (!wasIssued) return null;
    // Cancelled before any work could start: nothing ran under it. Unknown start: fail closed.
    const startedMs = workStartMs(permit);
    if (startedMs !== null && tailEndMs <= startedMs) return null;
  }
  const tailStartMs = Math.min(startMs ?? tailEndMs - 60_000, tailEndMs - 60_000);
  return {
    ...permit,
    hazards: ['HOT_WORK'],
    status: 'ISSUED',
    startTime: new Date(tailStartMs).toISOString(),
    endTime: new Date(tailEndMs).toISOString(),
  };
}

/**
 * F-13 / F-02 (v3.9.0): an ISSUED permit revoked back to PENDING after its window opened (gas, Emergency Stop,
 * configuration change) may still have people and equipment in the zone. SafeGate rule: it
 * keeps holding its slot against new requests, as if issued, until it is re-issued or cancelled.
 */
/**
 * When work under a permit started, or could have: the earlier of the window start and the
 * recorded start of work (In Progress before the window under the Flexible policy). Null when
 * neither time is readable.
 */
export function workStartMs(permit: PermitRecord): number | null {
  const windowStart = parseIsoTimestampMs(permit.startTime);
  const workStart = permit.workStartedAt ? parseIsoTimestampMs(permit.workStartedAt) : null;
  if (windowStart === null) return workStart;
  if (workStart === null) return windowStart;
  return Math.min(windowStart, workStart);
}

export function isRevokedHold(permit: PermitRecord): boolean {
  if (permit.status !== 'PENDING' || !permit.revokedAt) return false;
  // Revoked before any work could start: nothing ran under it, so it holds nothing. Unreadable
  // times: hold (fail closed).
  const revokedMs = parseIsoTimestampMs(permit.revokedAt);
  const startMs = workStartMs(permit);
  if (revokedMs === null || startMs === null) return true;
  return revokedMs >= startMs;
}

/**
 * SafeGate rule (v3.9.0): a permit occupies its zone from the earlier of its window start and the
 * recorded start of work (In Progress before the window under the Flexible policy).
 */
function occupiedView(permit: PermitRecord): PermitRecord {
  const startMs = workStartMs(permit);
  const windowStart = parseIsoTimestampMs(permit.startTime);
  if (startMs === null || windowStart === null || startMs >= windowStart) return permit;
  return { ...permit, startTime: new Date(startMs).toISOString() };
}

type NeighborKind = 'SELF' | 'TAIL' | 'REVOKED_HOLD';

/**
 * The permit as a neighbor sees it: itself, its fire-watch tail, a revoked permit holding its
 * slot (only against requests, never against an already-ISSUED candidate), or nothing.
 */
function neighborView(
  permit: PermitRecord,
  candidateStatus: PermitRecord['status'] | null,
): { view: PermitRecord; kind: NeighborKind } | null {
  if (isRevokedHold(permit) && candidateStatus !== 'ISSUED') {
    return { view: { ...occupiedView(permit), status: 'ISSUED' }, kind: 'REVOKED_HOLD' };
  }
  if (permit.status === 'ISSUED') return { view: occupiedView(permit), kind: 'SELF' };
  if (isBlockingPermitStatus(permit.status)) return { view: permit, kind: 'SELF' };
  const tail = fireWatchTailView(permit);
  return tail ? { view: tail, kind: 'TAIL' } : null;
}

/**
 * Spatial relation used for conflicts: the direct one, or (F-05) a multi-level vertical one
 * that only carries the crane drop zone.
 */
function resolveConflictRelation(
  facility: FacilityConfig,
  candidateZoneId: string,
  existingZoneId: string,
): { relation: Exclude<ZoneRelation, 'NONE'>; dropZoneOnlyLevels?: number } | null {
  const direct = getZoneRelation(facility, candidateZoneId, existingZoneId);
  if (direct !== 'NONE') return { relation: direct };
  const multi = getMultiLevelVerticalRelation(facility, candidateZoneId, existingZoneId);
  return multi ? { relation: multi.relation, dropZoneOnlyLevels: multi.levels } : null;
}

/** True when this hazard pair is carried by the relation (multi-level: crane above only). */
function pairCarried(
  rel: { relation: Exclude<ZoneRelation, 'NONE'>; dropZoneOnlyLevels?: number },
  candidateHazard: HazardClass,
  existingHazard: HazardClass,
): boolean {
  if (rel.dropZoneOnlyLevels === undefined) return true;
  const upper = rel.relation === 'VERTICAL_ABOVE' ? existingHazard : candidateHazard;
  return upper === 'OVERHEAD_CRANE';
}

function multiLevelNote(levels: number): string {
  return ` SafeGate rule: a dropped load falls through every level below the crane (${levels} levels here).`;
}

function isCorruptActivePermit(permit: PermitRecord): boolean {
  const startMs = parseIsoTimestampMs(permit.startTime);
  const endMs = parseIsoTimestampMs(permit.endTime);
  if (startMs === null || endMs === null || endMs <= startMs) {
    return true;
  }
  if (
    !Array.isArray(permit.hazards) ||
    permit.hazards.length === 0 ||
    permit.hazards.some((h) => !VALID_HAZARD_SET.has(h))
  ) {
    return true;
  }
  return false;
}

export function validatePermitInput(
  candidate: PermitRecord,
  facility: FacilityConfig,
): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!candidate.zoneId || !findZone(facility, candidate.zoneId)) {
    errors.push({
      code: 'INVALID_ZONE',
      field: 'zoneId',
      message: `Zone "${candidate.zoneId || '(empty)'}" is not defined in facility "${facility.id}".`,
    });
  }

  const startMs = parseIsoTimestampMs(candidate.startTime);
  const endMs = parseIsoTimestampMs(candidate.endTime);
  const maxPermitDurationMs = 24 * 60 * 60 * 1000;
  if (startMs === null || endMs === null || endMs <= startMs) {
    errors.push({
      code: 'INVALID_TIME_WINDOW',
      field: 'startTime/endTime',
      message: 'Valid ISO-8601 UTC/offset startTime and endTime with endTime > startTime are required.',
    });
  } else if (endMs - startMs > maxPermitDurationMs) {
    errors.push({
      code: 'INVALID_TIME_WINDOW',
      field: 'startTime/endTime',
      message:
        'SafeGate limit: a single permit window cannot exceed 24 hours. Raise a new permit at shift handover. Your site standard may be stricter.',
    });
  }

  if (!Array.isArray(candidate.hazards) || candidate.hazards.length === 0) {
    errors.push({
      code: 'MISSING_HAZARDS',
      field: 'hazards',
      message: 'At least one hazard class is required.',
    });
  } else {
    const unknownHazards = candidate.hazards.filter((h) => !VALID_HAZARD_SET.has(h));
    if (unknownHazards.length > 0) {
      errors.push({
        code: 'INVALID_HAZARD',
        field: 'hazards',
        message: `Unknown hazard class(es): ${unknownHazards.join(', ')}.`,
      });
    }
  }

  return errors;
}

/**
 * Deterministic Permit-to-Work SIMOPS evaluator.
 * Safety invariant: PROHIBITED conflicts can NEVER be overridden or approved.
 */
export function evaluatePermit(
  candidate: PermitRecord,
  existingPermits: PermitRecord[],
  facility: FacilityConfig,
  options: PermitEvaluationOptions = {},
): PermitEvaluationResult {
  const bufferMinutes =
    options.bufferMinutes ?? facility.defaultBufferMinutes ?? DEFAULT_BUFFER_MINUTES;
  const bufferMs = Math.max(0, bufferMinutes) * 60 * 1000;

  const validationErrors = validatePermitInput(candidate, facility);
  const unmappedNeighbors = existingPermits.filter(
    (existing) =>
      existing.id !== candidate.id &&
      shouldNeighborDataHoldCandidate(candidate.status, existing.status) &&
      !findZone(facility, existing.zoneId),
  );
  if (unmappedNeighbors.length > 0) {
    const summary = unmappedNeighbors
      .slice(0, 5)
      .map((p) => `${p.issueKey} (${p.zoneId || 'empty'})`)
      .join(', ');
    validationErrors.push({
      code: 'UNMAPPED_NEIGHBOR_ZONE',
      field: 'facility',
      message: `Zone Topology Mismatch: ${unmappedNeighbors.length} active permit(s) reference zones outside facility "${facility.id}" (${summary}). Switch back to the matching preset or re-seed/remap before evaluating or issuing permits.`,
    });
  }

  const corruptNeighbors = existingPermits.filter(
    (existing) =>
      existing.id !== candidate.id &&
      shouldNeighborDataHoldCandidate(candidate.status, existing.status) &&
      findZone(facility, existing.zoneId) &&
      isCorruptActivePermit(existing),
  );
  if (corruptNeighbors.length > 0) {
    const summary = corruptNeighbors
      .slice(0, 5)
      .map((p) => p.issueKey)
      .join(', ');
    validationErrors.push({
      code: 'CORRUPT_NEIGHBOR_PERMIT',
      field: 'facility',
      message: `Fail-Closed Safety Hold: ${corruptNeighbors.length} active neighbor permit(s) contain invalid timestamps or unknown hazard classes (${summary}). Repair or cancel those records before issuing permits.`,
    });
  }

  const validHazards = Array.isArray(candidate.hazards)
    ? candidate.hazards.filter((h): h is HazardClass => VALID_HAZARD_SET.has(h))
    : [];

  const requiredChecklist = getRequiredChecklist(validHazards);
  const missingChecklistIds = getMissingChecklistIds(
    validHazards,
    candidate.completedChecklistIds ?? [],
  );

  // F-13: overlapping PENDING requests, filled by the pairwise loop below (shared by reference).
  const advisories: ConflictDetail[] = [];
  const buildResult = (
    overrides: Pick<PermitEvaluationResult, 'decision' | 'simopsStatus' | 'canApprove'> &
      Partial<
        Pick<
          PermitEvaluationResult,
          | 'conflicts'
          | 'validationErrors'
          | 'missingChecklistIds'
          | 'requiresSupervisorSignOff'
          | 'blockReasons'
        >
      >,
  ): PermitEvaluationResult => ({
    permitId: candidate.id,
    issueKey: candidate.issueKey,
    conflicts: [],
    validationErrors: [],
    requiredChecklist,
    missingChecklistIds,
    requiresSupervisorSignOff: false,
    blockReasons: [],
    bufferMinutesApplied: bufferMinutes,
    advisories,
    ...overrides,
  });

  if (validationErrors.length > 0) {
    return buildResult({
      decision: 'INCOMPLETE',
      simopsStatus: 'INVALID',
      canApprove: false,
      validationErrors,
      blockReasons: validationErrors.map((e) => e.message),
    });
  }

  const candStartMs = parseIsoTimestampMs(candidate.startTime)!;
  // v3.9.0: an ISSUED (or held) candidate whose work started before its window is checked against
  // its neighbors from that start (SafeGate rule: a permit occupies its zone from the earlier of
  // its window start and the recorded start of work).
  const candOccupiedStartMs =
    candidate.status === 'ISSUED' || isRevokedHold(candidate)
      ? Math.min(candStartMs, parseIsoTimestampMs(occupiedView(candidate).startTime) ?? candStartMs)
      : candStartMs;
  const candEndMs = parseIsoTimestampMs(candidate.endTime)!;
  const conflicts: ConflictDetail[] = [];

  // Intrinsic zone hazard restrictions: enforce permanent physical constraints of the target zone
  const candidateZone = findZone(facility, candidate.zoneId)!;
  const uniqueCandidateHazards = Array.from(new Set(validHazards));
  for (const rule of candidateZone.intrinsicRestrictions ?? []) {
    if (uniqueCandidateHazards.includes(rule.hazard)) {
      conflicts.push({
        conflictingPermitId: candidate.id,
        conflictingIssueKey: candidate.issueKey,
        conflictingTitle: `${candidateZone.name} (Intrinsic Zone Restriction)`,
        conflictingZoneId: candidateZone.id,
        severity: rule.severity,
        relation: 'SAME_ZONE',
        candidateHazard: rule.hazard,
        existingHazard: rule.hazard,
        reason: rule.reason,
        overlapStart: new Date(candStartMs).toISOString(),
        overlapEnd: new Date(candEndMs).toISOString(),
        source: 'INTRINSIC_ZONE',
      });
    }
  }

  // Intra-permit scope check: evaluate mutually incompatible or restricted hazards declared on the same permit (IOGP 577)
  for (let i = 0; i < uniqueCandidateHazards.length; i += 1) {
    for (let j = i + 1; j < uniqueCandidateHazards.length; j += 1) {
      const hA = uniqueCandidateHazards[i];
      const hB = uniqueCandidateHazards[j];
      const intraPair = evaluateHazardPair(hA, hB, 'SAME_ZONE');
      if (intraPair.compatibility === 'PROHIBITED' || intraPair.compatibility === 'RESTRICTED') {
        const suffix =
          intraPair.compatibility === 'PROHIBITED'
            ? ' Split into sequential permits separated by the safety buffer.'
            : ' Document explicit mitigation controls and obtain Shift Supervisor sign-off in Jira.';
        conflicts.push({
          conflictingPermitId: candidate.id,
          conflictingIssueKey: candidate.issueKey,
          conflictingTitle: `${candidate.title} (Intra-Permit Scope Conflict)`,
          conflictingZoneId: candidate.zoneId,
          severity: intraPair.compatibility,
          relation: 'SAME_ZONE',
          candidateHazard: hA,
          existingHazard: hB,
          reason: `${intraPair.compatibility === 'PROHIBITED' ? 'Incompatible' : 'Restricted'} hazards declared on the same permit (${hA} × ${hB}): ${intraPair.reason}${suffix}`,
          overlapStart: new Date(candStartMs).toISOString(),
          overlapEnd: new Date(candEndMs).toISOString(),
          source: 'INTRA_PERMIT',
        });
      }
    }
  }

  const candidateIsRequest = candidate.status !== 'ISSUED';
  for (const raw of existingPermits) {
    if (raw.id === candidate.id) continue;
    const seen = neighborView(raw, candidate.status);
    if (!seen) continue;
    const existing = seen.view;
    const blocks = shouldExistingBlockCandidate(candidate.status, existing.status);
    // F-13: an overlapping request is shown to another request as an advisory only.
    const advisoryOnly = !blocks && candidateIsRequest && existing.status === 'PENDING';
    if (!blocks && !advisoryOnly) continue;

    const exStartMs = parseIsoTimestampMs(existing.startTime);
    const exEndMs = parseIsoTimestampMs(existing.endTime);
    if (exStartMs === null || exEndMs === null || exEndMs <= exStartMs) continue;

    // Strict inequality: exact buffer boundary (e.g. +30m00s) is non-overlapping (CLEAR)
    const overlapsWithBuffer =
      candOccupiedStartMs < exEndMs + bufferMs && exStartMs < candEndMs + bufferMs;
    if (!overlapsWithBuffer) continue;

    const rel = resolveConflictRelation(facility, candidate.zoneId, existing.zoneId);
    if (!rel) continue;
    const relation = rel.relation;

    // Find the worst conflict between this candidate and this existing permit
    let worstConflict: ConflictDetail | null = null;
    const overlapStartMs = Math.max(candOccupiedStartMs, exStartMs - bufferMs);
    const overlapEndMs = Math.min(candEndMs, exEndMs + bufferMs);

    for (const candHazard of validHazards) {
      for (const exHazard of existing.hazards) {
        if (!VALID_HAZARD_SET.has(exHazard)) continue;
        if (!pairCarried(rel, candHazard, exHazard)) continue;
        const pair = evaluateHazardPair(candHazard, exHazard, relation);
        if (pair.compatibility === 'ALLOWED') continue;

        if (
          !worstConflict ||
          (worstConflict.severity === 'RESTRICTED' && pair.compatibility === 'PROHIBITED')
        ) {
          let reason = pair.reason;
          if (rel.dropZoneOnlyLevels !== undefined) reason += multiLevelNote(rel.dropZoneOnlyLevels);
          if (seen.kind === 'TAIL') {
            reason = `Post-hot-work fire watch: ${existing.issueKey} was closed at ${existing.endTime.slice(0, 16).replace('T', ' ')} UTC and the zone stays blocked for the ${bufferMinutes}-min safety buffer after hot work ends (SafeGate rule). ${reason}`;
          } else if (seen.kind === 'REVOKED_HOLD') {
            reason = `${existing.issueKey} was revoked at ${(raw.revokedAt ?? '').slice(0, 16).replace('T', ' ')} UTC and is not cancelled: work may still be under way, so it keeps its slot until it is re-issued or cancelled (SafeGate rule). ${reason}`;
          }
          worstConflict = {
            conflictingPermitId: existing.id,
            conflictingIssueKey: existing.issueKey,
            conflictingTitle: existing.title,
            conflictingZoneId: existing.zoneId,
            severity: pair.compatibility,
            relation,
            candidateHazard: candHazard,
            existingHazard: exHazard,
            reason,
            overlapStart: new Date(overlapStartMs).toISOString(),
            overlapEnd: new Date(overlapEndMs).toISOString(),
            ...(seen.kind === 'TAIL' ? { source: 'FIRE_WATCH_TAIL' as const } : {}),
          };
        }
      }
    }

    if (worstConflict) {
      if (advisoryOnly) {
        advisories.push(worstConflict);
      } else {
        conflicts.push(worstConflict);
      }
    }
  }

  const hasProhibited = conflicts.some((c) => c.severity === 'PROHIBITED');
  const hasRestricted = conflicts.some((c) => c.severity === 'RESTRICTED');
  const blockReasons: string[] = [];
  const checklistLabelById = new Map(requiredChecklist.map((item) => [item.id, item.label]));
  const missingChecklistLabels = missingChecklistIds.map(
    (id) => checklistLabelById.get(id) ?? id,
  );

  if (hasProhibited) {
    for (const c of conflicts.filter((x) => x.severity === 'PROHIBITED')) {
      if (c.source === 'INTRINSIC_ZONE') {
        blockReasons.push(
          `PROHIBITED zone restriction in ${candidateZone.name}: ${c.reason}`,
        );
      } else if (c.source === 'INTRA_PERMIT') {
        blockReasons.push(`PROHIBITED intra-permit scope conflict: ${c.reason}`);
      } else {
        blockReasons.push(
          `PROHIBITED conflict with ${c.conflictingIssueKey} (${c.relation}): ${c.reason}`,
        );
      }
    }
    if (missingChecklistLabels.length > 0) {
      blockReasons.push(
        `Missing mandatory checklist item(s): ${missingChecklistLabels.join('; ')}.`,
      );
    }

    return buildResult({
      decision: 'PROHIBITED',
      simopsStatus: 'PROHIBITED',
      canApprove: false, // Hard invariant: NEVER approvable
      conflicts,
      blockReasons,
    });
  }

  const isTerminalStatus = candidate.status === 'CANCELLED' || candidate.status === 'EXPIRED';

  if (hasRestricted) {
    const hasMitigation = Boolean(candidate.mitigationNotes && candidate.mitigationNotes.trim());
    const hasSignOff = Boolean(candidate.supervisorSignOff);

    if (missingChecklistLabels.length > 0) {
      blockReasons.push(
        `Missing mandatory checklist item(s): ${missingChecklistLabels.join('; ')}.`,
      );
    }
    if (!hasSignOff) {
      blockReasons.push('Supervisor sign-off is required for RESTRICTED SIMOPS operations.');
    }
    if (!hasMitigation) {
      blockReasons.push('Explicit mitigation controls must be documented for RESTRICTED operations.');
    }
    if (isTerminalStatus) {
      blockReasons.push(
        `Permit status is ${candidate.status}; create a new permit, as ${candidate.status.toLowerCase()} permits cannot be reopened.`,
      );
    }

    return buildResult({
      decision: 'RESTRICTED',
      simopsStatus: 'RESTRICTED',
      canApprove: !isTerminalStatus && missingChecklistIds.length === 0 && hasSignOff && hasMitigation,
      conflicts,
      requiresSupervisorSignOff: true,
      blockReasons,
    });
  }

  if (missingChecklistLabels.length > 0) {
    blockReasons.push(
      `Missing mandatory checklist item(s): ${missingChecklistLabels.join('; ')}.`,
    );
    return buildResult({
      decision: 'INCOMPLETE',
      simopsStatus: 'CLEAR',
      canApprove: false,
      blockReasons,
    });
  }

  if (isTerminalStatus) {
    blockReasons.push(
      `Permit status is ${candidate.status}; terminal permits cannot be approved without explicit reopening.`,
    );
    return buildResult({
      decision: 'CLEAR',
      simopsStatus: 'CLEAR',
      canApprove: false,
      missingChecklistIds: [],
      blockReasons,
    });
  }

  return buildResult({
    decision: 'CLEAR',
    simopsStatus: 'CLEAR',
    canApprove: true,
    missingChecklistIds: [],
  });
}

interface TimeInterval {
  startMs: number;
  endMs: number;
}

/**
 * Deterministic O(N log N) interval-sweep solver that finds the earliest
 * conflict-free time slots of `durationMinutes` within the search horizon.
 */
/** How far ahead the safe-window solver looks when the caller does not say (3 days). */
export const SAFE_WINDOW_SEARCH_HORIZON_HOURS = 72;

export function findNextSafeWindow(
  request: SafeWindowRequest,
  existingPermits: PermitRecord[],
  facility: FacilityConfig,
): SafeWindowSlot[] {
  const earliestMs = parseIsoTimestampMs(request.earliestStart);
  if (
    earliestMs === null ||
    request.durationMinutes <= 0 ||
    request.durationMinutes > 24 * 60 ||
    !findZone(facility, request.zoneId) ||
    !Array.isArray(request.hazards) ||
    request.hazards.length === 0 ||
    request.hazards.some((h) => !VALID_HAZARD_SET.has(h))
  ) {
    return [];
  }

  const allowRestricted = request.allowRestricted ?? false;

  // Fail closed if any active blocking permit references a zone outside the active facility topology or has corrupt data
  const hasInvalidActiveNeighbor = existingPermits.some(
    (existing) =>
      (!request.excludePermitId || existing.id !== request.excludePermitId) &&
      isBlockingPermitStatus(existing.status) &&
      (!findZone(facility, existing.zoneId) || isCorruptActivePermit(existing)),
  );
  if (hasInvalidActiveNeighbor) {
    return [];
  }

  // Cannot compute a safe window if the target zone intrinsically prohibits a requested hazard
  // or if the permit's own hazard set is internally PROHIBITED (or RESTRICTED when allowRestricted=false)
  const targetZone = findZone(facility, request.zoneId)!;
  const uniqueReqHazards = Array.from(new Set(request.hazards));
  let hasIntrinsicOrIntraRestricted = false;
  for (const rule of targetZone.intrinsicRestrictions ?? []) {
    if (!uniqueReqHazards.includes(rule.hazard)) continue;
    if (rule.severity === 'PROHIBITED') {
      return [];
    }
    if (rule.severity === 'RESTRICTED') {
      hasIntrinsicOrIntraRestricted = true;
    }
  }
  for (let i = 0; i < uniqueReqHazards.length; i += 1) {
    for (let j = i + 1; j < uniqueReqHazards.length; j += 1) {
      const intra = evaluateHazardPair(uniqueReqHazards[i], uniqueReqHazards[j], 'SAME_ZONE');
      if (intra.compatibility === 'PROHIBITED') {
        return [];
      }
      if (intra.compatibility === 'RESTRICTED') {
        hasIntrinsicOrIntraRestricted = true;
      }
    }
  }
  if (hasIntrinsicOrIntraRestricted && !allowRestricted) {
    return [];
  }

  const bufferMinutes =
    request.bufferMinutes ?? facility.defaultBufferMinutes ?? DEFAULT_BUFFER_MINUTES;
  const bufferMs = Math.max(0, bufferMinutes) * 60 * 1000;
  const durationMs = request.durationMinutes * 60 * 1000;
  const horizonHours = request.searchHorizonHours ?? SAFE_WINDOW_SEARCH_HORIZON_HOURS;
  const horizonEndMs = earliestMs + horizonHours * 60 * 60 * 1000;
  const maxSuggestions = request.maxSuggestions ?? 3;

  const blockedIntervals: TimeInterval[] = [];
  const restrictedIntervals: TimeInterval[] = [];

  for (const raw of existingPermits) {
    if (request.excludePermitId && raw.id === request.excludePermitId) continue;
    // The solver stays conservative: PENDING requests and fire-watch tails both block a slot.
    const seen = neighborView(raw, null);
    if (!seen) continue;
    const existing = seen.view;

    const exStartMs = parseIsoTimestampMs(existing.startTime);
    const exEndMs = parseIsoTimestampMs(existing.endTime);
    if (exStartMs === null || exEndMs === null || exEndMs <= exStartMs) continue;

    const rel = resolveConflictRelation(facility, request.zoneId, existing.zoneId);
    if (!rel) continue;
    const relation = rel.relation;

    let hasProhibited = false;
    let hasRestricted = false;
    for (const candHazard of request.hazards) {
      for (const exHazard of existing.hazards) {
        if (!VALID_HAZARD_SET.has(exHazard)) continue;
        if (!pairCarried(rel, candHazard, exHazard)) continue;
        const pair = evaluateHazardPair(candHazard, exHazard, relation);
        if (pair.compatibility === 'PROHIBITED') {
          hasProhibited = true;
          break;
        }
        if (pair.compatibility === 'RESTRICTED') {
          hasRestricted = true;
        }
      }
      if (hasProhibited) break;
    }

    if (hasProhibited || (!allowRestricted && hasRestricted)) {
      blockedIntervals.push({
        startMs: exStartMs - bufferMs,
        endMs: exEndMs + bufferMs,
      });
    } else if (allowRestricted && hasRestricted) {
      restrictedIntervals.push({
        startMs: exStartMs - bufferMs,
        endMs: exEndMs + bufferMs,
      });
    }
  }

  const getSlotStatus = (slotStart: number, slotEnd: number): 'CLEAR' | 'RESTRICTED' => {
    if (hasIntrinsicOrIntraRestricted) return 'RESTRICTED';
    if (!allowRestricted) return 'CLEAR';
    const overlapsRestricted = restrictedIntervals.some(
      (r) => slotStart < r.endMs && r.startMs < slotEnd,
    );
    return overlapsRestricted ? 'RESTRICTED' : 'CLEAR';
  };

  blockedIntervals.sort((a, b) => a.startMs - b.startMs);

  // Merge overlapping/touching blocked intervals
  const merged: TimeInterval[] = [];
  for (const interval of blockedIntervals) {
    if (merged.length === 0 || interval.startMs > merged[merged.length - 1].endMs) {
      merged.push({ ...interval });
    } else {
      merged[merged.length - 1].endMs = Math.max(
        merged[merged.length - 1].endMs,
        interval.endMs,
      );
    }
  }

  const suggestions: SafeWindowSlot[] = [];
  let cursor = earliestMs;

  for (const blocked of merged) {
    if (suggestions.length >= maxSuggestions) break;
    if (blocked.endMs <= cursor) continue;

    while (
      suggestions.length < maxSuggestions &&
      cursor + durationMs <= blocked.startMs &&
      cursor + durationMs <= horizonEndMs
    ) {
      suggestions.push({
        startTime: new Date(cursor).toISOString(),
        endTime: new Date(cursor + durationMs).toISOString(),
        durationMinutes: request.durationMinutes,
        simopsStatus: getSlotStatus(cursor, cursor + durationMs),
      });
      cursor += durationMs;
    }

    cursor = Math.max(cursor, blocked.endMs);
  }

  // Fill remaining suggestions after the last blocked interval
  while (suggestions.length < maxSuggestions && cursor + durationMs <= horizonEndMs) {
    suggestions.push({
      startTime: new Date(cursor).toISOString(),
      endTime: new Date(cursor + durationMs).toISOString(),
      durationMinutes: request.durationMinutes,
      simopsStatus: getSlotStatus(cursor, cursor + durationMs),
    });
    cursor += durationMs;
  }

  return suggestions;
}

/**
 * Returns true when a permit is expired either by explicit EXPIRED status
 * or because its non-cancelled shift window endTime has passed (endTime <= now).
 */
export function isPermitEffectivelyExpired(
  permit: PermitRecord,
  nowMs: number = Date.now(),
): boolean {
  if (permit.status === 'EXPIRED') return true;
  if (permit.status === 'CANCELLED') return false;
  const endMs = parseIsoTimestampMs(permit.endTime);
  return endMs !== null && endMs <= nowMs;
}

/**
 * Generates a deterministic shift-handover safety briefing across all active permits.
 */
export function generateSiteSafetyBriefing(
  permits: PermitRecord[],
  facility: FacilityConfig,
  nowIso: string = new Date().toISOString(),
): SiteSafetyBriefing {
  const nowMs = parseIsoTimestampMs(nowIso) ?? Date.now();
  const twoHoursMs = 2 * 60 * 60 * 1000;
  const blockingPermits = permits.filter((p) => isBlockingPermitStatus(p.status));
  const overduePermits = blockingPermits.filter((p) => {
    const endMs = parseIsoTimestampMs(p.endTime);
    return endMs !== null && endMs <= nowMs;
  });
  const activePermits = blockingPermits.filter((p) => {
    const endMs = parseIsoTimestampMs(p.endTime);
    return endMs !== null && endMs > nowMs;
  });

  const seenPairs = new Set<string>();
  const activeConflicts: SiteSafetyBriefing['activeConflicts'] = [];
  const redZonesSet = new Set<string>();

  // Fire-watch tails of completed hot work still block their neighbors (F-02).
  const tailSources = permits.filter((p) => fireWatchTailView(p) !== null);
  for (const permit of activePermits) {
    const result = evaluatePermit(permit, [...activePermits, ...tailSources], facility);
    for (const conflict of result.conflicts) {
      const pairKey =
        permit.issueKey === conflict.conflictingIssueKey
          ? `SELF::${permit.issueKey}::${conflict.conflictingTitle}::${[conflict.candidateHazard, conflict.existingHazard].sort().join('::')}`
          : [permit.issueKey, conflict.conflictingIssueKey].sort().join('::');
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      activeConflicts.push({
        permitA: permit.issueKey,
        permitB: conflict.conflictingIssueKey,
        severity: conflict.severity,
        relation: conflict.relation,
        reason: conflict.reason,
      });

      if (conflict.severity === 'PROHIBITED') {
        redZonesSet.add(permit.zoneId);
        redZonesSet.add(conflict.conflictingZoneId);
      }
    }
  }

  // A permit that has not started yet cannot "expire": only work already under way
  // (started, not yet ended) is listed, so PENDING permits with a future start are excluded (E15).
  const expiringWithinTwoHours = activePermits.filter((p) => {
    const startMs = parseIsoTimestampMs(p.startTime);
    const endMs = parseIsoTimestampMs(p.endTime);
    return (
      startMs !== null &&
      startMs <= nowMs &&
      endMs !== null &&
      endMs > nowMs &&
      endMs <= nowMs + twoHoursMs
    );
  });

  return {
    facilityId: facility.id,
    facilityName: facility.name,
    generatedAt: new Date(nowMs).toISOString(),
    activePermitsCount: activePermits.length,
    prohibitedPairsCount: activeConflicts.filter((c) => c.severity === 'PROHIBITED').length,
    restrictedPairsCount: activeConflicts.filter((c) => c.severity === 'RESTRICTED').length,
    expiringWithinTwoHours,
    overduePermits,
    redZones: Array.from(redZonesSet).sort(),
    activeConflicts,
  };
}
