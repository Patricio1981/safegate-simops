import {
  BuiltInFacilityPresetId,
  FacilityConfig,
  ZoneNode,
  ZoneRelation,
} from './types';

export const DEFAULT_BUFFER_MINUTES = 30;

export const ENERGY_PLANT_FACILITY: FacilityConfig = {
  id: 'ENERGY_PLANT',
  name: 'Industrial Energy & Process Plant',
  defaultBufferMinutes: DEFAULT_BUFFER_MINUTES,
  zones: [
    {
      id: 'ZONE_A',
      name: 'Zone A — Compressor Bay',
      level: 'GROUND',
      adjacentZones: ['ZONE_B'],
      zonesBelow: [],
      zonesAbove: ['ZONE_D'],
    },
    {
      id: 'ZONE_B',
      name: 'Zone B — Fuel Manifold & Pipe Rack',
      level: 'GROUND',
      adjacentZones: ['ZONE_A', 'ZONE_C'],
      zonesBelow: [],
      zonesAbove: ['ZONE_D'],
    },
    {
      id: 'ZONE_C',
      name: 'Zone C — Main Substation & Switchgear',
      level: 'GROUND',
      adjacentZones: ['ZONE_B'],
      zonesBelow: [],
      zonesAbove: [],
      intrinsicRestrictions: [
        {
          hazard: 'FLAMMABLE_LINE',
          severity: 'PROHIBITED',
          reason:
            'Intrinsic zone hazard: flammable/hydrocarbon line opening is prohibited inside an energized Main Substation & Switchgear room (SafeGate rule).',
        },
      ],
    },
    {
      id: 'ZONE_D',
      name: 'Zone D — Upper Pipe Gallery & Crane Deck',
      level: 'ELEVATED',
      adjacentZones: [],
      zonesBelow: ['ZONE_A', 'ZONE_B'],
      zonesAbove: [],
    },
    {
      id: 'ZONE_E',
      name: 'Zone E — Isolated Storage Tank Farm',
      level: 'ISOLATED',
      adjacentZones: [],
      zonesBelow: [],
      zonesAbove: [],
      intrinsicRestrictions: [
        {
          hazard: 'HOT_WORK',
          severity: 'RESTRICTED',
          reason:
            'Intrinsic zone hazard: hot work in or around storage tanks requires gas monitoring before and during the work, documented mitigation, and Shift Supervisor sign-off (SafeGate rule, informed by US CSB Safety Bulletin 2009-01 on hot work around tanks).',
        },
      ],
    },
  ],
};

export const DATA_CENTER_FACILITY: FacilityConfig = {
  id: 'DATA_CENTER',
  name: 'Hyperscale Critical Data Center',
  defaultBufferMinutes: DEFAULT_BUFFER_MINUTES,
  zones: [
    {
      id: 'DC_HALL_A',
      name: 'Server Hall A (Core Compute)',
      level: 'GROUND',
      adjacentZones: ['DC_HALL_B'],
      zonesBelow: [],
      zonesAbove: ['DC_ROOF_CHILLER'],
      intrinsicRestrictions: [
        {
          hazard: 'FLAMMABLE_LINE',
          severity: 'PROHIBITED',
          reason:
            'Intrinsic zone hazard: flammable/hydrocarbon line opening is prohibited inside a live critical Server Hall (SafeGate data center rule).',
        },
      ],
    },
    {
      id: 'DC_HALL_B',
      name: 'Server Hall B (AI Cluster)',
      level: 'GROUND',
      adjacentZones: ['DC_HALL_A', 'DC_UPS_ROOM'],
      zonesBelow: [],
      zonesAbove: ['DC_ROOF_CHILLER'],
      intrinsicRestrictions: [
        {
          hazard: 'FLAMMABLE_LINE',
          severity: 'PROHIBITED',
          reason:
            'Intrinsic zone hazard: flammable/hydrocarbon line opening is prohibited inside a live critical Server Hall (SafeGate data center rule).',
        },
      ],
    },
    {
      id: 'DC_UPS_ROOM',
      name: 'UPS, Battery & Medium-Voltage Switchgear Room',
      level: 'GROUND',
      adjacentZones: ['DC_HALL_B'],
      zonesBelow: [],
      zonesAbove: [],
      intrinsicRestrictions: [
        {
          hazard: 'FLAMMABLE_LINE',
          severity: 'PROHIBITED',
          reason:
            'Intrinsic zone hazard: flammable/hydrocarbon line opening is prohibited inside the UPS, Battery & Medium-Voltage Switchgear Room (SafeGate data center rule).',
        },
        {
          hazard: 'HOT_WORK',
          severity: 'RESTRICTED',
          reason:
            'Intrinsic zone hazard: hot work inside the UPS & Battery Room requires battery off-gas/hydrogen monitoring, fire barriers, and Shift Supervisor sign-off (SafeGate data center rule; battery-room ventilation: OSHA 29 CFR 1926.441(a)(2)).',
        },
      ],
    },
    {
      id: 'DC_ROOF_CHILLER',
      name: 'Rooftop Chiller & Crane Deck',
      level: 'ROOF',
      adjacentZones: [],
      zonesBelow: ['DC_HALL_A', 'DC_HALL_B'],
      zonesAbove: [],
    },
    {
      id: 'DC_GEN_YARD',
      name: 'Standby Diesel Generator & Fuel Yard',
      level: 'ISOLATED',
      adjacentZones: [],
      zonesBelow: [],
      zonesAbove: [],
      intrinsicRestrictions: [
        {
          hazard: 'HOT_WORK',
          severity: 'RESTRICTED',
          reason:
            'Intrinsic zone hazard: hot work in the Standby Diesel Generator & Fuel Yard requires continuous LEL gas testing, fuel isolation verification, and Shift Supervisor sign-off (SafeGate data center rule).',
        },
      ],
    },
  ],
};

export const FACILITY_PRESETS: Record<BuiltInFacilityPresetId, FacilityConfig> = {
  ENERGY_PLANT: ENERGY_PLANT_FACILITY,
  DATA_CENTER: DATA_CENTER_FACILITY,
};

export function isBuiltInPresetId(id: string): id is BuiltInFacilityPresetId {
  return id === 'ENERGY_PLANT' || id === 'DATA_CENTER';
}

export function getFacilityPreset(
  presetId: BuiltInFacilityPresetId = 'ENERGY_PLANT',
): FacilityConfig {
  return FACILITY_PRESETS[presetId];
}

export function findZone(facility: FacilityConfig, zoneId: string): ZoneNode | undefined {
  return facility.zones.find((z) => z.id === zoneId);
}

/**
 * Returns the spatial relationship of `existingZoneId` relative to `candidateZoneId`.
 * - `SAME_ZONE`: identical zone IDs.
 * - `VERTICAL_ABOVE`: the existing permit is directly ABOVE the candidate zone.
 * - `VERTICAL_BELOW`: the existing permit is directly BELOW the candidate zone.
 * - `ADJACENT_ZONE`: horizontally adjacent zone.
 * - `NONE`: spatially independent zones.
 */
export function getZoneRelation(
  facility: FacilityConfig,
  candidateZoneId: string,
  existingZoneId: string,
): ZoneRelation {
  if (candidateZoneId === existingZoneId) {
    return 'SAME_ZONE';
  }

  const candidateZone = findZone(facility, candidateZoneId);
  const existingZone = findZone(facility, existingZoneId);
  if (!candidateZone || !existingZone) {
    return 'NONE';
  }

  if (
    candidateZone.zonesAbove.includes(existingZoneId) ||
    existingZone.zonesBelow.includes(candidateZoneId)
  ) {
    return 'VERTICAL_ABOVE';
  }

  if (
    candidateZone.zonesBelow.includes(existingZoneId) ||
    existingZone.zonesAbove.includes(candidateZoneId)
  ) {
    return 'VERTICAL_BELOW';
  }

  if (
    candidateZone.adjacentZones.includes(existingZoneId) ||
    existingZone.adjacentZones.includes(candidateZoneId)
  ) {
    return 'ADJACENT_ZONE';
  }

  return 'NONE';
}

/** Zones directly below `zoneId`, from either side of the relation (zonesBelow / zonesAbove). */
function zonesDirectlyBelow(facility: FacilityConfig, zoneId: string): string[] {
  const zone = findZone(facility, zoneId);
  const out = new Set<string>(zone?.zonesBelow ?? []);
  for (const z of facility.zones) {
    if (z.zonesAbove.includes(zoneId)) out.add(z.id);
  }
  out.delete(zoneId);
  return Array.from(out);
}

/** Number of vertical levels from `upperId` down to `lowerId`, or null when not below it. */
function levelsDown(facility: FacilityConfig, upperId: string, lowerId: string): number | null {
  const seen = new Set<string>([upperId]);
  let frontier = [upperId];
  for (let depth = 1; frontier.length > 0 && depth <= facility.zones.length; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const below of zonesDirectlyBelow(facility, id)) {
        if (below === lowerId) return depth;
        if (!seen.has(below)) {
          seen.add(below);
          next.push(below);
        }
      }
    }
    frontier = next;
  }
  return null;
}

/**
 * Vertical relation across more than one level (v3.9.0, F-05). `getZoneRelation` only sees the
 * level directly above or below; a dropped load falls through every level below a crane, so the
 * engine uses this to extend the crane drop zone (SafeGate rule). Returns null for zones that
 * are not stacked, or that are stacked only one level apart (already covered).
 */
export function getMultiLevelVerticalRelation(
  facility: FacilityConfig,
  candidateZoneId: string,
  existingZoneId: string,
): { relation: 'VERTICAL_ABOVE' | 'VERTICAL_BELOW'; levels: number } | null {
  if (candidateZoneId === existingZoneId) return null;
  const existingAbove = levelsDown(facility, existingZoneId, candidateZoneId);
  if (existingAbove !== null && existingAbove >= 2) {
    return { relation: 'VERTICAL_ABOVE', levels: existingAbove };
  }
  const existingBelow = levelsDown(facility, candidateZoneId, existingZoneId);
  if (existingBelow !== null && existingBelow >= 2) {
    return { relation: 'VERTICAL_BELOW', levels: existingBelow };
  }
  return null;
}
