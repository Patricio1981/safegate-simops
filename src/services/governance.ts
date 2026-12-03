import type { PermitEvaluationResult, PermitRecord } from '../core';
import { isPermitEffectivelyExpired, isSyntheticDemoKey } from '../core';
import type { JiraIssueSnapshot } from './jiraSync';

export { isSyntheticDemoKey };

export function boundedString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function isIssuedPermitExpired(permit: PermitRecord, now: Date): boolean {
  return permit.status === 'ISSUED' && isPermitEffectivelyExpired(permit, now.getTime());
}

export function computeGovernanceWarning(
  permit: PermitRecord | null,
  evaluation: PermitEvaluationResult | null,
  jiraIssue: JiraIssueSnapshot | null,
  now: Date = new Date(),
): string | null {
  if (!permit || !jiraIssue) return null;

  if (isPermitEffectivelyExpired(permit, now.getTime())) {
    if (permit.status === 'ISSUED') {
      if (jiraIssue.statusCategoryKey === 'indeterminate') {
        return `Governance alert: Jira issue status is "${jiraIssue.statusName}" while issued SafeGate PTW has EXPIRED (endTime ${permit.endTime} <= current UTC time). Halt work immediately and renew or hand back the permit.`;
      }
      return null;
    }
    if (permit.status === 'PENDING') {
      if (jiraIssue.statusCategoryKey === 'indeterminate' || jiraIssue.statusCategoryKey === 'done') {
        return `Governance alert: Jira issue status is "${jiraIssue.statusName}" before SafeGate Permit-to-Work authorization (PTW status: PENDING, window expired at ${permit.endTime}). Complete pre-work gates with a valid future window and issue the permit.`;
      }
      return null;
    }
  }

  if (permit.status === 'CANCELLED' || permit.status === 'EXPIRED') {
    if (jiraIssue.statusCategoryKey === 'indeterminate') {
      return `Governance alert: Jira issue status is "${jiraIssue.statusName}" while SafeGate PTW is ${permit.status}. Halt unauthorized work immediately — a ${permit.status.toLowerCase()} permit cannot authorize active execution.`;
    }
    return null;
  }

  const isActiveOrDoneInJira =
    jiraIssue.statusCategoryKey === 'indeterminate' || jiraIssue.statusCategoryKey === 'done';

  if (!isActiveOrDoneInJira) return null;

  if (evaluation?.simopsStatus === 'PROHIBITED') {
    return `Governance alert: Jira issue status is "${jiraIssue.statusName}" while a PROHIBITED SIMOPS collision is active. Halt work immediately or attach the optional SafeGate Workflow Validator to block premature transitions.`;
  }
  if (permit.status !== 'ISSUED') {
    return `Governance alert: Jira issue status is "${jiraIssue.statusName}" before SafeGate Permit-to-Work authorization (PTW status: ${permit.status}). Complete pre-work gates and issue the permit.`;
  }
  return null;
}