import type { PermitEvaluationResult, PermitRecord, StartWindowPolicy } from '../core';
import { isPermitEffectivelyExpired, isSyntheticDemoKey } from '../core';
import type { JiraIssueSnapshot } from './jiraSync';
import { isWorkActiveInJira, isWorkActiveOrDoneInJira } from './jiraStatus';

export { isSyntheticDemoKey };

export function boundedString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function getStartWindowGraceMinutes(policy?: StartWindowPolicy): number | null {
  if (policy === 'STRICT_15M') return 15;
  if (policy === 'STRICT_30M') return 30;
  return null;
}

export function isPermitBeforeStartWindow(
  permit: PermitRecord,
  nowMs: number,
  graceMinutes = 0,
): boolean {
  const startMs = Date.parse(permit.startTime);
  if (Number.isNaN(startMs)) return false;
  return nowMs < startMs - Math.max(0, graceMinutes) * 60_000;
}

export function isIssuedPermitExpired(permit: PermitRecord, now: Date): boolean {
  return permit.status === 'ISSUED' && isPermitEffectivelyExpired(permit, now.getTime());
}

export type GovernanceAlertCategory =
  | 'NO_ISSUED_PERMIT'
  | 'EARLY_START'
  | 'REVOKED_IN_PROGRESS'
  | 'CLOSED_IN_PROGRESS'
  | 'WINDOW_ENDED_IN_PROGRESS';

export interface ClassifiedGovernanceWarning {
  category: GovernanceAlertCategory;
  message: string;
}

function formatEndHHMM(iso: string): string {
  if (iso.includes('T') && iso.length >= 16) {
    return iso.slice(11, 16);
  }
  return iso.slice(0, 16);
}

export function classifyGovernanceWarning(
  permit: PermitRecord | null,
  evaluation: PermitEvaluationResult | null,
  jiraIssue: JiraIssueSnapshot | null,
  now: Date = new Date(),
  options: { startWindowPolicy?: StartWindowPolicy; zoneName?: string } = {},
): ClassifiedGovernanceWarning | null {
  if (!permit || !jiraIssue) return null;
  const zoneLabel = options.zoneName ? `${options.zoneName} (${permit.zoneId})` : permit.zoneId;
  // Only a permit that was ISSUED and then revoked carries revokedAt (KVS, deterministic). The Jira
  // label simops-invalidated is NOT evidence of a revocation: it is also applied to any non-ISSUED
  // permit whose ticket is In Progress, so reading it here reported "revoked" for permits that were
  // never issued (blind evaluation, 7 Dec 2026).
  const hasInvalidatedLabel = Boolean(permit.revokedAt);
  const workActive = isWorkActiveInJira(jiraIssue);
  const workActiveOrDone = isWorkActiveOrDoneInJira(jiraIssue);

  if (isPermitEffectivelyExpired(permit, now.getTime())) {
    if (permit.status === 'ISSUED') {
      if (workActive) {
        const endHHMM = formatEndHHMM(permit.endTime);
        return {
          category: 'WINDOW_ENDED_IN_PROGRESS',
          message: `Permit window ended at ${endHHMM} UTC (${zoneLabel}) — revalidate (new permit or extension) or move the ticket out of In Progress.`,
        };
      }
      return null;
    }
    if (permit.status === 'PENDING') {
      if (workActiveOrDone) {
        if (hasInvalidatedLabel) {
          return {
            category: 'REVOKED_IN_PROGRESS',
            message: `Governance alert: the SafeGate permit for this ticket was REVOKED (PTW status: PENDING, window expired at ${permit.endTime} UTC) while Jira status is "${jiraIssue.statusName}" in ${zoneLabel}. Halt work immediately and have a new permit issued with a valid future window.`,
          };
        }
        return {
          category: 'NO_ISSUED_PERMIT',
          message: `Governance alert: Jira issue status is "${jiraIssue.statusName}" in ${zoneLabel} before SafeGate Permit-to-Work authorization (PTW status: PENDING, window expired at ${permit.endTime} UTC). Complete pre-work gates with a valid future window and issue the permit.`,
        };
      }
      return null;
    }
  }

  if (permit.status === 'CANCELLED' || permit.status === 'EXPIRED') {
    if (workActive) {
      if (permit.status === 'EXPIRED') {
        const endHHMM = formatEndHHMM(permit.endTime);
        return {
          category: 'WINDOW_ENDED_IN_PROGRESS',
          message: `Permit window ended at ${endHHMM} UTC (${zoneLabel}) — revalidate (new permit or extension) or move the ticket out of In Progress.`,
        };
      }
      if (permit.closeReason === 'COMPLETED') {
        return {
          category: 'CLOSED_IN_PROGRESS',
          message: `SafeGate permit was closed as work completed in ${zoneLabel}, while Jira status is still "${jiraIssue.statusName}". Move the Jira ticket to Done to finish hand-back.`,
        };
      }
      return {
        category: 'REVOKED_IN_PROGRESS',
        message: `Governance alert: Jira issue status is "${jiraIssue.statusName}" in ${zoneLabel} while SafeGate PTW is ${permit.status}. Halt unauthorized work immediately — a ${permit.status.toLowerCase()} permit cannot authorize active execution.`,
      };
    }
    return null;
  }

  const isActiveOrDoneInJira = workActiveOrDone;

  if (!isActiveOrDoneInJira) return null;

  if (evaluation?.simopsStatus === 'PROHIBITED') {
    return {
      category: hasInvalidatedLabel ? 'REVOKED_IN_PROGRESS' : 'NO_ISSUED_PERMIT',
      message: `Governance alert: Jira issue status is "${jiraIssue.statusName}" in ${zoneLabel} while a PROHIBITED SIMOPS collision is active. Halt work immediately or attach the optional SafeGate Workflow Validator to block premature transitions.`,
    };
  }
  if (permit.status !== 'ISSUED') {
    if (hasInvalidatedLabel) {
      return {
        category: 'REVOKED_IN_PROGRESS',
        message: `Governance alert: the SafeGate permit for this ticket was REVOKED (PTW status: ${permit.status}) while Jira status is "${jiraIssue.statusName}" in ${zoneLabel}. Halt work immediately, re-verify the safety gates, and have a new permit issued before work resumes.`,
      };
    }
    return {
      category: 'NO_ISSUED_PERMIT',
      message: `Governance alert: Jira issue status is "${jiraIssue.statusName}" in ${zoneLabel} before SafeGate Permit-to-Work authorization (PTW status: ${permit.status}). Complete pre-work gates and issue the permit.`,
    };
  }

  // Always warn when an ISSUED permit is moved to In Progress before its authorized start window opens
  if (workActive) {
    const graceMinutes = getStartWindowGraceMinutes(options.startWindowPolicy) ?? 0;
    if (isPermitBeforeStartWindow(permit, now.getTime(), graceMinutes)) {
      const startShort = permit.startTime.slice(0, 16).replace('T', ' ');
      const isStrict = Boolean(options.startWindowPolicy && options.startWindowPolicy !== 'FLEXIBLE');
      return {
        category: 'EARLY_START',
        message: isStrict
          ? `Strict policy is on, but this workflow transition has no SafeGate validator. Jira issue is "${jiraIssue.statusName}" in ${zoneLabel} before the permit window opens (${startShort} UTC).`
          : `Governance alert: Jira issue status is "${jiraIssue.statusName}" in ${zoneLabel} before the authorized permit window opens (${startShort} UTC). Hold physical work until the shift window starts (Strict blocks only on transitions that have the SafeGate SIMOPS Safety Gate validator; see INSTALL).`,
      };
    }
  }

  return null;
}

export function computeGovernanceWarning(
  permit: PermitRecord | null,
  evaluation: PermitEvaluationResult | null,
  jiraIssue: JiraIssueSnapshot | null,
  now: Date = new Date(),
  options: { startWindowPolicy?: StartWindowPolicy; zoneName?: string } = {},
): string | null {
  return classifyGovernanceWarning(permit, evaluation, jiraIssue, now, options)?.message ?? null;
}