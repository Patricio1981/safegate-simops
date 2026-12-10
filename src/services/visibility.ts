import { ConflictDetail, isSyntheticDemoKey, PermitEvaluationResult } from '../core';
import type { JiraSyncAdapter } from './jiraSync';

export const RESTRICTED_ISSUE_KEY = 'RESTRICTED-PERMIT';
export const RESTRICTED_ISSUE_TITLE = 'Restricted Jira Permit (Issue Security Level)';

export function isRealJiraIssueKey(issueKey: string): boolean {
  const normalized = issueKey.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]*-\d+$/.test(normalized) && !isSyntheticDemoKey(normalized);
}

/**
 * Resolves the set of real Jira issue keys visible to the calling user (respecting Jira
 * Issue Security Levels via `asUser()` JQL). Returns `null` when the adapter does not
 * implement visibility enforcement (e.g., unit-test noop adapters without security mocks).
 */
export async function resolveIssueVisibility(
  issueKeys: string[],
  jira: JiraSyncAdapter,
): Promise<{
  statusMap: Record<string, { statusName: string; statusCategoryKey: string }>;
  visibleKeys: Set<string> | null;
}> {
  if (jira.fetchIssuesVisibilityAndStatus) {
    const res = await jira.fetchIssuesVisibilityAndStatus(issueKeys);
    return {
      statusMap: res.statusMap,
      visibleKeys: res.visibleKeys,
    };
  }
  const statusMap = await jira.fetchIssuesStatusMap(issueKeys);
  return { statusMap, visibleKeys: null };
}

export function isIssueVisibleToCaller(
  issueKey: string,
  visibleKeys: Set<string> | null,
): boolean {
  if (visibleKeys === null) return true;
  if (!isRealJiraIssueKey(issueKey)) return true;
  return visibleKeys.has(issueKey.trim().toUpperCase());
}

/**
 * Redacts conflicting neighbor identifiers/titles that the current Jira user is not
 * permitted to view under Issue Security Levels, while preserving full physical SIMOPS
 * hazard verdicts, zones, severities, and time windows (safety never weakens).
 */
export function redactEvaluationConflicts(
  evaluation: PermitEvaluationResult,
  targetIssueKey: string,
  visibleKeys: Set<string> | null,
): PermitEvaluationResult {
  const advisories = evaluation.advisories ?? [];
  if (visibleKeys === null || (evaluation.conflicts.length === 0 && advisories.length === 0)) {
    return evaluation;
  }

  const normalizedTarget = targetIssueKey.trim().toUpperCase();
  const redactedKeys = new Set<string>();
  // v3.9.0: overlap advisories name other requests too, so they follow the same rule.
  const redactOne = (conflict: ConflictDetail): ConflictDetail => {
    const conflictKey = conflict.conflictingIssueKey.trim().toUpperCase();
    if (
      conflictKey === normalizedTarget ||
      isIssueVisibleToCaller(conflictKey, visibleKeys)
    ) {
      return conflict;
    }
    redactedKeys.add(conflictKey);
    return {
      ...conflict,
      conflictingPermitId: RESTRICTED_ISSUE_KEY,
      conflictingIssueKey: RESTRICTED_ISSUE_KEY,
      conflictingTitle: RESTRICTED_ISSUE_TITLE,
    };
  };
  const redactedConflicts: ConflictDetail[] = evaluation.conflicts.map(redactOne);
  const redactedAdvisories: ConflictDetail[] = advisories.map(redactOne);

  if (redactedKeys.size === 0) {
    return evaluation;
  }

  const scrub = (text: string): string => {
    let next = text;
    for (const hiddenKey of redactedKeys) {
      next = next.split(hiddenKey).join(RESTRICTED_ISSUE_KEY);
    }
    return next;
  };
  const redactedBlockReasons = evaluation.blockReasons.map(scrub);

  return {
    ...evaluation,
    conflicts: redactedConflicts.map((c) => ({ ...c, reason: scrub(c.reason) })),
    ...(evaluation.advisories
      ? { advisories: redactedAdvisories.map((c) => ({ ...c, reason: scrub(c.reason) })) }
      : {}),
    blockReasons: redactedBlockReasons,
  };
}
