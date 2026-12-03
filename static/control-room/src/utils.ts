import { router } from '@forge/bridge';
import {
  HAZARD_LABELS,
  HAZARD_SHORT_LABELS,
  isSyntheticDemoKey,
  RELATION_LABELS,
  VALID_HAZARD_SET,
} from '../../../src/core/display';
import type { ZoneRelation } from './types';

export {
  HAZARD_LABELS,
  HAZARD_SHORT_LABELS,
  isSyntheticDemoKey,
  RELATION_LABELS,
  VALID_HAZARD_SET,
};
export {
  computeTimelineOriginMs,
  packZoneLanes,
  placePermitOnTimeline,
  SLOT_DURATION_MS,
  TIMELINE_SLOTS,
} from './timeline';
export type { TimelineBarPlacement } from './timeline';
export { getPermitVisualVariant, isPermitLiveExpired } from './permitVisuals';
export type { PermitVisualVariant } from './permitVisuals';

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

export function getLocalTimezoneBadge(now: Date = new Date()): string {
  try {
    const tzName =
      new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
        .formatToParts(now)
        .find((part) => part.type === 'timeZoneName')?.value ?? '';
    const offsetMinutes = -now.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const absMin = Math.abs(offsetMinutes);
    const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
    const mm = String(absMin % 60).padStart(2, '0');
    const offsetStr = `UTC${sign}${hh}:${mm}`;
    return tzName && tzName !== 'UTC' && tzName !== 'GMT'
      ? `All times UTC · Local: ${tzName} (${offsetStr})`
      : `All times UTC · Local: ${offsetStr}`;
  } catch {
    return 'All times UTC';
  }
}

export function openJiraIssue(issueKey: string): void {
  if (isSyntheticDemoKey(issueKey)) {
    return;
  }
  const target = `/browse/${encodeURIComponent(issueKey)}`;
  try {
    void router.open(target);
  } catch {
    window.open(target, '_blank', 'noopener,noreferrer');
  }
}