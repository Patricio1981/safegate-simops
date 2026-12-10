import type { PermitDecision, PermitRecord, SimopsStatus } from '../core';
import { getDecisionLozengeAppearance } from './timeUtils';

type LozengeAppearance = 'removed' | 'moved' | 'success' | 'default' | 'inprogress';

export interface PanelBadge {
  text: string;
  appearance: LozengeAppearance;
}

export interface PanelBadges {
  simops: PanelBadge;
  ptw: PanelBadge;
  /** Shown only while the pre-work checklist is incomplete on an open permit (F-20). */
  checklist?: PanelBadge;
}

/**
 * Header badges of the issue panel (F-15, F-20). One status per permit:
 * - the SIMOPS badge shows the spatial verdict (CLEAR / RESTRICTED / PROHIBITED / INVALID), never
 *   the checklist state, so it matches the simops-* Jira label;
 * - a closed permit (CANCELLED) shows CLOSED: a historical record is not re-evaluated against
 *   live permits.
 */
export function buildPanelBadges(
  permit: Pick<PermitRecord, 'status' | 'closeReason'> | null | undefined,
  evaluation: { simopsStatus: SimopsStatus; decision: PermitDecision } | null | undefined,
  liveExpired: boolean,
): PanelBadges {
  if (permit?.status === 'CANCELLED') {
    return {
      simops: { text: 'SIMOPS: CLOSED', appearance: 'default' },
      ptw: {
        text:
          permit.closeReason === 'COMPLETED'
            ? 'PTW: CLOSED (WORK COMPLETED)'
            : 'PTW: CANCELLED',
        appearance: 'default',
      },
    };
  }
  const simopsStatus = evaluation?.simopsStatus;
  const badges: PanelBadges = {
    simops: {
      text: `SIMOPS: ${simopsStatus ?? 'PENDING'}`,
      appearance: getDecisionLozengeAppearance(simopsStatus),
    },
    ptw: {
      text: `PTW: ${liveExpired ? 'EXPIRED (OVERDUE)' : (permit?.status ?? 'PENDING')}`,
      appearance: liveExpired
        ? 'default'
        : permit?.status === 'ISSUED'
          ? 'success'
          : 'inprogress',
    },
  };
  if (
    permit &&
    permit.status !== 'ISSUED' &&
    !liveExpired &&
    evaluation?.decision === 'INCOMPLETE'
  ) {
    badges.checklist = { text: 'CHECKLIST INCOMPLETE', appearance: 'default' };
  }
  return badges;
}

/** A closed permit is an immutable record: start new work with "Clone as New Permit" (F-15). */
export function canEditPermitScope(permit: Pick<PermitRecord, 'status'> | null | undefined): boolean {
  return Boolean(permit) && permit?.status !== 'CANCELLED' && permit?.status !== 'EXPIRED';
}

type ScopeFields = Pick<PermitRecord, 'zoneId' | 'hazards' | 'startTime' | 'endTime'>;

function sameScope(a: ScopeFields, b: ScopeFields): boolean {
  return (
    a.zoneId === b.zoneId &&
    a.startTime === b.startTime &&
    a.endTime === b.endTime &&
    a.hazards.slice().sort().join(',') === b.hazards.slice().sort().join(',')
  );
}

/**
 * Review R7: the panel blocks Save for a window that already ended only where the server would
 * refuse it (F-19): a new permit, a changed scope, or a closed/expired permit being re-opened.
 * Saving other fields of an unchanged scope stays possible.
 */
export function isEndedWindowSaveBlocked(
  current: (ScopeFields & { status: string }) | null | undefined,
  proposed: ScopeFields,
  nowMs: number,
): boolean {
  const endMs = Date.parse(proposed.endTime);
  if (Number.isNaN(endMs) || endMs > nowMs) return false;
  if (!current) return true;
  if (current.status === 'CANCELLED' || current.status === 'EXPIRED') return true;
  return !sameScope(current, proposed);
}

const refreshedAfterLabelFix = new Set<string>();

/**
 * Review R6: after a load that corrected stale labels the issue view is refreshed once per issue
 * per panel session, so a label write that keeps failing can never cause a refresh loop.
 */
export function shouldRefreshAfterLabelFix(issueKey: string): boolean {
  if (refreshedAfterLabelFix.has(issueKey)) return false;
  refreshedAfterLabelFix.add(issueKey);
  return true;
}
