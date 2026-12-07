import type { PermitEvaluationResult, PermitRecord } from './types';

export const TIMELINE_SLOTS = 16; // 16 x 30-min slots = 8-hour shift window
export const SLOT_DURATION_MS = 30 * 60 * 1000;

/** v3.8.0 (T35): the matrix can show an 8-hour shift or a 24-hour day. */
export type TimelineScaleId = '8H' | '24H';

export interface TimelineScale {
  id: TimelineScaleId;
  label: string;
  slots: number;
  slotMinutes: number;
  slotMs: number;
  /** Hours moved by the -/+ pan buttons. */
  panHours: number;
  /** Hours of the window, for user-facing text. */
  windowHours: number;
}

export const TIMELINE_SCALES: Record<TimelineScaleId, TimelineScale> = {
  '8H': {
    id: '8H',
    label: '8 h',
    slots: TIMELINE_SLOTS,
    slotMinutes: 30,
    slotMs: SLOT_DURATION_MS,
    panHours: 2,
    windowHours: 8,
  },
  '24H': {
    id: '24H',
    label: '24 h',
    slots: 24,
    slotMinutes: 60,
    slotMs: 60 * 60 * 1000,
    panHours: 6,
    windowHours: 24,
  },
};

export function getTimelineScale(id: string | null | undefined): TimelineScale {
  return id === '24H' ? TIMELINE_SCALES['24H'] : TIMELINE_SCALES['8H'];
}

/** Header cells: every slot gets a grid line; labels on every hour (8 h) or every 3 hours (24 h). */
export function buildSlotHeaders(
  originMs: number,
  scale: TimelineScale = TIMELINE_SCALES['8H'],
): Array<{ index: number; ms: number; isHour: boolean; showLabel: boolean }> {
  const out: Array<{ index: number; ms: number; isHour: boolean; showLabel: boolean }> = [];
  for (let i = 0; i < scale.slots; i++) {
    const ms = originMs + i * scale.slotMs;
    const d = new Date(ms);
    const isHour = d.getUTCMinutes() === 0;
    const showLabel = scale.id === '24H' ? isHour && d.getUTCHours() % 3 === 0 : isHour;
    out.push({ index: i, ms, isHour, showLabel });
  }
  return out;
}

export function computeTimelineOriginMs(
  permits: PermitRecord[],
  offsetHours: number,
  nowMs: number = Date.now(),
  scale: TimelineScale = TIMELINE_SCALES['8H'],
): number {
  const alignToHour = scale.slotMinutes >= 60;
  const nonTerminal = permits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED',
  );
  const liveOrUpcoming = nonTerminal.filter((p) => {
    const endMs = Date.parse(p.endTime);
    return !Number.isNaN(endMs) && endMs > nowMs;
  });

  // Prefer the current/future shift cluster. With none, anchor to the most recent overdue
  // ISSUED permit (the matrix still draws it as OVERDUE). Expired drafts are never drawn, so
  // they must not pull the grid back to their day: then the grid opens on now (E2E 7 Dec, E8).
  const overdueIssued = nonTerminal.filter((p) => p.status === 'ISSUED');
  const source = liveOrUpcoming.length > 0 ? liveOrUpcoming : overdueIssued;
  const hasLiveAnchor = liveOrUpcoming.length > 0;

  let baseMs: number;
  if (source.length > 0) {
    const validStarts = source
      .map((p) => Date.parse(p.startTime))
      .filter((t) => !Number.isNaN(t));
    if (validStarts.length > 0) {
      const anchor = hasLiveAnchor ? Math.min(...validStarts) : Math.max(...validStarts);
      const d = new Date(anchor);
      d.setUTCMinutes(alignToHour || d.getUTCMinutes() < 30 ? 0 : 30, 0, 0);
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
  startSlot: number; // 1..scale.slots
  spanSlots: number; // 1..scale.slots
  bufferStartSlot: number; // 1..scale.slots + 1
  bufferTailSlots: number; // 0..scale.slots
  clippedLeft: boolean;
  clippedRight: boolean;
}

export function placePermitOnTimeline(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  originMs: number,
  bufferMinutes = 0,
  scale: TimelineScale = TIMELINE_SCALES['8H'],
): TimelineBarPlacement | null {
  const slots = scale.slots;
  const slotMs = scale.slotMs;
  const startMs = Date.parse(permit.startTime);
  const endMs = Date.parse(permit.endTime);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return null;
  }

  const windowEndMs = originMs + slots * slotMs;
  if (endMs <= originMs || startMs >= windowEndMs) {
    return null;
  }

  const rawStart = Math.floor((startMs - originMs) / slotMs);
  const rawEnd = Math.ceil((endMs - originMs) / slotMs);

  const clampedStart = Math.max(0, Math.min(slots - 1, rawStart));
  const clampedEnd = Math.max(clampedStart + 1, Math.min(slots, rawEnd));

  const startSlot = clampedStart + 1;
  const spanSlots = clampedEnd - clampedStart;
  const clippedRight = endMs > windowEndMs;
  const bufferStartSlot = startSlot + spanSlots;
  const requestedBufferSlots =
    !clippedRight && bufferMinutes > 0 ? Math.ceil(bufferMinutes / scale.slotMinutes) : 0;
  const remainingSlots = Math.max(0, slots - (bufferStartSlot - 1));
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