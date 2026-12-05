import type { PermitEvaluationResult, PermitRecord } from './types';

export type PermitVisualVariant =
  | 'prohibited'
  | 'restricted'
  | 'issued'
  | 'pending'
  | 'inactive';

export function isPermitLiveExpired(
  permit: PermitRecord,
  nowMs: number = Date.now(),
): boolean {
  if (permit.status !== 'ISSUED') return false;
  const endMs = Date.parse(permit.endTime);
  return !Number.isNaN(endMs) && endMs <= nowMs;
}

/**
 * True when a permit still counts toward live Control Room state: it is ISSUED or PENDING and its
 * window has not ended. This mirrors the server-side KPIs/briefing so the map, the matrix
 * filter counts and the KPI strip always agree.
 */
export function getPermitCountsAsLive(
  permit: PermitRecord,
  nowMs: number = Date.now(),
): boolean {
  if (permit.status !== 'ISSUED' && permit.status !== 'PENDING') return false;
  const endMs = Date.parse(permit.endTime);
  return Number.isNaN(endMs) || endMs > nowMs;
}

export function getPermitVisualVariant(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  nowMs: number = Date.now(),
): { variant: PermitVisualVariant; badge: string } {
  if (permit.status === 'CANCELLED') {
    return { variant: 'inactive', badge: 'CANCELLED' };
  }
  if (permit.status === 'EXPIRED' || isPermitLiveExpired(permit, nowMs)) {
    return { variant: 'restricted', badge: 'EXPIRED (OVERDUE)' };
  }
  if (evaluation?.simopsStatus === 'PROHIBITED') {
    return { variant: 'prohibited', badge: 'BLOCKED' };
  }
  if (evaluation?.simopsStatus === 'RESTRICTED') {
    return { variant: 'restricted', badge: 'RESTRICTED' };
  }
  if (permit.status === 'ISSUED') {
    return { variant: 'issued', badge: 'ISSUED' };
  }
  return { variant: 'pending', badge: 'PENDING' };
}
/** Drawer button text that matches what the user can do with the permit in Jira (T21). */
export function permitJiraActionLabel(
  permit: Pick<PermitRecord, 'issueKey' | 'status'>,
  liveExpired: boolean,
): string {
  if (permit.status === 'PENDING' && !liveExpired) {
    return `Open ${permit.issueKey} in Jira to Reschedule / Approve ↗`;
  }
  if (permit.status === 'ISSUED' && !liveExpired) {
    return `Open ${permit.issueKey} in Jira to Monitor / Close ↗`;
  }
  return `Open ${permit.issueKey} in Jira ↗`;
}
