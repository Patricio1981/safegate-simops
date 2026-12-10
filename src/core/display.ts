import { HAZARD_CLASSES, HazardClass } from './types';

/** Concise domain labels shared by the UI Kit panel and Custom UI Control Room. */
export const HAZARD_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'Hot Work',
  FLAMMABLE_LINE: 'Flammable Line',
  CONFINED_SPACE: 'Confined Space',
  ELECTRICAL_LOTO: 'Electrical LOTO',
  OVERHEAD_CRANE: 'Overhead Crane',
  PRESSURE_NDT: 'Pressure / NDT',
};

/** Expanded labels used by the Issue Panel hazard picker. */
export const HAZARD_DETAILED_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'Hot Work (Welding / Cutting / Sparks)',
  FLAMMABLE_LINE: 'Flammable Line (Purge / Hydrocarbon Opening)',
  CONFINED_SPACE: 'Confined Space Entry',
  ELECTRICAL_LOTO: 'Electrical LOTO (LV/MV/HV & Stored Energy)',
  OVERHEAD_CRANE: 'Overhead Crane / Suspended Load',
  PRESSURE_NDT: 'Pressure Testing / Radiography NDT',
};

export const HAZARD_SHORT_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'HOT',
  FLAMMABLE_LINE: 'FLAM',
  CONFINED_SPACE: 'CONF',
  ELECTRICAL_LOTO: 'LOTO',
  OVERHEAD_CRANE: 'CRANE',
  PRESSURE_NDT: 'NDT',
};

export const RELATION_LABELS: Record<string, string> = {
  SAME_ZONE: 'SAME ZONE',
  ADJACENT_ZONE: 'ADJACENT',
  VERTICAL_ABOVE: 'VERTICAL ABOVE',
  VERTICAL_BELOW: 'VERTICAL BELOW',
};

export const VALID_HAZARD_SET = new Set<string>(HAZARD_CLASSES);

/**
 * One name for the buffer everywhere (F-21). The engine treats two incompatible permits as
 * overlapping unless one ends at least this long before the other starts, in either order
 * (startA < endB + buffer and startB < endA + buffer), for every hazard pair. It is a minimum
 * separation between permits, not only a post-hot-work fire watch.
 */
export function formatSeparationBuffer(bufferMinutes: number): string {
  return `${bufferMinutes} min separation buffer`;
}

/** "2025-01-15 12:00 UTC" from an ISO timestamp (falls back to the raw value). */
function formatUtcMinute(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Gate text for a permit whose shift window has already ended (F-19: no internal syntax). */
export function describeWindowEnded(endTimeIso: string): string {
  return `This permit's shift window ended at ${formatUtcMinute(endTimeIso)}. Reschedule it to a future window before issuing.`;
}

/** Save-time rejection for a window that has already ended (F-19). */
export function describeSaveWindowEnded(endTimeIso: string): string {
  return `This shift window already ended (${formatUtcMinute(endTimeIso)}). Choose a date and time in the future.`;
}

/** Synthetic demo records intentionally have no Jira issue behind /browse/. */
export function isSyntheticDemoKey(issueKey: string): boolean {
  return /-DEMO-\d+$/i.test(issueKey);
}
/**
 * Mandatory disclosure for the single-user admin override (requirements matrix R-44, `DEVIATES`,
 * E-PTW-05). Shown on the Control Room toggle and enable modal, and written to every audit entry
 * and Jira audit comment that records the override being used.
 */
export const SELF_APPROVAL_DEVIATES_DISCLOSURE =
  "Departs from UK HSE HSG250 para 26 ('a person should not issue a permit to themself'). For single-person sites/demo only.";

/**
 * Product disclaimer shown in the issue panel, the Control Room and MCP answers.
 * Wording follows the requirements matrix (R-52): public texts are named only where a rule
 * follows them. ISO 45001:2018 is paywalled with no verified extract, so it appears only with the
 * "Reference (text not verified by SafeGate)" label (Charter rule S-4), never as the reason for a rule.
 */
export const PRODUCT_DISCLAIMER =
  'SafeGate SIMOPS is a deterministic decision-support conflict checker. Its rules are SafeGate rules; where a rule follows a public text the app names it (for example OSHA 29 CFR 1910.252(a)(2)(iii)(B) post-hot-work fire watch, 1910.146 atmospheric testing, 1910.147 lockout/tagout, IOGP Report 577 SIMOPS controls). Reference (text not verified by SafeGate): ISO 45001:2018 (operational-control framing, not a compliance claim). It complements, and does not replace, certified physical LOTO and on-site gas testing.';
