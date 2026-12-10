import {
  evaluateGasReadings,
  evaluatePermit,
  FacilityConfig,
  isPermitEffectivelyExpired,
  isRevokedHold,
  PermitRecord,
  resolveProfile,
} from '../core';
import type { GasEvaluation } from '../core';
import { isWorkActiveInJira } from './jiraStatus';
import { isRealJiraIssueKey } from './visibility';
import type { JiraSyncAdapter } from './jiraSync';
import type { EmergencyStopState, ProjectFacilitySettings, StorageAdapter } from './storage';
import { listProjectPermits, upsertProjectPermit } from './storage';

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
export function assertScopeChangeAllowed(existing: PermitRecord, nowMs: number): void {
  if (existing.status !== 'ISSUED' && !isRevokedHold(existing)) return;
  const startMs = Date.parse(existing.startTime);
  if (!Number.isNaN(startMs) && startMs > nowMs) return;
  throw new Error(
    `Permit ${existing.issueKey} has started (window opened at ${existing.startTime.slice(0, 16).replace('T', ' ')} UTC), so its zone, window and hazards can no longer be changed: people may still be in the zone. Close it (work completed) or Revoke / Cancel it, then request a new permit for the new scope.`,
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

/** Downgrades an ISSUED permit to PENDING (REVOKED); the checklist stays for the re-check. */
export function toRevoked(permit: PermitRecord, nowIso: string): PermitRecord {
  return {
    ...permit,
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
  for (const candidate of candidates) {
    try {
      const current = latest.find((p) => p.issueKey === candidate.issueKey) ?? candidate;
      const reasons = issuedPermitRevocationReasons(current, latest, facility, settings, nowMs, stop);
      if (reasons.length === 0) continue;
      const downgraded = toRevoked(current, now.toISOString());
      latest = await upsertProjectPermit(projectKey, downgraded, storage);
      revoked.push({ permit: downgraded, reasons });
    } catch (err) {
      failures.push(`${candidate.issueKey} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  if (revoked.length > 0) {
    const inProgress = await fetchInProgressFlags(
      jira,
      revoked.map((r) => r.permit.issueKey),
    );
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
