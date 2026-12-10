import {
  evaluateGasReadings,
  evaluatePermit,
  FacilityConfig,
  isPermitEffectivelyExpired,
  isRevokedHold,
  workStartMs,
  PermitRecord,
  resolveProfile,
} from '../core';
import type { GasEvaluation } from '../core';
import { isWorkActiveInJira } from './jiraStatus';
import { isRealJiraIssueKey } from './visibility';
import type { JiraSyncAdapter } from './jiraSync';
import type { EmergencyStopState, ProjectFacilitySettings, StorageAdapter } from './storage';
import { getPermitByIssueKey, listProjectPermits, upsertProjectPermit } from './storage';

/**
 * v3.9.0 fail-safe rules shared by every transition (issue, start, close, stop, resume,
 * configuration change). Principle: on doubt, stale data or missing data, block or revoke.
 */

/** F-08: a RESTRICTED permit needs a supervisor who signed off in their own Jira session. */
export function hasAuthenticatedSupervisor(permit: PermitRecord): boolean {
  return Boolean(
    permit.supervisorSignOff &&
      permit.supervisorAccountId &&
      permit.supervisorAccountId.trim().length > 0,
  );
}

/**
 * Second review NEW-HIGH-1 (v3.9.0): once the window of an ISSUED permit (or of one revoked after
 * its window opened) has started, people may be in the zone. Moving its zone, window or hazards
 * would free the slot they are in, so scope changes are refused: close or cancel the permit and
 * request a new one. Unreadable start time: refuse (fail closed).
 */
export function assertScopeChangeAllowed(
  existing: PermitRecord,
  nowMs: number,
  workActiveInJira = false,
  next?: Pick<PermitRecord, 'zoneId' | 'startTime' | 'endTime' | 'hazards'>,
): { started: boolean } {
  if (existing.status !== 'ISSUED' && !isRevokedHold(existing)) return { started: false };
  const startMs = workStartMs(existing);
  if (!workActiveInJira && startMs !== null && startMs > nowMs) return { started: false };
  // A change that only widens the scope (same zone, a window that still covers the old one, no
  // hazard removed) frees nothing: it is allowed, and the permit keeps its hold and start of work.
  if (next && scopeCovers(next, existing)) return { started: true };
  const since =
    startMs !== null && startMs <= nowMs
      ? ` (work could start from ${new Date(startMs).toISOString().slice(0, 16).replace('T', ' ')} UTC)`
      : ' (the ticket is In Progress in Jira)';
  throw new Error(
    `Permit ${existing.issueKey} has started${since}, so its zone, window and hazards can no longer be changed: people may still be in the zone. Close it (work completed) or Revoke / Cancel it, then request a new permit for the new scope.`,
  );
}

export const AUTHENTICATED_SUPERVISOR_REASON =
  'SafeGate rule: RESTRICTED SIMOPS work needs a Shift Supervisor who is a different Jira user and signs off in their own Jira session (Sign off as Shift Supervisor). A typed name is not accepted.';

function parseMs(iso: string | undefined | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Instant before which every atmospheric test of the project is void (F-03). */
export function gasVoidBeforeMs(stop: EmergencyStopState | null | undefined): number | null {
  return parseMs(stop?.triggeredAt);
}

/**
 * Gas evaluation as every surface must apply it: project profile, readings before the last
 * Emergency Stop ignored, and (when `measureAtStart`) the age measured when the window opens.
 */
export function evaluatePermitGas(
  permit: PermitRecord,
  settings: ProjectFacilitySettings,
  nowMs: number,
  stop: EmergencyStopState | null | undefined,
  options: { measureAtStart?: boolean } = {},
): GasEvaluation {
  return evaluateGasReadings(permit, resolveProfile(settings.parameterOverrides), nowMs, {
    startMs: options.measureAtStart ? parseMs(permit.startTime) : null,
    voidBeforeMs: gasVoidBeforeMs(stop),
  });
}

/**
 * Why an ISSUED permit can no longer stand (empty when it can): the SIMOPS verdict no longer
 * approves it, a RESTRICTED verdict has no authenticated supervisor, or the latest valid
 * atmospheric test is outside the limits. A stale test is a start-gate matter (validator), not
 * a revocation.
 */
export function issuedPermitRevocationReasons(
  permit: PermitRecord,
  allPermits: PermitRecord[],
  facility: FacilityConfig,
  settings: ProjectFacilitySettings,
  nowMs: number,
  stop: EmergencyStopState | null | undefined,
): string[] {
  const evaluation = evaluatePermit(permit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  const reasons: string[] = [];
  if (!evaluation.canApprove) reasons.push(...evaluation.blockReasons);
  if (evaluation.simopsStatus === 'RESTRICTED' && !hasAuthenticatedSupervisor(permit)) {
    reasons.push(AUTHENTICATED_SUPERVISOR_REASON);
  }
  const gas = evaluatePermitGas(permit, settings, nowMs, stop);
  if (gas.outOfLimits) {
    reasons.push(...gas.blockReasons.filter((r) => /outside the profile limits/.test(r)));
  }
  return Array.from(new Set(reasons));
}

/** Whether each ticket is in an In Progress status (null when Jira cannot tell us). */
export async function fetchInProgressFlags(
  jira: JiraSyncAdapter,
  issueKeys: string[],
): Promise<Record<string, boolean>> {
  const real = issueKeys.filter(isRealJiraIssueKey);
  if (real.length === 0) return {};
  try {
    const map = await jira.fetchIssuesStatusMap(real);
    const out: Record<string, boolean> = {};
    for (const key of real) {
      const s = map[key];
      if (s) out[key] = isWorkActiveInJira(s);
    }
    return out;
  } catch {
    return {};
  }
}

function scopeCovers(
  next: Pick<PermitRecord, 'zoneId' | 'startTime' | 'endTime' | 'hazards'>,
  prev: Pick<PermitRecord, 'zoneId' | 'startTime' | 'endTime' | 'hazards'>,
): boolean {
  const ns = Date.parse(next.startTime);
  const ne = Date.parse(next.endTime);
  const ps = Date.parse(prev.startTime);
  const pe = Date.parse(prev.endTime);
  if ([ns, ne, ps, pe].some(Number.isNaN)) return false;
  return (
    next.zoneId === prev.zoneId &&
    ns <= ps &&
    ne >= pe &&
    prev.hazards.every((h) => next.hazards.includes(h))
  );
}

/**
 * Stamps the start of work on the stored permit, re-read with a direct get just before the write
 * so a stale list read can never resurrect an older version (e.g. ISSUED over a revocation).
 * Writes only if the permit is still ISSUED and unstamped. Returns the stored record.
 */
export async function stampWorkStarted(
  projectKey: string,
  issueKey: string,
  storage: StorageAdapter,
  nowIso: string,
): Promise<PermitRecord | null> {
  const fresh = await getPermitByIssueKey(projectKey, issueKey, storage);
  if (!fresh || fresh.status !== 'ISSUED' || fresh.workStartedAt) return fresh;
  const stamped = { ...fresh, workStartedAt: nowIso };
  await upsertProjectPermit(projectKey, stamped, storage);
  return stamped;
}

/**
 * For the start-of-work stamp at revocation: a real ticket whose Jira status is unknown (Jira did
 * not answer) counts as possibly started (fail closed).
 */
export function workMayBeActive(flags: Record<string, boolean>, issueKey: string): boolean {
  if (!isRealJiraIssueKey(issueKey)) return false;
  return flags[issueKey] !== false;
}

/** Records the start of work the first time SafeGate sees the ticket In Progress. */
export function withWorkStarted(
  permit: PermitRecord,
  workActiveInJira: boolean | undefined,
  nowIso: string,
): PermitRecord {
  if (!workActiveInJira || permit.workStartedAt) return permit;
  return { ...permit, workStartedAt: nowIso };
}

/** Downgrades an ISSUED permit to PENDING (REVOKED); the checklist stays for the re-check. */
export function toRevoked(
  permit: PermitRecord,
  nowIso: string,
  workActiveInJira = false,
): PermitRecord {
  return {
    ...withWorkStarted(permit, workActiveInJira, nowIso),
    status: 'PENDING',
    issuedBy: undefined,
    revokedAt: nowIso,
    lastSavedAt: undefined,
    lastSaveResetNotice: undefined,
  };
}

/**
 * After a configuration change (buffer, preset, custom topology, parameter profile), or any
 * other change that can take clearance away, revokes every live ISSUED permit that no longer
 * stands. The later permit (by window start) is checked first, so of two ISSUED permits that
 * now collide only the later one is revoked and the earlier one keeps its authorization.
 */
export async function revokeIssuedPermitsThatLostClearance(params: {
  projectKey: string;
  storage: StorageAdapter;
  jira: JiraSyncAdapter;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  now: Date;
  stop: EmergencyStopState | null | undefined;
  actorLabel: string | undefined;
  /** Why the check ran, for the REVOKED comment ("after the safety buffer changed to 120 min"). */
  context: string;
}): Promise<{ revokedKeys: string[]; failures: string[] }> {
  const { projectKey, storage, jira, facility, settings, now, stop, actorLabel, context } = params;
  const nowMs = now.getTime();
  let latest = await listProjectPermits(projectKey, storage);
  const candidates = latest
    .filter((p) => p.status === 'ISSUED' && !isPermitEffectivelyExpired(p, nowMs))
    .sort((a, b) => (parseMs(b.startTime) ?? 0) - (parseMs(a.startTime) ?? 0));

  const revoked: Array<{ permit: PermitRecord; reasons: string[] }> = [];
  const failures: string[] = [];
  // Asked up front so a revoked permit whose ticket is In Progress keeps its start of work.
  const workActive =
    candidates.length > 0 ? await fetchInProgressFlags(jira, candidates.map((c) => c.issueKey)) : {};
  for (const candidate of candidates) {
    try {
      const current = latest.find((p) => p.issueKey === candidate.issueKey) ?? candidate;
      const reasons = issuedPermitRevocationReasons(current, latest, facility, settings, nowMs, stop);
      if (reasons.length === 0) continue;
      const downgraded = toRevoked(
        current,
        now.toISOString(),
        workMayBeActive(workActive, current.issueKey),
      );
      latest = await upsertProjectPermit(projectKey, downgraded, storage);
      revoked.push({ permit: downgraded, reasons });
    } catch (err) {
      failures.push(`${candidate.issueKey} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  if (revoked.length > 0) {
    const inProgress = workActive;
    const zoneNameById = new Map(facility.zones.map((z) => [z.id, z.name]));
    await Promise.all(
      revoked
        .filter((r) => isRealJiraIssueKey(r.permit.issueKey))
        .map(async (r) => {
          try {
            const postEval = evaluatePermit(r.permit, latest, facility, {
              bufferMinutes: settings.bufferMinutes,
            });
            await jira.syncPermitState(r.permit.issueKey, r.permit, postEval, {
              auditEvent: 'REVOKED',
              actorName: actorLabel,
              zoneName: zoneNameById.get(r.permit.zoneId),
              note: `Permit REVOKED from ISSUED to PENDING ${context}: ${r.reasons.join(' | ')}`,
              isInProgressInJira: inProgress[r.permit.issueKey],
            });
          } catch (err) {
            failures.push(
              `${r.permit.issueKey} (${err instanceof Error ? err.message : String(err)})`,
            );
          }
        }),
    );
  }

  return { revokedKeys: revoked.map((r) => r.permit.issueKey), failures };
}
