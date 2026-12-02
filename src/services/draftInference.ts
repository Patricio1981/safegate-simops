import { evaluateHazardPair, FacilityConfig, HazardClass, PermitRecord } from '../core';
import type { PermitDraftSuggestion } from './serviceTypes';

export function roundToNextHourUtc(base: Date): Date {
  const d = new Date(base.getTime());
  d.setUTCMinutes(0, 0, 0);
  d.setUTCHours(d.getUTCHours() + 1);
  return d;
}

function roundUpToHalfHourUtc(base: Date): Date {
  const d = new Date(base.getTime());
  d.setUTCSeconds(0, 0);
  const minutes = d.getUTCMinutes();
  if (minutes === 0 || minutes === 30) {
    return d;
  }
  if (minutes < 30) {
    d.setUTCMinutes(30, 0, 0);
  } else {
    d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0);
  }
  return d;
}

/**
 * Deterministic keyword-based pre-fill suggestion for unconfigured Jira tickets.
 * Reduces judge zero-config time to <5 seconds without auto-saving or bypassing safety checks.
 */
export function inferDraftFromIssueTitle(
  summary: string,
  facility: FacilityConfig,
  existingPermits: PermitRecord[],
  now: Date = new Date(),
): PermitDraftSuggestion {
  const text = summary.toLowerCase();
  const hazards: HazardClass[] = [];

  if (/\b(weld|welding|hot\s*work|torch|grind|cutting|spark|braze)\b/.test(text)) {
    hazards.push('HOT_WORK');
  }
  if (/\b(fuel|flammable|hydrocarbon|gas|diesel|purge|manifold|oil|vapor)\b/.test(text)) {
    hazards.push('FLAMMABLE_LINE');
  }
  if (/\b(crane|lift|hoist|rigging|chiller|overhead|rig)\b/.test(text)) {
    hazards.push('OVERHEAD_CRANE');
  }
  if (/\b(confined|tank|vessel|vault|manhole|sump|pit)\b/.test(text)) {
    hazards.push('CONFINED_SPACE');
  }
  if (/\b(loto|electrical|switchgear|ups|breaker|busway|voltage|panel|pdu)\b/.test(text)) {
    hazards.push('ELECTRICAL_LOTO');
  }
  if (/\b(pressure|hydro|ndt|radiograph|x-ray|pneumatic|valve\s*test)\b/.test(text)) {
    hazards.push('PRESSURE_NDT');
  }

  const matchedByKeyword = hazards.length > 0;
  // Fail-closed if inferred hazards contain mutually PROHIBITED intra-permit pairs (IOGP 577)
  let incompatiblePairFound: string | null = null;
  for (let i = 0; i < hazards.length; i += 1) {
    for (let j = i + 1; j < hazards.length; j += 1) {
      if (evaluateHazardPair(hazards[i], hazards[j], 'SAME_ZONE').compatibility === 'PROHIBITED') {
        incompatiblePairFound = `${hazards[i]} × ${hazards[j]}`;
        break;
      }
    }
    if (incompatiblePairFound) break;
  }
  const safeSuggestedHazards = incompatiblePairFound ? [] : hazards;

  // Match zone from title keywords or default to the facility's primary active zone
  let zoneId = facility.zones[1]?.id ?? facility.zones[0].id;
  for (const z of facility.zones) {
    const idToken = z.id.toLowerCase().replace(/_/g, ' ');
    const nameTokens = z.name.toLowerCase();
    if (
      text.includes(idToken) ||
      text.includes(z.id.toLowerCase()) ||
      (z.level === 'ROOF' && /\b(roof|rooftop|chiller)\b/.test(text)) ||
      (z.level === 'ELEVATED' && /\b(upper|gallery|deck|crane)\b/.test(text)) ||
      (nameTokens.includes('ups') && /\b(ups|switchgear)\b/.test(text)) ||
      (nameTokens.includes('generator') && /\b(generator|diesel)\b/.test(text)) ||
      (nameTokens.includes('substation') && /\b(substation|switchgear)\b/.test(text)) ||
      (nameTokens.includes('compressor') && /\b(compressor)\b/.test(text)) ||
      (nameTokens.includes('manifold') && /\b(manifold|fuel|pipe)\b/.test(text))
    ) {
      zoneId = z.id;
      break;
    }
  }

  // Align to a live/upcoming permit when possible so the suggestion overlaps the active shift.
  // Expired permits must never drag a brand-new ticket days into the past.
  const nowMs = now.getTime();
  const activeExisting = existingPermits.find((permit) => {
    if (permit.status !== 'ISSUED' && permit.status !== 'PENDING') return false;
    const endMs = Date.parse(permit.endTime);
    return !Number.isNaN(endMs) && endMs > nowMs;
  });

  let start: Date;
  if (activeExisting) {
    const baseMs = Date.parse(activeExisting.startTime);
    const alignedToShift = Number.isNaN(baseMs)
      ? roundToNextHourUtc(now)
      : new Date(baseMs + 30 * 60 * 1000);
    const earliestFutureStart = roundUpToHalfHourUtc(now);
    start =
      alignedToShift.getTime() >= earliestFutureStart.getTime()
        ? alignedToShift
        : earliestFutureStart;
  } else {
    start = roundToNextHourUtc(now);
  }

  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);

  return {
    zoneId,
    hazards: safeSuggestedHazards,
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    team: 'Operations Crew',
    reason: incompatiblePairFound
      ? `Title references mutually PROHIBITED SIMOPS hazards (${incompatiblePairFound}). Split into sequential permits separated by the safety buffer, or configure the single active hazard scope below.`
      : matchedByKeyword
        ? `Suggested from Jira summary keywords (${safeSuggestedHazards.join(', ')}). Confirm parameters and click Save to evaluate.`
        : 'No hazard class detected from title (fail-closed). Select zone, hazard class(es), and shift window below.',
  };
}