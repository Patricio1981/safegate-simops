import { router } from '@forge/bridge';
import type {
  HazardClass,
  PermitEvaluationResult,
  PermitRecord,
  ZoneRelation,
} from './types';

export const TIMELINE_SLOTS = 16; // 16 x 30-min slots = 8-hour shift window
export const SLOT_DURATION_MS = 30 * 60 * 1000;

export const HAZARD_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'Hot Work',
  FLAMMABLE_LINE: 'Flammable Line',
  CONFINED_SPACE: 'Confined Space',
  ELECTRICAL_LOTO: 'Electrical LOTO',
  OVERHEAD_CRANE: 'Overhead Crane',
  PRESSURE_NDT: 'Pressure / NDT',
};

export const HAZARD_SHORT_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'HOT',
  FLAMMABLE_LINE: 'FLAM',
  CONFINED_SPACE: 'CONF',
  ELECTRICAL_LOTO: 'LOTO',
  OVERHEAD_CRANE: 'CRANE',
  PRESSURE_NDT: 'NDT',
};

export function formatRelationBadge(relation: Exclude<ZoneRelation, 'NONE'>): {
  label: string;
  tone: 'same' | 'vertical' | 'adjacent';
} {
  switch (relation) {
    case 'SAME_ZONE':
      return { label: 'SAME ZONE', tone: 'same' };
    case 'VERTICAL_ABOVE':
      return { label: 'VERTICAL ABOVE', tone: 'vertical' };
    case 'VERTICAL_BELOW':
      return { label: 'VERTICAL BELOW', tone: 'vertical' };
    case 'ADJACENT_ZONE':
      return { label: 'ADJACENT', tone: 'adjacent' };
  }
}

export function formatUtcTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatUtcWindow(startIso: string, endIso: string): string {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return `${startIso} – ${endIso}`;
  }
  const s = new Date(startMs);
  const e = new Date(endMs);
  const sameDay =
    s.getUTCFullYear() === e.getUTCFullYear() &&
    s.getUTCMonth() === e.getUTCMonth() &&
    s.getUTCDate() === e.getUTCDate();

  const dateFmt = (d: Date) => {
    const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${mon} ${day}`;
  };

  if (sameDay) {
    return `${dateFmt(s)}, ${formatUtcTime(startIso)}–${formatUtcTime(endIso)} UTC`;
  }
  return `${dateFmt(s)} ${formatUtcTime(startIso)} – ${dateFmt(e)} ${formatUtcTime(endIso)} UTC`;
}

export function formatUtcDateLabel(ms: number): string {
  const d = new Date(ms);
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${mon} ${day}, ${d.getUTCFullYear()} UTC`;
}

export function computeTimelineOriginMs(permits: PermitRecord[], offsetHours: number): number {
  const active = permits.filter((p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED');
  const source = active.length > 0 ? active : permits;

  let baseMs: number;
  if (source.length > 0) {
    const validStarts = source
      .map((p) => Date.parse(p.startTime))
      .filter((t) => !Number.isNaN(t));
    if (validStarts.length > 0) {
      const earliest = Math.min(...validStarts);
      const d = new Date(earliest);
      d.setUTCMinutes(d.getUTCMinutes() < 30 ? 0 : 30, 0, 0);
      baseMs = d.getTime();
    } else {
      const now = new Date();
      now.setUTCMinutes(0, 0, 0);
      baseMs = now.getTime();
    }
  } else {
    const now = new Date();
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

export type PermitVisualVariant = 'prohibited' | 'restricted' | 'issued' | 'pending' | 'inactive';

export function getPermitVisualVariant(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
): { variant: PermitVisualVariant; badge: string } {
  if (permit.status === 'CANCELLED') {
    return { variant: 'inactive', badge: 'CANCELLED' };
  }
  if (permit.status === 'EXPIRED') {
    return { variant: 'inactive', badge: 'EXPIRED' };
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

export function openJiraIssue(issueKey: string): void {
  const target = `/browse/${encodeURIComponent(issueKey)}`;
  try {
    void router.open(target);
  } catch {
    window.open(target, '_blank', 'noopener,noreferrer');
  }
}
