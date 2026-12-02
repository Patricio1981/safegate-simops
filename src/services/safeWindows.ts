import {
  FacilityConfig,
  findNextSafeWindow,
  PermitRecord,
  SafeWindowRequest,
  SafeWindowSlot,
} from '../core';

const DEFAULT_ALIGNMENT_MINUTES = 30;

/**
 * Live rescheduling must never offer a slot in the past. Deterministic callers that
 * need historical windows (for example the offline eval suite) should keep calling
 * `findNextSafeWindow` directly with their fixed `earliestStart`.
 */
export function clampEarliestStartToNow(
  earliestStart: string,
  now: Date,
  alignmentMinutes: number = DEFAULT_ALIGNMENT_MINUTES,
): string {
  const earliestMs = Date.parse(earliestStart);
  const nowMs = now.getTime();
  if (Number.isNaN(earliestMs) || earliestMs >= nowMs) {
    return earliestStart;
  }

  const intervalMs = Math.max(1, alignmentMinutes) * 60 * 1000;
  const alignedNowMs = Math.ceil(nowMs / intervalMs) * intervalMs;
  return new Date(alignedNowMs).toISOString();
}

/**
 * Coordinators may use a RESTRICTED slot when no fully CLEAR slot exists (for example
 * an intra-permit RESTRICTED hazard pair). Autonomous Rovo rescheduling still enforces
 * CLEAR-only later in `applySafeWindow({ requireClearOnly: true })`.
 */
export function findSafeWindowWithRestrictedFallback(
  request: SafeWindowRequest,
  existingPermits: PermitRecord[],
  facility: FacilityConfig,
): SafeWindowSlot[] {
  const requestedAllowRestricted = request.allowRestricted ?? false;
  const primary = findNextSafeWindow(
    { ...request, allowRestricted: requestedAllowRestricted },
    existingPermits,
    facility,
  );
  if (primary.length > 0 || requestedAllowRestricted) {
    return primary;
  }
  return findNextSafeWindow(
    { ...request, allowRestricted: true },
    existingPermits,
    facility,
  );
}