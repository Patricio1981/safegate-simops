import type { PermitEvaluationResult, PermitRecord } from './types';

export const TIMELINE_SLOTS = 16; // 16 x 30-min slots = 8-hour shift window
export const SLOT_DURATION_MS = 30 * 60 * 1000;

export function computeTimelineOriginMs(
  permits: PermitRecord[],
  offsetHours: number,
  nowMs: number = Date.now(),
): number {
  const nonTerminal = permits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED',
  );
  const liveOrUpcoming = nonTerminal.filter((p) => {
    const endMs = Date.parse(p.endTime);
    return !Number.isNaN(endMs) && endMs > nowMs;
  });

  // Prefer the current/future shift cluster. If every permit is historical, anchor to the
  // most recent shift rather than the oldest record so the default grid remains useful.
  const source =
    liveOrUpcoming.length > 0
      ? liveOrUpcoming
      : nonTerminal.length > 0
        ? nonTerminal
        : permits;
  const hasLiveAnchor = liveOrUpcoming.length > 0;

  let baseMs: number;
  if (source.length > 0) {
    const validStarts = source
      .map((p) => Date.parse(p.startTime))
      .filter((t) => !Number.isNaN(t));
    if (validStarts.length > 0) {
      const anchor = hasLiveAnchor ? Math.min(...validStarts) : Math.max(...validStarts);
      const d = new Date(anchor);
      d.setUTCMinutes(d.getUTCMinutes() < 30 ? 0 : 30, 0, 0);
      baseMs = d.getTime();
    } else {
      const now = new Date(nowMs);
      now.setUTCMinutes(0, 0, 0);
      baseMs = now.getTime();
    }
  } else {
    const now = new Date(nowMs);
    now.setUTCMinutes(0, 0, 0);
    baseMs = now.getTime();
  }

  return baseMs + offsetHours * 60 * 60 * 1000;
}

export interface TimelineBarPlacement {
  permit: PermitRecord;
  evaluation: PermitEvaluationResult | undefined;
  startSlot: number; // 1..TIMELINE_SLOTS
  spanSlots: number; // 1..TIMELINE_SLOTS
  bufferStartSlot: number; // 1..TIMELINE_SLOTS + 1
  bufferTailSlots: number; // 0..TIMELINE_SLOTS
  clippedLeft: boolean;
  clippedRight: boolean;
}

export function placePermitOnTimeline(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  originMs: number,
  bufferMinutes = 0,
): TimelineBarPlacement | null {
  const startMs = Date.parse(permit.startTime);
  const endMs = Date.parse(permit.endTime);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return null;
  }

  const windowEndMs = originMs + TIMELINE_SLOTS * SLOT_DURATION_MS;
  if (endMs <= originMs || startMs >= windowEndMs) {
    return null;
  }

  const rawStart = Math.floor((startMs - originMs) / SLOT_DURATION_MS);
  const rawEnd = Math.ceil((endMs - originMs) / SLOT_DURATION_MS);

  const clampedStart = Math.max(0, Math.min(TIMELINE_SLOTS - 1, rawStart));
  const clampedEnd = Math.max(clampedStart + 1, Math.min(TIMELINE_SLOTS, rawEnd));

  const startSlot = clampedStart + 1;
  const spanSlots = clampedEnd - clampedStart;
  const clippedRight = endMs > windowEndMs;
  const bufferStartSlot = startSlot + spanSlots;
  const requestedBufferSlots =
    !clippedRight && bufferMinutes > 0 ? Math.ceil(bufferMinutes / 30) : 0;
  const remainingSlots = Math.max(0, TIMELINE_SLOTS - (bufferStartSlot - 1));
  const bufferTailSlots = Math.min(requestedBufferSlots, remainingSlots);

  return {
    permit,
    evaluation,
    startSlot,
    spanSlots,
    bufferStartSlot,
    bufferTailSlots,
    clippedLeft: startMs < originMs,
    clippedRight,
  };
}

/**
 * Packs overlapping permits (including their trailing safety buffer tail) in the same zone
 * into non-overlapping horizontal lanes so that concurrent or buffer-colliding permits
 * never obscure each other in the CSS grid.
 */
export function packZoneLanes(placements: TimelineBarPlacement[]): TimelineBarPlacement[][] {
  const sorted = placements
    .slice()
    .sort((a, b) => a.startSlot - b.startSlot || b.spanSlots - a.spanSlots);

  const lanes: TimelineBarPlacement[][] = [];
  for (const item of sorted) {
    let placed = false;
    for (const lane of lanes) {
      const last = lane[lane.length - 1];
      if (last.startSlot + last.spanSlots + last.bufferTailSlots <= item.startSlot) {
        lane.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) {
      lanes.push([item]);
    }
  }
  return lanes;
}