import type { PermitEvaluationResult, PermitRecord } from '../core';
import { isSyntheticDemoKey } from '../core';
import type { JiraIssueSnapshot } from './jiraSync';

export { isSyntheticDemoKey };

export function boundedString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function isPermitLiveExpired(permit: PermitRecord, now: Date): boolean {
  if (permit.status !== 'ISSUED') return false;
  const endMs = Date.parse(permit.endTime);
  return !Number.isNaN(endMs) && endMs <= now.getTime();
}

export function computeGovernanceWarning(
  permit: PermitRecord | null,
  evaluation: PermitEvaluationResult | null,
  jiraIssue: JiraIssueSnapshot | null,
  now: Date = new Date(),
): string | null {
  if (!permit || !jiraIssue) return null;

  if (isPermitLiveExpired(permit, now)) {
    if (jiraIssue.statusCategoryKey === 'indeterminate') {
      return `Governance alert: Jira issue status is "${jiraIssue.statusName}" while issued SafeGate PTW has EXPIRED (endTime ${permit.endTime} <= current UTC time). Halt work immediately and renew or hand back the permit.`;
    }
    return null;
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