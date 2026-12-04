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
export {
  getPermitCountsAsLive,
  getPermitVisualVariant,
  isPermitLiveExpired,
} from './permitVisuals';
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

export function cleanBridgeErrorMessage(err: unknown, fallback = 'Operation failed.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw
    .replace(/^There was an error invoking the function\s*[-–:]\s*/i, '')
    .trim();
  return cleaned || fallback;
}

export function formatLocalWindowPreview(startIso: string, endIso: string): string | null {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return null;
  }
  try {
    const tzName =
      new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
        .formatToParts(s)
        .find((part) => part.type === 'timeZoneName')?.value ?? 'Local';
    const formatIsoLocalDate = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    const timeFmt = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const sDate = formatIsoLocalDate(s);
    const eDate = formatIsoLocalDate(e);
    const sTime = timeFmt.format(s);
    const eTime = timeFmt.format(e);
    return sDate === eDate
      ? `${sDate} ${sTime}–${eTime} ${tzName}`
      : `${sDate} ${sTime} – ${eDate} ${eTime} ${tzName}`;
  } catch {
    return null;
  }
}

export function formatUtcWindow(startIso: string, endIso: string): string {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return `${startIso} – ${endIso}`;
  }
  const s = new Date(startMs);
  const e = new Date(endMs);
  const dateFmt = (d: Date) => d.toISOString().slice(0, 10);
  const sDate = dateFmt(s);
  const eDate = dateFmt(e);
  if (sDate === eDate) {
    return `${sDate} ${formatUtcTime(startIso)}–${formatUtcTime(endIso)} UTC`;
  }
  return `${sDate} ${formatUtcTime(startIso)} – ${eDate} ${formatUtcTime(endIso)} UTC`;
}

export function formatUtcDateLabel(ms: number): string {
  const d = new Date(ms);
  return `${d.toISOString().slice(0, 10)} UTC`;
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