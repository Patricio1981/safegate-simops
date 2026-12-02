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
    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_B', 'DC_ROOF_CHILLER')).toBe('VERTICAL_ABOVE');
    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_A', 'DC_HALL_B')).toBe('ADJACENT_ZONE');
    expect(getZoneRelation(DATA_CENTER_FACILITY, 'DC_HALL_A', 'DC_GEN_YARD')).toBe('NONE');
  });

  it('enforces Stage 1 industrial safety audit rules (0% LEL, LOTO order, NDT/Crane/HotWork matrix & rising vapor)', () => {
    // AUD-01: 0% LEL gas-free requirement on HOT_WORK and FLAMMABLE_LINE
    const hwChecklist = getRequiredChecklist(['HOT_WORK']);
    expect(hwChecklist.find((c) => c.id === 'hw_gas_test')?.label).toContain('0% LEL');
    const flChecklist = getRequiredChecklist(['FLAMMABLE_LINE']);
    expect(flChecklist.find((c) => c.id === 'fl_purge_inert')?.label).toContain('0% LEL');

    // AUD-10: Legal OSHA 1910.147 / NFPA 70E LOTO order (locks -> stored energy/PPE -> Live-Dead-Live)
    const lotoIds = getRequiredChecklist(['ELECTRICAL_LOTO']).map((c) => c.id);
    expect(lotoIds).toEqual(['el_loto_applied', 'el_stored_energy_ppe', 'el_zero_energy']);

    // AUD-02 & AUD-06: ELECTRICAL_LOTO x PRESSURE_NDT and x OVERHEAD_CRANE are PROHIBITED in SAME_ZONE
    expect(evaluateHazardPair('ELECTRICAL_LOTO', 'PRESSURE_NDT', 'SAME_ZONE').compatibility).toBe('PROHIBITED');
    expect(evaluateHazardPair('PRESSURE_NDT', 'ELECTRICAL_LOTO', 'SAME_ZONE').compatibility).toBe('PROHIBITED');
    expect(evaluateHazardPair('ELECTRICAL_LOTO', 'OVERHEAD_CRANE', 'SAME_ZONE').compatibility).toBe('PROHIBITED');
    expect(evaluateHazardPair('OVERHEAD_CRANE', 'ELECTRICAL_LOTO', 'ADJACENT_ZONE').compatibility).toBe('RESTRICTED');

    // AUD-07: HOT_WORK x CONFINED_SPACE in ADJACENT_ZONE is RESTRICTED
    expect(evaluateHazardPair('HOT_WORK', 'CONFINED_SPACE', 'ADJACENT_ZONE').compatibility).toBe('RESTRICTED');

    // AUD-04: Rising vapor from lower FLAMMABLE_LINE into upper CONFINED_SPACE / ELECTRICAL_LOTO
    expect(evaluateHazardPair('CONFINED_SPACE', 'FLAMMABLE_LINE', 'VERTICAL_BELOW').compatibility).toBe('PROHIBITED');
    expect(evaluateHazardPair('ELECTRICAL_LOTO', 'FLAMMABLE_LINE', 'VERTICAL_BELOW').compatibility).toBe('RESTRICTED');
  });

  it('blocks intra-permit mutually PROHIBITED hazards and multi-day (>24h) windows', () => {
    const intraConflict = evaluatePermit(
      {
        id: 'INTRA-1',
        issueKey: 'OPS-INTRA',
        title: 'Weld on Open Fuel Line',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK', 'FLAMMABLE_LINE'],
        startTime: '2026-12-10T10:00:00Z',
        endTime: '2026-12-10T12:00:00Z',
        status: 'PENDING',
        completedChecklistIds: getRequiredChecklist(['HOT_WORK', 'FLAMMABLE_LINE']).map((c) => c.id),
      },
      [],
      ENERGY_PLANT_FACILITY,
    );
    expect(intraConflict.decision).toBe('PROHIBITED');
    expect(intraConflict.canApprove).toBe(false);
    expect(intraConflict.conflicts).toHaveLength(1);

    const multiDay = evaluatePermit(
      {
        id: 'LONG-1',
        issueKey: 'OPS-LONG',
        title: '36h Unbroken Shift',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T08:00:00Z',
        endTime: '2026-12-11T20:00:00Z',
        status: 'PENDING',
        completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
      },
      [],
      ENERGY_PLANT_FACILITY,
    );
    expect(multiDay.decision).toBe('INCOMPLETE');
    expect(multiDay.validationErrors.some((e) => e.code === 'INVALID_TIME_WINDOW')).toBe(true);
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
        completedChecklistIds: ['oc_lift_plan', 'oc_crew_wind', 'oc_barricade_below'],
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
    expect(slots[0].simopsStatus).toBe('CLEAR');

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
        completedChecklistIds: ['el_loto_applied', 'el_stored_energy_ppe', 'el_zero_energy'],
      },
      existing,
      DATA_CENTER_FACILITY,
    );
    expect(check.decision).toBe('CLEAR');
    expect(check.canApprove).toBe(true);
  });

  it('emits every consecutive conflict-free slot before a blocked interval', () => {
    const existing: PermitRecord[] = [
      {
        id: 'P-BLOCK',
        issueKey: 'OPS-BLOCK',
        title: 'Afternoon Fuel Purge',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T16:00:00Z',
        endTime: '2026-12-10T18:00:00Z',
        status: 'ISSUED',
        completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
      },
    ];

    const slots = findNextSafeWindow(
      {
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        durationMinutes: 120,
        earliestStart: '2026-12-10T08:00:00Z',
        searchHorizonHours: 12,
        maxSuggestions: 3,
      },
      existing,
      ENERGY_PLANT_FACILITY,
    );

    expect(slots.map((slot) => slot.startTime)).toEqual([
      '2026-12-10T08:00:00.000Z',
      '2026-12-10T10:00:00.000Z',
      '2026-12-10T12:00:00.000Z',
    ]);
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

  it('v2.7.0: fails closed on unmapped active neighbor zones (preset mismatch) in both evaluatePermit and findNextSafeWindow', () => {
    const legacyPermit: PermitRecord = {
      id: 'OPS-LEGACY',
      issueKey: 'OPS-LEGACY',
      title: 'Legacy Energy-Plant Fuel Purge',
      zoneId: 'ZONE_B', // unmapped in DATA_CENTER_FACILITY
      hazards: ['FLAMMABLE_LINE'],
      startTime: '2026-12-10T10:00:00Z',
      endTime: '2026-12-10T12:00:00Z',
      status: 'ISSUED',
      completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
    };
    const candidate: PermitRecord = {
      id: 'OPS-DC',
      issueKey: 'OPS-DC',
      title: 'Hall B Welding',
      zoneId: 'DC_HALL_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-10T10:30:00Z',
      endTime: '2026-12-10T11:30:00Z',
      status: 'PENDING',
      completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
    };

    const result = evaluatePermit(candidate, [legacyPermit], DATA_CENTER_FACILITY);
    expect(result.decision).toBe('INCOMPLETE');
    expect(result.simopsStatus).toBe('INVALID');
    expect(result.canApprove).toBe(false);
    expect(result.validationErrors.some((e) => e.code === 'UNMAPPED_NEIGHBOR_ZONE')).toBe(true);

    const slots = findNextSafeWindow(
      {
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T10:00:00Z',
      },
      [legacyPermit],
      DATA_CENTER_FACILITY,
    );
    expect(slots).toEqual([]);
  });

  it('v2.7.0: enforces intra-permit RESTRICTED combinations and vertical CONFINED_SPACE above HOT_WORK', () => {
    const intraRestricted: PermitRecord = {
      id: 'OPS-INTRA',
      issueKey: 'OPS-INTRA',
      title: 'Switchgear Hot Work + LOTO',
      zoneId: 'ZONE_C',
      hazards: ['HOT_WORK', 'ELECTRICAL_LOTO'],
      startTime: '2026-12-10T10:00:00Z',
      endTime: '2026-12-10T11:00:00Z',
      status: 'PENDING',
      completedChecklistIds: [
        'hw_gas_test',
        'hw_fire_watch',
        'hw_combustibles_cleared',
        'el_loto_applied',
        'el_stored_energy_ppe',
        'el_zero_energy',
      ],
    };
    const res = evaluatePermit(intraRestricted, [], ENERGY_PLANT_FACILITY);
    expect(res.simopsStatus).toBe('RESTRICTED');
    expect(res.requiresSupervisorSignOff).toBe(true);
    expect(res.canApprove).toBe(false);

    const lowerHotWork: PermitRecord = {
      id: 'OPS-LOWER',
      issueKey: 'OPS-LOWER',
      title: 'Ground Welding',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-10T10:00:00Z',
      endTime: '2026-12-10T12:00:00Z',
      status: 'ISSUED',
      completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
    };
    const upperConfined: PermitRecord = {
      id: 'OPS-UPPER',
      issueKey: 'OPS-UPPER',
      title: 'Upper Pipe Gallery Confined Space',
      zoneId: 'ZONE_D',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T10:30:00Z',
      endTime: '2026-12-10T11:30:00Z',
      status: 'PENDING',
      completedChecklistIds: [
        'cs_isolation_ventilation',
        'cs_atmosphere_test',
        'cs_rescue_plan',
        'cs_entry_log',
      ],
    };
    const vertRes = evaluatePermit(upperConfined, [lowerHotWork], ENERGY_PLANT_FACILITY);
    expect(vertRes.simopsStatus).toBe('RESTRICTED');
    expect(vertRes.conflicts[0]?.relation).toBe('VERTICAL_BELOW');
  });

  it('v2.9.0: restricts adjacent OVERHEAD_CRANE pairs and lower-level OVERHEAD_CRANE beneath occupied upper decks', () => {
    expect(evaluateHazardPair('OVERHEAD_CRANE', 'OVERHEAD_CRANE', 'ADJACENT_ZONE').compatibility).toBe(
      'RESTRICTED',
    );
    expect(evaluateHazardPair('OVERHEAD_CRANE', 'HOT_WORK', 'ADJACENT_ZONE').compatibility).toBe(
      'RESTRICTED',
    );
    expect(
      evaluateHazardPair('OVERHEAD_CRANE', 'CONFINED_SPACE', 'ADJACENT_ZONE').compatibility,
    ).toBe('RESTRICTED');
    expect(
      evaluateHazardPair('CONFINED_SPACE', 'OVERHEAD_CRANE', 'VERTICAL_BELOW').compatibility,
    ).toBe('RESTRICTED');
    expect(
      evaluateHazardPair('ELECTRICAL_LOTO', 'OVERHEAD_CRANE', 'VERTICAL_BELOW').compatibility,
    ).toBe('RESTRICTED');
    expect(
      evaluateHazardPair('OVERHEAD_CRANE', 'ELECTRICAL_LOTO', 'VERTICAL_ABOVE').compatibility,
    ).toBe('RESTRICTED');
  });
});
