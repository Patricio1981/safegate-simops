import { DEFAULT_BUFFER_MINUTES } from './facilities';
import {
  FacilityConfig,
  HAZARD_CLASSES,
  HazardClass,
  PermitRecord,
  ZoneHazardRestriction,
  ZoneNode,
} from './types';

export const MAX_CUSTOM_ZONES = 16;
export const MAX_FACILITY_NAME_LENGTH = 80;
export const MAX_ZONE_NAME_LENGTH = 60;
export const MAX_RESTRICTION_REASON_LENGTH = 300;
export const ZONE_ID_REGEX = /^[A-Z][A-Z0-9_]{1,31}$/;

const VALID_LEVELS = new Set<ZoneNode['level']>(['GROUND', 'ELEVATED', 'ROOF', 'ISOLATED']);
const LEVEL_RANK: Partial<Record<ZoneNode['level'], number>> = {
  GROUND: 0,
  ELEVATED: 1,
  ROOF: 2,
};
const VALID_HAZARDS = new Set<string>(HAZARD_CLASSES);

export interface FacilityValidationOptions {
  existingPermits?: PermitRecord[];
  defaultBufferMinutes?: number;
}

export type FacilityValidationResult =
  | { valid: true; facility: FacilityConfig }
  | { valid: false; errors: string[] };

export interface RemovedIntrinsicRestriction {
  zoneId: string;
  hazard: HazardClass;
  severity: 'RESTRICTED' | 'PROHIBITED';
  reason: string;
  /** True when the whole zone was deleted (or its id changed), taking the restriction with it. */
  zoneDeleted?: boolean;
}

/**
 * Generates a normalized zone ID from a human-readable zone name.
 */
export function slugifyZoneId(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (!cleaned) return '';
  return /^[A-Z]/.test(cleaned) ? cleaned : `Z_${cleaned}`.slice(0, 32);
}

/**
 * Pure deterministic validator and normalizer for CUSTOM facility topologies.
 * - Enforces max 16 zones, strict ID format, unique IDs, and field length bounds.
 * - Rejects self-references, unknown zone references, and vertical cycles.
 * - Auto-symmetrizes adjacentZones and zonesBelow/zonesAbove pairs.
 * - Blocks deleting any zone referenced by active (ISSUED or PENDING) permits.
 */
export function validateFacilityConfig(
  input: {
    name?: string;
    zones?: Array<{
      id?: string;
      name?: string;
      level?: string;
      adjacentZones?: string[];
      zonesBelow?: string[];
      zonesAbove?: string[];
      intrinsicRestrictions?: Array<{
        hazard?: string;
        severity?: string;
        reason?: string;
      }>;
    }>;
  },
  options: FacilityValidationOptions = {},
): FacilityValidationResult {
  const errors: string[] = [];

  const siteName = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!siteName) {
    errors.push('Facility name is required.');
  } else if (siteName.length > MAX_FACILITY_NAME_LENGTH) {
    errors.push(
      `Facility name must be at most ${MAX_FACILITY_NAME_LENGTH} characters (got ${siteName.length}).`,
    );
  }

  if (!Array.isArray(input?.zones) || input.zones.length === 0) {
    errors.push('At least 1 zone is required.');
    return { valid: false, errors };
  }

  if (input.zones.length > MAX_CUSTOM_ZONES) {
    errors.push(
      `Custom facilities support at most ${MAX_CUSTOM_ZONES} zones (got ${input.zones.length}).`,
    );
    return { valid: false, errors };
  }

  const seenIds = new Set<string>();
  const normalizedZones: ZoneNode[] = [];

  for (let i = 0; i < input.zones.length; i += 1) {
    const raw = input.zones[i];
    const id = typeof raw?.id === 'string' ? raw.id.trim().toUpperCase() : '';
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const level = raw?.level as ZoneNode['level'];

    if (!id || !ZONE_ID_REGEX.test(id)) {
      errors.push(
        `Zone #${i + 1} ID "${raw?.id ?? ''}" is invalid. Use 2-32 uppercase letters, digits, or underscores starting with a letter (e.g., WING_2F).`,
      );
    } else if (seenIds.has(id)) {
      errors.push(`Duplicate zone ID "${id}". Each zone must have a unique ID.`);
    } else {
      seenIds.add(id);
    }

    if (!name) {
      errors.push(`Zone "${id || `#${i + 1}`}" name is required.`);
    } else if (name.length > MAX_ZONE_NAME_LENGTH) {
      errors.push(
        `Zone "${id || `#${i + 1}`}" name must be at most ${MAX_ZONE_NAME_LENGTH} characters (got ${name.length}).`,
      );
    }

    if (!VALID_LEVELS.has(level)) {
      errors.push(
        `Zone "${id || `#${i + 1}`}" has invalid level "${String(raw?.level ?? '')}". Allowed: GROUND, ELEVATED, ROOF, ISOLATED.`,
      );
    }

    const restrictions: ZoneHazardRestriction[] = [];
    const seenRestrictionHazards = new Set<string>();
    for (const r of raw?.intrinsicRestrictions ?? []) {
      const hazard = typeof r?.hazard === 'string' ? r.hazard.trim().toUpperCase() : '';
      const severity = typeof r?.severity === 'string' ? r.severity.trim().toUpperCase() : '';
      const reason = typeof r?.reason === 'string' ? r.reason.trim() : '';

      if (!VALID_HAZARDS.has(hazard)) {
        errors.push(`Zone "${id || `#${i + 1}`}" has unknown restriction hazard "${hazard}".`);
        continue;
      }
      if (seenRestrictionHazards.has(hazard)) {
        errors.push(
          `Zone "${id || `#${i + 1}`}" declares duplicate intrinsic restriction for hazard "${hazard}".`,
        );
        continue;
      }
      seenRestrictionHazards.add(hazard);

      if (severity !== 'RESTRICTED' && severity !== 'PROHIBITED') {
        errors.push(
          `Zone "${id || `#${i + 1}`}" restriction for "${hazard}" has invalid severity "${severity}".`,
        );
        continue;
      }
      if (!reason) {
        errors.push(
          `Zone "${id || `#${i + 1}`}" restriction for "${hazard}" requires a safety reason.`,
        );
        continue;
      }
      if (reason.length > MAX_RESTRICTION_REASON_LENGTH) {
        errors.push(
          `Zone "${id || `#${i + 1}`}" restriction reason for "${hazard}" must be at most ${MAX_RESTRICTION_REASON_LENGTH} characters.`,
        );
        continue;
      }
      restrictions.push({
        hazard: hazard as HazardClass,
        severity,
        reason,
      });
    }

    const cleanRefs = (refs: string[] | undefined, relationLabel: string): string[] => {
      if (!Array.isArray(refs)) return [];
      if (refs.length > MAX_CUSTOM_ZONES) {
        errors.push(
          `Zone "${id || `#${i + 1}`}" ${relationLabel} list supports at most ${MAX_CUSTOM_ZONES} entries (got ${refs.length}).`,
        );
      }
      return Array.from(
        new Set(
          refs
            .slice(0, MAX_CUSTOM_ZONES)
            .map((r) => String(r ?? '').trim().toUpperCase())
            .filter(Boolean),
        ),
      );
    };

    normalizedZones.push({
      id,
      name,
      level: VALID_LEVELS.has(level) ? level : 'GROUND',
      adjacentZones: cleanRefs(raw?.adjacentZones, 'adjacentZones'),
      zonesBelow: cleanRefs(raw?.zonesBelow, 'zonesBelow'),
      zonesAbove: cleanRefs(raw?.zonesAbove, 'zonesAbove'),
      ...(restrictions.length > 0 ? { intrinsicRestrictions: restrictions } : {}),
    });
  }

  // Validate all spatial references against known zone IDs and reject self-references
  for (const zone of normalizedZones) {
    if (!zone.id) continue;
    for (const adj of zone.adjacentZones) {
      if (adj === zone.id) {
        errors.push(`Zone "${zone.id}" cannot be adjacent to itself.`);
      } else if (!seenIds.has(adj)) {
        errors.push(`Zone "${zone.id}" references unknown adjacent zone "${adj}".`);
      }
    }
    for (const below of zone.zonesBelow) {
      if (below === zone.id) {
        errors.push(`Zone "${zone.id}" cannot be above itself.`);
      } else if (!seenIds.has(below)) {
        errors.push(`Zone "${zone.id}" references unknown lower zone "${below}".`);
      }
    }
    for (const above of zone.zonesAbove) {
      if (above === zone.id) {
        errors.push(`Zone "${zone.id}" cannot be below itself.`);
      } else if (!seenIds.has(above)) {
        errors.push(`Zone "${zone.id}" references unknown upper zone "${above}".`);
      }
    }
  }

  // Block deleting zones referenced by active (ISSUED or PENDING) permits
  if (options.existingPermits && options.existingPermits.length > 0) {
    const activeByMissingZone = new Map<string, string[]>();
    for (const permit of options.existingPermits) {
      if (permit.status !== 'ISSUED' && permit.status !== 'PENDING') continue;
      const zId = permit.zoneId.trim().toUpperCase();
      if (!seenIds.has(zId)) {
        const list = activeByMissingZone.get(zId) ?? [];
        list.push(permit.issueKey);
        activeByMissingZone.set(zId, list);
      }
    }
    for (const [missingZoneId, issueKeys] of activeByMissingZone.entries()) {
      errors.push(
        `Zone "${missingZoneId}" cannot be deleted because it has ${issueKeys.length} active permit(s): ${issueKeys.join(', ')}. Cancel or reassign them first.`,
      );
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // Auto-symmetrize adjacentZones and vertical relations
  const byId = new Map(normalizedZones.map((z) => [z.id, z]));
  const adjSets = new Map<string, Set<string>>();
  const belowSets = new Map<string, Set<string>>();
  const aboveSets = new Map<string, Set<string>>();

  for (const z of normalizedZones) {
    adjSets.set(z.id, new Set(z.adjacentZones));
    belowSets.set(z.id, new Set(z.zonesBelow));
    aboveSets.set(z.id, new Set(z.zonesAbove));
  }

  for (const z of normalizedZones) {
    for (const adj of z.adjacentZones) {
      adjSets.get(adj)?.add(z.id);
    }
    for (const below of z.zonesBelow) {
      aboveSets.get(below)?.add(z.id);
    }
    for (const above of z.zonesAbove) {
      belowSets.get(above)?.add(z.id);
    }
  }

  // Detect vertical cycles on the symmetrized directed graph (upper -> lower via belowSets)
  const visitState = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const detectCycle = (nodeId: string, path: string[]): string[] | null => {
    visitState.set(nodeId, 1);
    const children = Array.from(belowSets.get(nodeId) ?? []).sort();
    for (const child of children) {
      const state = visitState.get(child) ?? 0;
      if (state === 1) {
        const idx = path.indexOf(child);
        return [...path.slice(idx >= 0 ? idx : 0), child];
      }
      if (state === 0) {
        const found = detectCycle(child, [...path, child]);
        if (found) return found;
      }
    }
    visitState.set(nodeId, 2);
    return null;
  };

  for (const z of normalizedZones) {
    if ((visitState.get(z.id) ?? 0) === 0) {
      const cycle = detectCycle(z.id, [z.id]);
      if (cycle) {
        errors.push(`Vertical cycle detected in zone hierarchy: ${cycle.join(' -> ')}.`);
        break;
      }
    }
  }

  // F-05 (v3.9.0): an ISOLATED zone is, by definition, not next to, above or below any other
  // zone. A relation on it is a modeling error that would hide or invent conflicts.
  for (const z of normalizedZones) {
    if (z.level !== 'ISOLATED') continue;
    const related = new Set<string>([
      ...(adjSets.get(z.id) ?? []),
      ...(belowSets.get(z.id) ?? []),
      ...(aboveSets.get(z.id) ?? []),
    ]);
    if (related.size > 0) {
      errors.push(
        `Zone "${z.id}" is ISOLATED, so it cannot be adjacent to, above or below other zones (linked to: ${Array.from(related).sort().join(', ')}). Pick GROUND, ELEVATED or ROOF, or remove the links.`,
      );
    }
  }

  // Enforce elevation level coherence for vertical relations (ROOF > ELEVATED > GROUND; ISOLATED exempt)
  for (const upperZone of normalizedZones) {
    const upperRank = LEVEL_RANK[upperZone.level];
    if (upperRank === undefined) continue;
    const lowerIds = Array.from(belowSets.get(upperZone.id) ?? []).sort();
    for (const lowerId of lowerIds) {
      const lowerZone = byId.get(lowerId);
      if (!lowerZone) continue;
      const lowerRank = LEVEL_RANK[lowerZone.level];
      if (lowerRank === undefined) continue;
      if (upperRank <= lowerRank) {
        errors.push(
          `Vertical level mismatch: "${upperZone.id}" (${upperZone.level}) cannot be above "${lowerZone.id}" (${lowerZone.level}). Upper zones must have a higher elevation level (ROOF > ELEVATED > GROUND).`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const finalZones: ZoneNode[] = normalizedZones.map((z) => {
    const base = byId.get(z.id)!;
    return {
      ...base,
      adjacentZones: Array.from(adjSets.get(z.id) ?? []).sort(),
      zonesBelow: Array.from(belowSets.get(z.id) ?? []).sort(),
      zonesAbove: Array.from(aboveSets.get(z.id) ?? []).sort(),
    };
  });

  return {
    valid: true,
    facility: {
      id: 'CUSTOM',
      name: siteName,
      defaultBufferMinutes: options.defaultBufferMinutes ?? DEFAULT_BUFFER_MINUTES,
      zones: finalZones,
    },
  };
}

/**
 * Detects intrinsic safety restrictions that were present in `previousFacility` and are
 * removed or weakened in `nextFacility`. Deleting a zone (or changing its id) removes all
 * its restrictions too, so it needs the same explicit confirmation (E2E 7 Dec, E5).
 *
 * Deleted zones count when the edit keeps at least one zone of the previous topology, or when
 * the previous topology is the project's own CUSTOM one (`previousIsCustom`). A first custom
 * layout that shares no zone with the built-in preset it replaces is a new site, not a deletion.
 */
export function diffRemovedIntrinsicRestrictions(
  previousFacility: Pick<FacilityConfig, 'zones'>,
  nextFacility: { zones: ReadonlyArray<Pick<FacilityConfig['zones'][number], 'id' | 'intrinsicRestrictions'>> },
  options: { previousIsCustom?: boolean } = {},
): RemovedIntrinsicRestriction[] {
  const nextById = new Map(nextFacility.zones.map((z) => [z.id, z]));
  const removed: RemovedIntrinsicRestriction[] = [];
  const keepsAnyZone = previousFacility.zones.some((z) => nextById.has(z.id));
  const countDeletedZones = Boolean(options.previousIsCustom) || keepsAnyZone;

  for (const prevZone of previousFacility.zones) {
    const nextZone = nextById.get(prevZone.id);
    const zoneDeleted = !nextZone;
    if (zoneDeleted && !countDeletedZones) continue;
    const nextRestrictions = nextZone?.intrinsicRestrictions ?? [];
    for (const prevRule of prevZone.intrinsicRestrictions ?? []) {
      const matching = nextRestrictions.find((r) => r.hazard === prevRule.hazard);
      const weakened =
        !matching ||
        (prevRule.severity === 'PROHIBITED' && matching.severity === 'RESTRICTED');
      if (weakened) {
        removed.push({
          zoneId: prevZone.id,
          hazard: prevRule.hazard,
          severity: prevRule.severity,
          reason: prevRule.reason,
          ...(zoneDeleted ? { zoneDeleted: true } : {}),
        });
      }
    }
  }

  return removed;
}
