import { describe, expect, it } from 'vitest';
import type { PermitEvaluationResult, PermitRecord, ZoneNode } from '../core';
import { MAX_CUSTOM_ZONES } from '../core/facilityValidation';
import {
  computeTopologyLayout,
  MAP_SVG_WIDTH,
  MAX_CARDS_PER_ROW,
  maxNameCharsForWidth,
} from '../../static/control-room/src/topologyLayout';
import {
  computeTimelineOriginMs,
  getTimelineScale,
  placePermitOnTimeline,
  TIMELINE_SCALES,
} from '../../static/control-room/src/timeline';
import {
  computeMatrixFilterCounts,
  filterMatrixPermits,
  matchesMatrixFilter,
} from '../../static/control-room/src/matrixFilters';

function zone(id: string, level: ZoneNode['level'], extra: Partial<ZoneNode> = {}): ZoneNode {
  return { id, name: `Zone ${id}`, level, adjacentZones: [], zonesBelow: [], zonesAbove: [], ...extra };
}

function permit(overrides: Partial<PermitRecord>): PermitRecord {
  return {
    id: 'P-1',
    issueKey: 'EVSG-1',
    title: 'Test permit',
    zoneId: 'ZONE_A',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-10T08:00:00.000Z',
    endTime: '2026-12-10T10:00:00.000Z',
    status: 'PENDING',
    completedChecklistIds: [],
    ...overrides,
  };
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe('v3.8.0 T34: topology map wraps a level into several rows', () => {
  it('allows 16 zones per custom facility', () => {
    expect(MAX_CUSTOM_ZONES).toBe(16);
  });

  it('places 16 zones on one level in 4 rows of 4, without overlap, inside the SVG', () => {
    const zones = Array.from({ length: 16 }, (_, i) => zone(`Z_${i + 1}`, 'GROUND'));
    const layout = computeTopologyLayout(zones);
    expect(layout.tiers).toHaveLength(1);
    expect(layout.tiers[0].rowCount).toBe(4);
    expect(layout.nodes).toHaveLength(16);
    for (const n of layout.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w).toBeLessThanOrEqual(MAP_SVG_WIDTH);
      expect(n.y).toBeGreaterThanOrEqual(layout.tiers[0].y);
      expect(n.y + n.h).toBeLessThanOrEqual(layout.tiers[0].y + layout.tiers[0].height);
      expect(n.y + n.h).toBeLessThanOrEqual(layout.svgHeight);
    }
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        expect(overlaps(layout.nodes[i], layout.nodes[j])).toBe(false);
      }
    }
    const rows = new Set(layout.nodes.map((n) => n.y));
    expect(rows.size).toBe(4);
  });

  it('keeps small levels on a single row with the original tier height', () => {
    const zones = [zone('A', 'ROOF'), zone('B', 'ROOF'), zone('C', 'GROUND')];
    const layout = computeTopologyLayout(zones);
    expect(layout.tiers.map((t) => t.rowCount)).toEqual([1, 1]);
    expect(layout.tiers[0].height).toBe(96);
    expect(layout.nodes.filter((n) => n.zone.level === 'ROOF').every((n) => n.y === layout.nodes[0].y)).toBe(true);
  });

  it('balances rows (5 zones -> 3 + 2, not 4 + 1) and never exceeds the row maximum', () => {
    const zones = Array.from({ length: 5 }, (_, i) => zone(`Z_${i + 1}`, 'ELEVATED'));
    const layout = computeTopologyLayout(zones);
    const perRow = new Map<number, number>();
    for (const n of layout.nodes) perRow.set(n.y, (perRow.get(n.y) ?? 0) + 1);
    expect([...perRow.values()].sort()).toEqual([2, 3]);
    expect(Math.max(...perRow.values())).toBeLessThanOrEqual(MAX_CARDS_PER_ROW);
  });

  it('stacks tiers in level order and does not let them overlap', () => {
    const zones = [
      ...Array.from({ length: 8 }, (_, i) => zone(`R_${i + 1}`, 'ROOF')),
      ...Array.from({ length: 8 }, (_, i) => zone(`G_${i + 1}`, 'GROUND')),
    ];
    const layout = computeTopologyLayout(zones);
    expect(layout.tiers.map((t) => t.level)).toEqual(['ROOF', 'GROUND']);
    const [roof, ground] = layout.tiers;
    expect(roof.y + roof.height).toBeLessThan(ground.y);
    expect(ground.y + ground.height).toBeLessThanOrEqual(layout.svgHeight);
  });

  it('draws adjacency on the same row as a straight line and across rows as a curve', () => {
    const zones = Array.from({ length: 8 }, (_, i) =>
      zone(`Z_${i + 1}`, 'GROUND', {
        adjacentZones: i === 0 ? ['Z_2', 'Z_8'] : i === 1 ? ['Z_1'] : i === 7 ? ['Z_1'] : [],
      }),
    );
    const layout = computeTopologyLayout(zones);
    const sameRow = layout.adjacentPaths.find((p) => p.pairKey === 'Z_1::Z_2');
    const crossRow = layout.adjacentPaths.find((p) => p.pairKey === 'Z_1::Z_8');
    expect(sameRow?.d.startsWith('M') && sameRow.d.includes(' L ')).toBe(true);
    expect(crossRow?.d.includes(' C ')).toBe(true);
    expect(layout.adjacentPaths).toHaveLength(2);
  });

  it('truncates names by card width so text stays inside the card', () => {
    expect(maxNameCharsForWidth(246)).toBeGreaterThanOrEqual(26);
    expect(maxNameCharsForWidth(160)).toBeLessThan(maxNameCharsForWidth(246));
    expect(maxNameCharsForWidth(40)).toBeGreaterThanOrEqual(6);
  });
});

describe('v3.8.0 T35: matrix 8 h / 24 h scales', () => {
  it('defines an 8 h view (16 x 30 min) and a 24 h view (24 x 60 min)', () => {
    expect(TIMELINE_SCALES['8H'].slots).toBe(16);
    expect(TIMELINE_SCALES['8H'].slotMinutes).toBe(30);
    expect(TIMELINE_SCALES['24H'].slots).toBe(24);
    expect(TIMELINE_SCALES['24H'].slotMinutes).toBe(60);
    expect(getTimelineScale('unknown')).toBe(TIMELINE_SCALES['8H']);
  });

  it('places a permit at 18:00-20:00 inside a 24 h window starting at 00:00', () => {
    const origin = Date.parse('2026-12-10T00:00:00.000Z');
    const placement = placePermitOnTimeline(
      permit({ startTime: '2026-12-10T18:00:00.000Z', endTime: '2026-12-10T20:00:00.000Z' }),
      undefined,
      origin,
      30,
      TIMELINE_SCALES['24H'],
    );
    expect(placement).not.toBeNull();
    expect(placement?.startSlot).toBe(19);
    expect(placement?.spanSlots).toBe(2);
    // 30 min buffer rounds up to one 60-min slot
    expect(placement?.bufferTailSlots).toBe(1);
    // the same permit is outside the 8 h view
    expect(placePermitOnTimeline(permit({ startTime: '2026-12-10T18:00:00.000Z', endTime: '2026-12-10T20:00:00.000Z' }), undefined, origin, 30)).toBeNull();
  });

  it('keeps the 8 h behaviour unchanged by default', () => {
    const origin = Date.parse('2026-12-10T08:00:00.000Z');
    const placement = placePermitOnTimeline(permit({}), undefined, origin, 30);
    expect(placement?.startSlot).toBe(1);
    expect(placement?.spanSlots).toBe(4);
    expect(placement?.bufferTailSlots).toBe(1);
  });

  it('aligns the 24 h origin to the hour and the 8 h origin to the half hour', () => {
    const nowMs = Date.parse('2026-12-10T07:00:00.000Z');
    const permits = [permit({ startTime: '2026-12-10T08:40:00.000Z', endTime: '2026-12-10T10:00:00.000Z' })];
    expect(new Date(computeTimelineOriginMs(permits, 0, nowMs)).toISOString()).toBe('2026-12-10T08:30:00.000Z');
    expect(new Date(computeTimelineOriginMs(permits, 0, nowMs, TIMELINE_SCALES['24H'])).toISOString()).toBe(
      '2026-12-10T08:00:00.000Z',
    );
  });
});

describe('v3.8.0 T41: matrix filters are pure', () => {
  const evaluation = (simopsStatus: PermitEvaluationResult['simopsStatus'], vertical = false) =>
    ({
      simopsStatus,
      conflicts: vertical ? [{ relation: 'VERTICAL_ABOVE' }] : [],
    }) as unknown as PermitEvaluationResult;

  const nowMs = Date.parse('2026-12-10T09:00:00.000Z');
  const live = permit({ issueKey: 'L-1', status: 'ISSUED', hazards: ['HOT_WORK'] });
  const overdue = permit({
    issueKey: 'O-1',
    status: 'ISSUED',
    hazards: ['ELECTRICAL_LOTO'],
    startTime: '2026-12-10T05:00:00.000Z',
    endTime: '2026-12-10T07:00:00.000Z',
  });
  const evaluations = { 'L-1': evaluation('PROHIBITED', true), 'O-1': evaluation('PROHIBITED') };

  it('matches each filter id', () => {
    expect(matchesMatrixFilter(live, evaluations['L-1'], 'BLOCKED')).toBe(true);
    expect(matchesMatrixFilter(live, evaluations['L-1'], 'RESTRICTED')).toBe(false);
    expect(matchesMatrixFilter(live, evaluations['L-1'], 'VERTICAL')).toBe(true);
    expect(matchesMatrixFilter(live, undefined, 'HOT_WORK')).toBe(true);
    expect(matchesMatrixFilter(live, undefined, 'FLAMMABLE_LINE')).toBe(false);
  });

  it('does not count an overdue permit as blocked, but still counts its hazard', () => {
    const counts = computeMatrixFilterCounts([live, overdue], evaluations, nowMs);
    expect(counts.ALL).toBe(2);
    expect(counts.BLOCKED).toBe(1);
    expect(counts.ELECTRICAL_LOTO).toBe(1);
    expect(filterMatrixPermits([live, overdue], evaluations, 'BLOCKED', nowMs).map((p) => p.issueKey)).toEqual(['L-1']);
    expect(filterMatrixPermits([live, overdue], evaluations, 'ALL', nowMs)).toHaveLength(2);
  });
});
