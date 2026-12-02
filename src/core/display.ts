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