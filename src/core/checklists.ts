import { ChecklistItem, HazardClass } from './types';

export const HAZARD_CHECKLISTS: Record<HazardClass, ChecklistItem[]> = {
  HOT_WORK: [
    {
      id: 'hw_gas_test',
      hazard: 'HOT_WORK',
      label: 'Continuous gas test verified gas-free (0% LEL) with calibrated detector',
      mandatory: true,
    },
    {
      id: 'hw_fire_watch',
      hazard: 'HOT_WORK',
      label:
        'Dedicated fire watch assigned for work + post-work watch (min 30 min OSHA 1910.252(a)(2)(iii) / 60 min NFPA 51B, 2019 edition and later)',
      mandatory: true,
    },
    {
      id: 'hw_combustibles_cleared',
      hazard: 'HOT_WORK',
      label:
        'Combustibles cleared/shielded within 11m (35ft), floor/wall openings & drains sealed, and fire extinguisher staged',
      mandatory: true,
    },
  ],
  FLAMMABLE_LINE: [
    {
      id: 'fl_isolation_blind',
      hazard: 'FLAMMABLE_LINE',
      label: 'Positive isolation / double block & bleed or spade blind verified',
      mandatory: true,
    },
    {
      id: 'fl_purge_inert',
      hazard: 'FLAMMABLE_LINE',
      label:
        'Line depressurized (zero energy at bleed), drained, and purged gas-free (0% LEL; IR/O2 verified if N2-inerted)',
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
      id: 'cs_isolation_ventilation',
      hazard: 'CONFINED_SPACE',
      label:
        'All process/energy lines entering space isolated (LOTO/blinded) & continuous mechanical ventilation verified',
      mandatory: true,
    },
    {
      id: 'cs_atmosphere_test',
      hazard: 'CONFINED_SPACE',
      label: 'Atmosphere logged: O2 (19.5–23.5%), LEL (<10% cold entry), H2S/CO safe',
      mandatory: true,
    },
    {
      id: 'cs_rescue_plan',
      hazard: 'CONFINED_SPACE',
      label: 'Dedicated standby attendant & non-entry/emergency confined-space rescue plan ready',
      mandatory: true,
    },
    {
      id: 'cs_entry_log',
      hazard: 'CONFINED_SPACE',
      label: 'Entrant sign-in/out log & attendant comms initialized',
      mandatory: true,
    },
  ],
  ELECTRICAL_LOTO: [
    {
      id: 'el_loto_applied',
      hazard: 'ELECTRICAL_LOTO',
      label: 'Personal locks and LOTO tags applied at all energy isolation points',
      mandatory: true,
    },
    {
      id: 'el_stored_energy_ppe',
      hazard: 'ELECTRICAL_LOTO',
      label:
        'Stored energy discharged/grounded (capacitors, springs, DC bus) & arc-flash/shock PPE worn for verification',
      mandatory: true,
    },
    {
      id: 'el_zero_energy',
      hazard: 'ELECTRICAL_LOTO',
      label: 'Live-Dead-Live zero-energy verification completed at point of work',
      mandatory: true,
    },
  ],
  OVERHEAD_CRANE: [
    {
      id: 'oc_lift_plan',
      hazard: 'OVERHEAD_CRANE',
      label: 'Engineered lift plan, rigging inspection & rated load capacity verified',
      mandatory: true,
    },
    {
      id: 'oc_crew_wind',
      hazard: 'OVERHEAD_CRANE',
      label:
        'Certified crane operator, dedicated signalperson comms & wind/weather limits verified',
      mandatory: true,
    },
    {
      id: 'oc_barricade_below',
      hazard: 'OVERHEAD_CRANE',
      label: 'Drop zone and underneath areas barricaded and cleared of all personnel',
      mandatory: true,
    },
  ],
  PRESSURE_NDT: [
    {
      id: 'pn_exclusion_zone',
      hazard: 'PRESSURE_NDT',
      label: 'Controlled blast / ionizing radiation exclusion perimeter (<2 mrem/hr) barricaded',
      mandatory: true,
    },
    {
      id: 'pn_relief_verified',
      hazard: 'PRESSURE_NDT',
      label:
        'Pressure test: relief valves, calibrated gauges & stored-energy limits verified (confirm N/A if radiography-only)',
      mandatory: true,
    },
    {
      id: 'pn_radiation_controls',
      hazard: 'PRESSURE_NDT',
      label:
        'Radiography NDT: calibrated survey meter, personal dosimetry & 2-person boundary surveillance active (10 CFR 34.41 / 34.47 / 34.49; confirm N/A if pressure-test-only)',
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
