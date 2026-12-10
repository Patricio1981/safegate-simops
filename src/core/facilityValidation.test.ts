import { describe, expect, it } from 'vitest';
import { DATA_CENTER_FACILITY } from './facilities';
import {
  diffRemovedIntrinsicRestrictions,
  MAX_CUSTOM_ZONES,
  slugifyZoneId,
  validateFacilityConfig,
} from './facilityValidation';
import { PermitRecord } from './types';

function makePermit(overrides: Partial<PermitRecord> = {}): PermitRecord {
  return {
    id: overrides.id ?? 'HOSP-1',
    issueKey: overrides.issueKey ?? 'HOSP-1',
    title: overrides.title ?? 'Welding in Wing A',
    zoneId: overrides.zoneId ?? 'WING_A',
    hazards: overrides.hazards ?? ['HOT_WORK'],
    startTime: overrides.startTime ?? '2026-12-10T10:00:00.000Z',
    endTime: overrides.endTime ?? '2026-12-10T12:00:00.000Z',
    status: overrides.status ?? 'ISSUED',
    completedChecklistIds: overrides.completedChecklistIds ?? [],
  };
}

describe('validateFacilityConfig — deterministic CUSTOM topology validator', () => {
  it('auto-symmetrizes adjacent and vertical zone relationships', () => {
    const res = validateFacilityConfig({
      name: 'Hospital Wing Renovation',
      zones: [
        {
          id: 'wing_a',
          name: 'Surgical Wing A',
          level: 'GROUND',
          adjacentZones: ['WING_B'],
          zonesBelow: [],
          zonesAbove: [],
        },
        {
          id: 'WING_B',
          name: 'Imaging Suite B',
          level: 'GROUND',
          adjacentZones: [],
          zonesBelow: [],
          zonesAbove: [],
        },
        {
          id: 'ROOF_HVAC',
          name: 'Rooftop Air Handling Unit',
          level: 'ROOF',
          adjacentZones: [],
          zonesBelow: ['WING_A'],
          zonesAbove: [],
        },
      ],
    });

    expect(res.valid).toBe(true);
    if (!res.valid) return;

    const wingA = res.facility.zones.find((z) => z.id === 'WING_A')!;
    const wingB = res.facility.zones.find((z) => z.id === 'WING_B')!;
    const roof = res.facility.zones.find((z) => z.id === 'ROOF_HVAC')!;

    expect(wingA.adjacentZones).toEqual(['WING_B']);
    expect(wingB.adjacentZones).toEqual(['WING_A']);
    expect(roof.zonesBelow).toEqual(['WING_A']);
    expect(wingA.zonesAbove).toEqual(['ROOF_HVAC']);
  });

  it('rejects self-references in adjacent, below, and above relations', () => {
    const res = validateFacilityConfig({
      name: 'Self Ref Site',
      zones: [
        {
          id: 'ZONE_1',
          name: 'Zone 1',
          level: 'GROUND',
          adjacentZones: ['ZONE_1'],
          zonesBelow: ['ZONE_1'],
          zonesAbove: ['ZONE_1'],
        },
      ],
    });

    expect(res.valid).toBe(false);
    if (res.valid) return;
    expect(res.errors.some((e) => /adjacent to itself/i.test(e))).toBe(true);
    expect(res.errors.some((e) => /above itself/i.test(e))).toBe(true);
    expect(res.errors.some((e) => /below itself/i.test(e))).toBe(true);
  });

  it('rejects vertical cycles (2-node and 3-node)', () => {
    const twoNode = validateFacilityConfig({
      name: 'Cycle 2',
      zones: [
        { id: 'Z_A', name: 'A', level: 'GROUND', zonesBelow: ['Z_B'] },
        { id: 'Z_B', name: 'B', level: 'ELEVATED', zonesBelow: ['Z_A'] },
      ],
    });
    expect(twoNode.valid).toBe(false);
    if (!twoNode.valid) {
      expect(twoNode.errors[0]).toMatch(/Vertical cycle detected/i);
    }

    const threeNode = validateFacilityConfig({
      name: 'Cycle 3',
      zones: [
        { id: 'Z_1', name: '1', level: 'ROOF', zonesBelow: ['Z_2'] },
        { id: 'Z_2', name: '2', level: 'ELEVATED', zonesBelow: ['Z_3'] },
        { id: 'Z_3', name: '3', level: 'GROUND', zonesBelow: ['Z_1'] },
      ],
    });
    expect(threeNode.valid).toBe(false);
    if (!threeNode.valid) {
      expect(threeNode.errors[0]).toMatch(/Vertical cycle detected/i);
    }
  });

  it('rejects references to non-existent zones', () => {
    const res = validateFacilityConfig({
      name: 'Missing Ref',
      zones: [
        {
          id: 'Z_A',
          name: 'Zone A',
          level: 'GROUND',
          adjacentZones: ['GHOST_ZONE'],
          zonesBelow: ['NO_SUCH_FLOOR'],
        },
      ],
    });
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.errors.some((e) => e.includes('GHOST_ZONE'))).toBe(true);
      expect(res.errors.some((e) => e.includes('NO_SUCH_FLOOR'))).toBe(true);
    }
  });

  it('rejects more than MAX_CUSTOM_ZONES zones, duplicate IDs, invalid IDs, and overlong names/reasons', () => {
    const tooManyZones = Array.from({ length: MAX_CUSTOM_ZONES + 1 }, (_, i) => ({
      id: `ZONE_${i + 1}`,
      name: `Zone ${i + 1}`,
      level: 'GROUND' as const,
    }));
    const resMany = validateFacilityConfig({ name: 'Big Site', zones: tooManyZones });
    expect(resMany.valid).toBe(false);
    if (!resMany.valid) {
      expect(resMany.errors.some((e) => e.includes(`at most ${MAX_CUSTOM_ZONES} zones`))).toBe(true);
    }

    const resDup = validateFacilityConfig({
      name: 'A'.repeat(85),
      zones: [
        { id: 'BAD-ID!', name: 'B'.repeat(65), level: 'GROUND' },
        { id: 'Z_DUP', name: 'One', level: 'GROUND' },
        {
          id: 'Z_DUP',
          name: 'Two',
          level: 'GROUND',
          intrinsicRestrictions: [
            { hazard: 'HOT_WORK', severity: 'PROHIBITED', reason: 'R'.repeat(305) },
          ],
        },
      ],
    });
    expect(resDup.valid).toBe(false);
    if (!resDup.valid) {
      expect(resDup.errors.some((e) => /Facility name must be at most 80/i.test(e))).toBe(true);
      expect(resDup.errors.some((e) => /is invalid/i.test(e))).toBe(true);
      expect(resDup.errors.some((e) => /Duplicate zone ID/i.test(e))).toBe(true);
      expect(resDup.errors.some((e) => /name must be at most 60/i.test(e))).toBe(true);
      expect(resDup.errors.some((e) => /reason.*at most 300/i.test(e))).toBe(true);
    }
  });

  it('blocks deleting zones with ISSUED or PENDING permits, but allows deleting zones with only CANCELLED/EXPIRED permits', () => {
    const existingPermits = [
      makePermit({ issueKey: 'HOSP-1', zoneId: 'WING_A', status: 'ISSUED' }),
      makePermit({ issueKey: 'HOSP-2', zoneId: 'WING_A', status: 'PENDING' }),
      makePermit({ issueKey: 'HOSP-3', zoneId: 'OLD_WING', status: 'CANCELLED' }),
      makePermit({ issueKey: 'HOSP-4', zoneId: 'OLD_WING', status: 'EXPIRED' }),
    ];

    const blocked = validateFacilityConfig(
      {
        name: 'Hospital',
        zones: [{ id: 'WING_B', name: 'Wing B', level: 'GROUND' }],
      },
      { existingPermits },
    );
    expect(blocked.valid).toBe(false);
    if (!blocked.valid) {
      expect(blocked.errors.some((e) => e.includes('WING_A') && e.includes('HOSP-1') && e.includes('HOSP-2'))).toBe(true);
      expect(blocked.errors.some((e) => e.includes('OLD_WING'))).toBe(false);
    }

    const allowed = validateFacilityConfig(
      {
        name: 'Hospital',
        zones: [{ id: 'WING_A', name: 'Wing A', level: 'GROUND' }],
      },
      { existingPermits },
    );
    expect(allowed.valid).toBe(true);
  });

  it('rejects vertical relations between incoherent elevation levels while exempting ISOLATED', () => {
    const sameLevel = validateFacilityConfig({
      name: 'Hospital Wing',
      zones: [
        { id: 'WING_A', name: 'Wing A', level: 'GROUND', zonesBelow: ['WING_B'] },
        { id: 'WING_B', name: 'Wing B', level: 'GROUND' },
      ],
    });
    expect(sameLevel.valid).toBe(false);
    if (!sameLevel.valid) {
      expect(sameLevel.errors.some((e) => /Vertical level mismatch/i.test(e))).toBe(true);
    }

    const inverted = validateFacilityConfig({
      name: 'Inverted Site',
      zones: [
        { id: 'FLOOR_1', name: 'Ground Floor', level: 'GROUND', zonesBelow: ['ROOF_DECK'] },
        { id: 'ROOF_DECK', name: 'Roof Deck', level: 'ROOF' },
      ],
    });
    expect(inverted.valid).toBe(false);
    if (!inverted.valid) {
      expect(inverted.errors.some((e) => /Vertical level mismatch/i.test(e))).toBe(true);
    }

    const withIsolated = validateFacilityConfig({
      name: 'Isolated Mezzanine',
      zones: [
        { id: 'BUNKER', name: 'Isolated Bunker', level: 'ISOLATED', zonesBelow: ['GROUND_PAD'] },
        { id: 'GROUND_PAD', name: 'Ground Pad', level: 'GROUND' },
      ],
    });
    // v3.9.0 (F-05): an ISOLATED zone cannot sit above (or next to) another zone.
    expect(withIsolated.valid).toBe(false);
  });

  it('rejects neighbor reference lists exceeding MAX_CUSTOM_ZONES entries', () => {
    const res = validateFacilityConfig({
      name: 'Overflow Neighbors',
      zones: [
        {
          id: 'Z_1',
          name: 'Zone 1',
          level: 'GROUND',
          adjacentZones: Array.from({ length: MAX_CUSTOM_ZONES + 2 }, (_, i) => `Z_${i + 2}`),
        },
        { id: 'Z_2', name: 'Zone 2', level: 'GROUND' },
      ],
    });
    expect(res.valid).toBe(false);
    if (!res.valid) {
      expect(res.errors.some((e) => e.includes(`adjacentZones list supports at most ${MAX_CUSTOM_ZONES} entries`))).toBe(
        true,
      );
    }
  });

  it('detects removed or weakened intrinsic restrictions and slugifies zone names', () => {
    expect(slugifyZoneId('Hospital Wing 2F (ICU)')).toBe('HOSPITAL_WING_2F_ICU');

    const edited = {
      ...DATA_CENTER_FACILITY,
      id: 'CUSTOM',
      zones: DATA_CENTER_FACILITY.zones.map((z) =>
        z.id === 'DC_UPS_ROOM' ? { ...z, intrinsicRestrictions: [] } : z,
      ),
    };
    const removed = diffRemovedIntrinsicRestrictions(DATA_CENTER_FACILITY, edited);
    expect(removed).toHaveLength(2);
    expect(removed.map((r) => `${r.zoneId}:${r.hazard}`)).toEqual([
      'DC_UPS_ROOM:FLAMMABLE_LINE',
      'DC_UPS_ROOM:HOT_WORK',
    ]);
  });
});
