import { evaluatePermit, isPermitEffectivelyExpired } from '../core';
import { getEffectiveFacility } from './facilityService';
import type { ServiceDeps } from './serviceTypes';
import { forgeKvsAdapter, getProjectSettings, listProjectPermits } from './storage';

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

/**
 * Server-side Forge jira:workflowValidator handler enforcing deterministic permit clearance.
 * Reads authoritative permit state directly from Forge Hosted Storage (KVS) — immune to
 * Jira Issue Property REST tampering — and re-evaluates SIMOPS collisions, checklist
 * completeness, and live UTC expiration on every workflow transition.
 *
 * Opt-in behavior: Jira issues without a SafeGate permit record in KVS pass by default.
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
      errorMessage:
        'SafeGate SIMOPS blocked this transition: unable to resolve a valid Jira issue key.',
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
      // Unconfigured non-PTW Jira issues pass by default (zero-config opt-in)
      return { result: true };
    }

    if (permit.status !== 'ISSUED') {
      return {
        result: false,
        errorMessage: `SafeGate SIMOPS blocked this transition: permit ${issueKey} has status "${permit.status}" and must be ISSUED in the SafeGate panel before work execution.`,
      };
    }

    if (isPermitEffectivelyExpired(permit, now.getTime())) {
      return {
        result: false,
        errorMessage: `SafeGate SIMOPS blocked this transition: permit ${issueKey} expired at ${permit.endTime} UTC. Reschedule and re-issue before proceeding.`,
      };
    }

    const facility = await getEffectiveFacility(settings, storage);
    const evaluation = evaluatePermit(permit, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });

    if (
      !evaluation.canApprove ||
      (evaluation.simopsStatus !== 'CLEAR' && evaluation.simopsStatus !== 'RESTRICTED')
    ) {
      const detail =
        evaluation.blockReasons[0] ??
        `SIMOPS verdict is ${evaluation.simopsStatus} (${evaluation.decision}).`;
      return {
        result: false,
        errorMessage: `SafeGate SIMOPS blocked this transition for ${issueKey}: ${detail}`,
      };
    }

    if (
      evaluation.simopsStatus === 'RESTRICTED' &&
      !(permit.supervisorName && permit.supervisorName.trim().length > 0)
    ) {
      return {
        result: false,
        errorMessage: `SafeGate SIMOPS blocked this transition for ${issueKey}: RESTRICTED permit is missing a named authorizing Shift Supervisor.`,
      };
    }

    return { result: true };
  } catch (err) {
    return {
      result: false,
      errorMessage: `SafeGate SIMOPS fail-closed error validating ${issueKey}: ${
        err instanceof Error ? err.message : 'Unable to read Forge safety state.'
      }`,
    };
  }
}

export async function workflowValidatorHandler(
  event: WorkflowValidatorEvent,
): Promise<WorkflowValidatorResponse> {
  return evaluateWorkflowTransition(event);
}
