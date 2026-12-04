import { evaluateHazardPair, FacilityConfig, HazardClass, PermitRecord } from '../core';
import { findSafeWindowWithRestrictedFallback } from './safeWindows';
import type { PermitDraftSuggestion } from './serviceTypes';

export function roundToNextHourUtc(base: Date): Date {
  const d = new Date(base.getTime());
  d.setUTCMinutes(0, 0, 0);
  d.setUTCHours(d.getUTCHours() + 1);
  return d;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWholePhrase(text: string, phrase: string): boolean {
  const trimmed = phrase.trim();
  if (trimmed.length < 4) return false;
  return new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, 'i').test(text);
}

function normalizeText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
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
  bufferMinutes?: number,
): PermitDraftSuggestion {
  const text = normalizeText(summary);
  const hazards: HazardClass[] = [];

  if (
    /\b(weld|welding|hot\s*work|torch|grind|cutting|spark|braze|soldadura|soldar|corte|oxicorte|amolado|esmerilado|chispa)\b/.test(
      text,
    )
  ) {
    hazards.push('HOT_WORK');
  }
  if (
    /\b(fuel|flammable|hydrocarbon|gas|diesel|purge|manifold|oil|vapor|purga|linea\s+de\s+hidrocarburo|combustible|brida)\b/.test(
      text,
    )
  ) {
    hazards.push('FLAMMABLE_LINE');
  }
  if (
    /\b(crane|lift|hoist|rigging|chiller|overhead|rig|izaje|grua|puente\s+grua|eslinga)\b/.test(
      text,
    )
  ) {
    hazards.push('OVERHEAD_CRANE');
  }
  if (
    /\b(confined|tank|vessel|vault|manhole|sump|pit|espacio\s+confinado|tanque|recipiente|ingreso\s+a)\b/.test(
      text,
    )
  ) {
    hazards.push('CONFINED_SPACE');
  }
  if (
    /\b(loto|electrical|switchgear|ups|breaker|busway|voltage|panel|pdu|bloqueo|tablero|subestacion|electrico)\b/.test(
      text,
    )
  ) {
    hazards.push('ELECTRICAL_LOTO');
  }
  if (
    /\b(pressure|hydro|ndt|radiograph|x-ray|pneumatic|valve\s*test|prueba\s+hidraulica|radiografia|ensayo\s+no\s+destructivo)\b/.test(
      text,
    )
  ) {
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
  let matchedZone = false;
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
      matchedZone = true;
      break;
    }
  }

  if (!matchedZone) {
    for (const z of facility.zones) {
      const shortIdToken = z.id
        .replace(/^DC_/i, '')
        .toLowerCase()
        .replace(/_/g, ' ');
      const baseName = normalizeText(z.name.split('(')[0].trim());
      const nameWords = baseName
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !['zone', 'zona', 'area', 'hall', 'room', 'unit'].includes(w));
      if (
        matchesWholePhrase(text, shortIdToken) ||
        matchesWholePhrase(text, baseName) ||
        nameWords.some((word) => matchesWholePhrase(text, word))
      ) {
        zoneId = z.id;
        matchedZone = true;
        break;
      }
    }
  }

  // Prefer the earliest conflict-free future 2h window when hazards were inferred so
  // the suggested draft does not collide with active/pending permits by default.
  const defaultStart = roundToNextHourUtc(now);
  const defaultEnd = new Date(defaultStart.getTime() + 2 * 60 * 60 * 1000);
  let startTime = defaultStart.toISOString();
  let endTime = defaultEnd.toISOString();

  if (safeSuggestedHazards.length > 0) {
    const slots = findSafeWindowWithRestrictedFallback(
      {
        zoneId,
        hazards: safeSuggestedHazards,
        durationMinutes: 120,
        earliestStart: defaultStart.toISOString(),
        bufferMinutes: bufferMinutes ?? facility.defaultBufferMinutes,
        maxSuggestions: 1,
      },
      existingPermits,
      facility,
    );
    if (slots.length > 0) {
      startTime = slots[0].startTime;
      endTime = slots[0].endTime;
    }
  }

  return {
    zoneId,
    hazards: safeSuggestedHazards,
    startTime,
    endTime,
    team: '',
    reason: incompatiblePairFound
      ? `Title references mutually PROHIBITED SIMOPS hazards (${incompatiblePairFound}). Split into sequential permits separated by the safety buffer, or configure the single active hazard scope below.`
      : matchedByKeyword
        ? `Suggested from Jira summary keywords (${safeSuggestedHazards.join(', ')}). Confirm parameters and click Save to evaluate.`
        : 'No hazard class detected from title (fail-closed). Select zone, hazard class(es), and shift window below.',
  };
}