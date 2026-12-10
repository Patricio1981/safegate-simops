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
