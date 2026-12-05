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

/** Synthetic demo records intentionally have no Jira issue behind /browse/. */
export function isSyntheticDemoKey(issueKey: string): boolean {
  return /-DEMO-\d+$/i.test(issueKey);
}
/**
 * Product disclaimer shown in the issue panel, the Control Room and MCP answers.
 * Wording follows the requirements matrix (R-52): public texts are named only where a rule
 * follows them, ISO 45001 clauses are named by number and title as "supports", never "complies".
 */
export const PRODUCT_DISCLAIMER =
  'SafeGate SIMOPS is a deterministic decision-support conflict checker. Its rules are SafeGate rules; where a rule follows a public text the app names it (for example OSHA 29 CFR 1910.252(a)(2)(iii)(B) post-hot-work fire watch, 1910.146 atmospheric testing, 1910.147 lockout/tagout, IOGP Report 577 SIMOPS controls). It supports ISO 45001:2018 clauses 6.1.2 "Hazard identification and assessment of risks and opportunities", 8.1.2 "Eliminating hazards and reducing OH&S risks" and 8.1.3 "Management of change"; it is not a compliance claim. It complements, and does not replace, certified physical LOTO and on-site gas testing.';
