import { ChecklistItem, HazardClass } from './types';

export const HAZARD_CHECKLISTS: Record<HazardClass, ChecklistItem[]> = {
  HOT_WORK: [
    {
      id: 'hw_gas_test',
      hazard: 'HOT_WORK',
      label: 'Continuous gas test verified (< 10% LEL)',
      mandatory: true,
    },
    {
      id: 'hw_fire_watch',
      hazard: 'HOT_WORK',
      label: 'Dedicated fire watch assigned for work + 60 min post-work',
      mandatory: true,
    },
    {
      id: 'hw_combustibles_cleared',
      hazard: 'HOT_WORK',
      label: 'Combustibles cleared or shielded within 11m radius',
      mandatory: true,
    },
  ],
  FLAMMABLE_LINE: [
    {
      id: 'fl_isolation_blind',
      hazard: 'FLAMMABLE_LINE',
      label: 'Positive isolation / spade blind verified',
      mandatory: true,
    },
    {
      id: 'fl_purge_inert',
      hazard: 'FLAMMABLE_LINE',
      label: 'Line depressurized, drained, and purged to < 10% LEL',
      mandatory: true,
    },
    {
      id: 'fl_vapor_barrier',
      hazard: 'FLAMMABLE_LINE',
      label: 'Ignition-free perimeter & continuous vapor monitoring active',
      mandatory: true,
    },
  ],
  CONFINED_SPACE: [
    {
      id: 'cs_atmosphere_test',
      hazard: 'CONFINED_SPACE',
      label: 'Atmosphere logged: O2 (19.5–23.5%), LEL (<10%), H2S/CO safe',
      mandatory: true,
    },
    {
      id: 'cs_rescue_plan',
      hazard: 'CONFINED_SPACE',
      label: 'Standby attendant & confined-space rescue plan ready',
      mandatory: true,
    },
    {
      id: 'cs_entry_log',
      hazard: 'CONFINED_SPACE',
      label: 'Entrant sign-in/out log initialized',
      mandatory: true,
    },
  ],
  ELECTRICAL_LOTO: [
    {
      id: 'el_zero_energy',
      hazard: 'ELECTRICAL_LOTO',
      label: 'Live-Dead-Live zero-energy verification completed',
      mandatory: true,
    },
    {
      id: 'el_loto_applied',
      hazard: 'ELECTRICAL_LOTO',
      label: 'Personal locks and LOTO tags applied at all isolation points',
      mandatory: true,
    },
  ],
  OVERHEAD_CRANE: [
    {
      id: 'oc_lift_plan',
      hazard: 'OVERHEAD_CRANE',
      label: 'Engineered lift plan & rigging load rating verified',
      mandatory: true,
    },
    {
      id: 'oc_barricade_below',
      hazard: 'OVERHEAD_CRANE',
      label: 'Drop zone and underneath areas barricaded and cleared',
      mandatory: true,
    },
  ],
  PRESSURE_NDT: [
    {
      id: 'pn_exclusion_zone',
      hazard: 'PRESSURE_NDT',
      label: 'Blast / radiation exclusion perimeter established',
      mandatory: true,
    },
    {
      id: 'pn_relief_verified',
      hazard: 'PRESSURE_NDT',
      label: 'Pressure relief valves & calibrated gauges verified',
      mandatory: true,
    },
  ],
};

export function getRequiredChecklist(hazards: HazardClass[]): ChecklistItem[] {
  const seen = new Set<string>();
  const items: ChecklistItem[] = [];

  for (const hazard of hazards) {
    const hazardItems = HAZARD_CHECKLISTS[hazard];
    if (!hazardItems) continue;
    for (const item of hazardItems) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }

  return items;
}

export function getMissingChecklistIds(
  hazards: HazardClass[],
  completedChecklistIds: string[],
): string[] {
  const completedSet = new Set(completedChecklistIds);
  return getRequiredChecklist(hazards)
    .filter((item) => !completedSet.has(item.id))
    .map((item) => item.id);
}
