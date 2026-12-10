import {
  evaluatePermit,
  isolationReferenceRequired,
  isPermitEffectivelyExpired,
  resolveProfile,
} from '../core';
import { evaluatePermitGas, hasAuthenticatedSupervisor, stampWorkStarted } from './failSafe';
import { getEffectiveFacility } from './facilityService';
import { getStartWindowGraceMinutes, isPermitBeforeStartWindow } from './governance';
import type { ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getEmergencyStopState,
  getProjectSettings,
  listProjectPermits,
} from './storage';

export interface WorkflowValidatorEvent {
  issue?: {
    key?: string;
    id?: string;
  };
  transition?: {
    from?: { id?: string };
    to?: { id?: string };
  };
}

export interface WorkflowValidatorResponse {
  result: boolean;
  errorMessage?: string;
}

const MAX_VALIDATOR_MESSAGE_LEN = 165;

function fitValidatorMessage(prefix: string, detail?: string): string {
  if (!detail) {
    return prefix.length <= MAX_VALIDATOR_MESSAGE_LEN
      ? prefix
      : `${prefix.slice(0, MAX_VALIDATOR_MESSAGE_LEN - 1)}…`;
  }
  const combined = `${prefix} ${detail}`;
  if (combined.length <= MAX_VALIDATOR_MESSAGE_LEN) {
    return combined;
  }
  const budget = Math.max(24, MAX_VALIDATOR_MESSAGE_LEN - prefix.length - 2);
  return `${prefix} ${detail.slice(0, budget).trimEnd()}…`;
}

/**
 * Server-side Forge jira:workflowValidator handler enforcing deterministic permit clearance.
 * Reads authoritative permit state directly from Forge Hosted Storage (KVS) — immune to
 * Jira Issue Property REST tampering — and re-evaluates SIMOPS collisions, checklist
 * completeness, live UTC expiration, and optional strict start-window policy on every transition.
 *
 * v3.9.0 (F-04): a ticket without a SafeGate permit is blocked unless a Project Admin turned
 * the requirement off for the project (audited, with a justification). It also re-checks the
 * evidence at the moment work starts (F-01, F-09): latest atmospheric test inside the limits
 * and recent, isolation reference present, and an authenticated supervisor for RESTRICTED work.
 */
export async function evaluateWorkflowTransition(
  event: WorkflowValidatorEvent,
  deps: ServiceDeps = {},
): Promise<WorkflowValidatorResponse> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const now = deps.now ? deps.now() : new Date();

  const issueKey = event?.issue?.key?.trim().toUpperCase();
  if (!issueKey || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
    return {
      result: false,
      errorMessage: 'SafeGate blocked transition: unable to resolve a valid Jira issue key.',
    };
  }

  const projectKey = issueKey.split('-')[0];
  try {
    const [settings, allPermits] = await Promise.all([
      getProjectSettings(projectKey, storage),
      listProjectPermits(projectKey, storage),
    ]);

    const permit = allPermits.find((p) => p.issueKey === issueKey);
    if (!permit) {
      if (settings.permitRequired === false) {
        // A Project Admin turned the requirement off (audited): unconfigured tickets pass.
        return { result: true };
      }
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: this project requires a SafeGate permit before work starts. Configure and issue it in the SafeGate SIMOPS issue panel.`,
        ),
      };
    }

    const emergencyStop = await getEmergencyStopState(projectKey, storage);
    if (emergencyStop?.active) {
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: Emergency Stop is active for this project. A Project Admin must acknowledge it in the Control Room before work resumes.`,
        ),
      };
    }

    if (permit.status !== 'ISSUED') {
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: permit is ${permit.status}. Issue the permit in the SafeGate panel before starting work.`,
        ),
      };
    }

    if (isPermitEffectivelyExpired(permit, now.getTime())) {
      const endShort = permit.endTime.slice(0, 16).replace('T', ' ');
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: permit expired at ${endShort} UTC. Reschedule and re-issue before starting work.`,
        ),
      };
    }

    const strictGraceMinutes = getStartWindowGraceMinutes(settings.startWindowPolicy);
    if (
      strictGraceMinutes !== null &&
      isPermitBeforeStartWindow(permit, now.getTime(), strictGraceMinutes)
    ) {
      const startShort = permit.startTime.slice(0, 16).replace('T', ' ');
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: permit window opens at ${startShort} UTC (strict ${strictGraceMinutes}m early-start policy active).`,
        ),
      };
    }

    const facility = await getEffectiveFacility(settings, storage);
    // v3.9.0: a start before the window (Flexible policy) is checked from now, not from the
    // window start, so work cannot begin on top of a neighbor that is still in its zone.
    const startingNow: typeof permit = {
      ...permit,
      workStartedAt: permit.workStartedAt ?? now.toISOString(),
    };
    const evaluation = evaluatePermit(startingNow, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });

    // v3.9.0: the slice from now to the window start was never checked when the permit was
    // issued. Check it as a new request (that sees ISSUED permits, revoked permits still holding
    // their slot and fire-watch tails) and refuse the early start on any pairwise conflict
    // (SafeGate rule: start early only on a free zone; otherwise wait for the window).
    const windowStartMs = Date.parse(permit.startTime);
    if (permit.status === 'ISSUED' && !Number.isNaN(windowStartMs) && now.getTime() < windowStartMs) {
      const slice = evaluatePermit(
        {
          ...permit,
          status: 'PENDING',
          revokedAt: undefined,
          workStartedAt: undefined,
          startTime: now.toISOString(),
          endTime: permit.startTime,
        },
        allPermits,
        facility,
        { bufferMinutes: settings.bufferMinutes },
      );
      const sliceConflict = slice.conflicts.find(
        (c) => c.source !== 'INTRINSIC_ZONE' && c.source !== 'INTRA_PERMIT',
      );
      if (slice.simopsStatus === 'INVALID' || slice.validationErrors.length > 0) {
        // Fail closed: the slice could not be checked (bad neighbor data, slice too long).
        return {
          result: false,
          errorMessage: fitValidatorMessage(
            `SafeGate blocked ${issueKey}: an early start (window opens ${permit.startTime.slice(11, 16)} UTC) could not be checked against the zone. Wait for the window.`,
          ),
        };
      }
      if (sliceConflict) {
        return {
          result: false,
          errorMessage: fitValidatorMessage(
            `SafeGate blocked ${issueKey}: starting before the window (opens ${permit.startTime.slice(11, 16)} UTC) would overlap ${sliceConflict.conflictingIssueKey} (${sliceConflict.severity}). Wait for the window.`,
          ),
        };
      }
    }

    if (
      !evaluation.canApprove ||
      (evaluation.simopsStatus !== 'CLEAR' && evaluation.simopsStatus !== 'RESTRICTED')
    ) {
      const firstConflict = evaluation.conflicts[0];
      const extraCount = evaluation.conflicts.length > 1 ? ` (+${evaluation.conflicts.length - 1} more)` : '';
      const shortDetail = firstConflict
        ? firstConflict.source === 'INTRINSIC_ZONE'
          ? `PROHIBITED zone restriction (${firstConflict.candidateHazard})${extraCount}.`
          : firstConflict.source === 'INTRA_PERMIT'
            ? `PROHIBITED intra-permit hazards (${firstConflict.candidateHazard} × ${firstConflict.existingHazard})${extraCount}.`
            : `${firstConflict.severity} conflict with ${firstConflict.conflictingIssueKey} (${firstConflict.relation})${extraCount}.`
        : evaluation.blockReasons[0] ?? `SIMOPS verdict is ${evaluation.simopsStatus}.`;
      return {
        result: false,
        errorMessage: fitValidatorMessage(`SafeGate blocked ${issueKey}:`, shortDetail),
      };
    }

    if (evaluation.simopsStatus === 'RESTRICTED' && !hasAuthenticatedSupervisor(permit)) {
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: RESTRICTED work needs a Shift Supervisor sign-off made in their own Jira session.`,
        ),
      };
    }

    // Evidence at the moment work starts: the age of the test is measured now.
    const gas = evaluatePermitGas(permit, settings, now.getTime(), emergencyStop);
    if (gas.outOfLimits) {
      const failed = gas.checks
        .filter((c) => !c.pass)
        .map((c) => `${c.parameter} ${c.reading} ${c.unit}`)
        .join(', ');
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: latest atmospheric test is outside limits (${failed}). Ventilate and re-test.`,
        ),
      };
    }
    if (!gas.ok) {
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          gas.latest
            ? `SafeGate blocked ${issueKey}: latest atmospheric test is ${gas.ageMinutes} min old (limit ${resolveProfile(settings.parameterOverrides).readingValidityMinutes} min). Record a new atmospheric test.`
            : `SafeGate blocked ${issueKey}: no valid atmospheric test. Record a new atmospheric test before work starts.`,
        ),
      };
    }
    if (
      isolationReferenceRequired(permit.hazards) &&
      (permit.isolationReference ?? '').trim().length < 3
    ) {
      return {
        result: false,
        errorMessage: fitValidatorMessage(
          `SafeGate blocked ${issueKey}: no isolation / LOTO reference recorded on the permit.`,
        ),
      };
    }

    // v3.9.0: record the start of work (it may be before the window under the Flexible policy),
    // so a later revocation or cancellation keeps the zone held. Best effort: never blocks.
    if (!permit.workStartedAt) {
      try {
        await stampWorkStarted(projectKey, issueKey, storage, now.toISOString());
      } catch {
        // The panel also records it when it sees the ticket In Progress.
      }
    }

    return { result: true };
  } catch (err) {
    return {
      result: false,
      errorMessage: fitValidatorMessage(
        `SafeGate fail-closed error for ${issueKey}:`,
        err instanceof Error ? err.message : 'Unable to read Forge safety state.',
      ),
    };
  }
}

export async function workflowValidatorHandler(
  event: WorkflowValidatorEvent,
): Promise<WorkflowValidatorResponse> {
  return evaluateWorkflowTransition(event);
}
