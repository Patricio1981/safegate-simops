import { describe, expect, it } from 'vitest';
import type { PermitRecord } from '../core';
import { computeTimelineOriginMs } from '../../static/control-room/src/timeline';
import { getPermitVisualVariant } from '../../static/control-room/src/permitVisuals';

function permit(overrides: Partial<PermitRecord>): PermitRecord {
  return {
    id: 'P-1',
    issueKey: 'PLAT-1',
    title: 'Test permit',
    zoneId: 'ZONE_B',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-01T08:00:00.000Z',
    endTime: '2026-12-01T10:00:00.000Z',
    status: 'PENDING',
    completedChecklistIds: [],
    ...overrides,
  };
}

describe('Control Room timeline origin and live expiry', () => {
  const nowMs = Date.parse('2026-12-10T09:15:00.000Z');

  it('prefers upcoming permits over historical demo records', () => {
    const origin = computeTimelineOriginMs(
      [
        permit({ issueKey: 'OLD-1', startTime: '2026-12-01T08:00:00.000Z' }),
        permit({
          issueKey: 'LIVE-1',
          startTime: '2026-12-18T10:00:00.000Z',
          endTime: '2026-12-18T12:00:00.000Z',
        }),
      ],
      0,
      nowMs,
    );

    expect(new Date(origin).toISOString()).toBe('2026-12-18T10:00:00.000Z');
  });

  it('falls back to the most recent historical shift cluster', () => {
    const origin = computeTimelineOriginMs(
      [
        permit({ issueKey: 'OLD-1', startTime: '2026-12-01T08:00:00.000Z' }),
        permit({ issueKey: 'OLD-2', startTime: '2026-12-02T14:00:00.000Z' }),
      ],
      0,
      nowMs,
    );

    expect(new Date(origin).toISOString()).toBe('2026-12-02T14:00:00.000Z');
  });

  it('marks live-expired ISSUED permits as overdue instead of green issued', () => {
    const expired = permit({
      status: 'ISSUED',
      startTime: '2026-12-10T07:00:00.000Z',
      endTime: '2026-12-10T09:00:00.000Z',
    });

    const visual = getPermitVisualVariant(expired, undefined, nowMs);
    expect(visual.badge).toBe('EXPIRED (OVERDUE)');
    expect(visual.variant).not.toBe('issued');
  });
});