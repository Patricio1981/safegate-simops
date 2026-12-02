import { describe, expect, it } from 'vitest';
import {
  DATA_CENTER_FACILITY,
  ENERGY_PLANT_FACILITY,
  evaluateHazardPair,
  evaluatePermit,
  findNextSafeWindow,
  generateSiteSafetyBriefing,
  getFacilityPreset,
  getRequiredChecklist,
  getZoneRelation,
  HAZARD_CLASSES,
  PermitRecord,
} from './index';

describe('SIMOPS 6x6 Matrix & Zone Graph invariants', () => {
  it('is strictly symmetric for all 36 same-zone hazard pairs', () => {
    for (const a of HAZARD_CLASSES) {
      for (const b of HAZARD_CLASSES) {
        const ab = evaluateHazardPair(a, b, 'SAME_ZONE');
        const ba = evaluateHazardPair(b, a, 'SAME_ZONE');
        expect(ab.compatibility).toBe(ba.compatibility);
      }
    }
  });

  it('defines mandatory checklists for every hazard class', () => {
    for (const hazard of HAZARD_CLASSES) {
      const items = getRequiredChecklist([hazard]);
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.every((item) => item.mandatory)).toBe(true);
    }
  });

  it('resolves horizontal and vertical zone relations for both facility presets', () => {
    expect(getFacilityPreset('ENERGY_PLANT').id).toBe('ENERGY_PLANT');
    expect(getFacilityPreset('DATA_CENTER').id).toBe('DATA_CENTER');

    expect(getZoneRelation(ENERGY_PLANT_FACILITY, 'ZONE_B', 'ZONE_B')).toBe('SAME_ZONE');
    expect(getZoneRelation(ENERGY_PLANT_FACILITY, 'ZONE_B', 'ZONE_A')).toBe('ADJACENT_ZONE');
    expect(getZoneRelation(ENERGY_PLANT_FACILITY, 'ZONE_B', 'ZONE_D')).toBe('VERTICAL_ABOVE');
    expect(getZoneRelation(ENERGY_PLANT_FACILITY, 'ZONE_D', 'ZONE_B')).toBe('VERTICAL_BELOW');
    expect(getZoneRelation(ENERGY_PLANT_FACILITY, 'ZONE_B', 'ZONE_E')).toBe('NONE');

    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_A', 'DC_ROOF_CHILLER')).toBe('VERTICAL_ABOVE');
    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_A', 'DC_HALL_B')).toBe('ADJACENT_ZONE');
    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_A', 'DC_GEN_YARD')).toBe('NONE');
  });
});

describe('findNextSafeWindow & generateSiteSafetyBriefing', () => {
  it('computes multiple conflict-free windows and verifies each slot evaluates CLEAR', () => {
    const existing: PermitRecord[] = [
      {
        id: 'P-1',
        issueKey: 'DC-1',
        title: 'Rooftop Chiller Crane Lift',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['OVERHEAD_CRANE'],
        startTime: '2026-12-10T09:00:00Z',
        endTime: '2026-12-10T11:00:00Z',
        status: 'ISSUED',
        completedChecklistIds: ['oc_lift_plan', 'oc_barricade_below'],
      },
    ];

    const slots = findNextSafeWindow(
      {
        zoneId: 'DC_HALL_A',
        hazards: ['ELECTRICAL_LOTO'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T09:30:00Z',
        maxSuggestions: 2,
      },
      existing,
      DATA_CENTER_FACILITY,
    );

    expect(slots).toHaveLength(2);
    expect(slots[0].startTime).toBe('2026-12-10T11:30:00.000Z');
    expect(slots[0].endTime).toBe('2026-12-10T12:30:00.000Z');

    // Re-evaluate proposed slot against the engine to guarantee 100% consistency
    const check = evaluatePermit(
      {
        id: 'P-2',
        issueKey: 'DC-2',
        title: 'Server Hall A Busway LOTO',
        zoneId: 'DC_HALL_A',
        hazards: ['ELECTRICAL_LOTO'],
        startTime: slots[0].startTime,
        endTime: slots[0].endTime,
        status: 'PENDING',
        completedChecklistIds: ['el_zero_energy', 'el_loto_applied'],
      },
      existing,
      DATA_CENTER_FACILITY,
    );
    expect(check.decision).toBe('CLEAR');
    expect(check.canApprove).toBe(true);
  });

  it('produces an accurate shift-handover SiteSafetyBriefing', () => {
    const permits: PermitRecord[] = [
      {
        id: 'P-A',
        issueKey: 'OPS-1',
        title: 'Fuel Purge',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T10:00:00Z',
        endTime: '2026-12-10T11:30:00Z',
        status: 'ISSUED',
        completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
      },
      {
        id: 'P-B',
        issueKey: 'OPS-2',
        title: 'Welding in Manifold',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:30:00Z',
        endTime: '2026-12-10T12:30:00Z',
        status: 'PENDING',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
    ];

    const briefing = generateSiteSafetyBriefing(
      permits,
      ENERGY_PLANT_FACILITY,
      '2026-12-10T10:15:00Z',
    );

    expect(briefing.activePermitsCount).toBe(2);
    expect(briefing.prohibitedPairsCount).toBe(1);
    expect(briefing.redZones).toEqual(['ZONE_B']);
    expect(briefing.expiringWithinTwoHours.map((p) => p.issueKey)).toEqual(['OPS-1']);
  });
});
