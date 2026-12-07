import type { FacilityConfig, PermitRecord } from '../core';
import { roundToNextHourUtc } from './draftInference';
import { findSafeWindowWithRestrictedFallback } from './safeWindows';

export interface CloneWindow {
  startTime: string;
  endTime: string;
}

/**
 * Window proposed by "Clone as New Permit" (E14): the first conflict-free slot from the next
 * full hour, with the same duration as the cancelled permit (2 h when unknown).
 * Returns null when no conflict-free slot is found, so the UI asks the user to pick one.
 */
export function cloneWindowFor(
  permit: PermitRecord,
  existingPermits: PermitRecord[],
  facility: FacilityConfig,
  now: Date,
  bufferMinutes: number,
): CloneWindow | null {
  const startMs = Date.parse(permit.startTime);
  const endMs = Date.parse(permit.endTime);
  const durationMinutes =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 60000)
      : 120;

  const earliest = roundToNextHourUtc(now);
  const slots = findSafeWindowWithRestrictedFallback(
    {
      zoneId: permit.zoneId,
      hazards: permit.hazards,
      durationMinutes,
      earliestStart: earliest.toISOString(),
      bufferMinutes,
      excludePermitId: permit.id,
      maxSuggestions: 1,
    },
    existingPermits,
    facility,
  );
  if (slots.length === 0) return null;
  return { startTime: slots[0].startTime, endTime: slots[0].endTime };
}
