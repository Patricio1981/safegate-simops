import type { PermitEvaluationResult, PermitRecord } from './types';
import { getPermitCountsAsLive } from './permitVisuals';

/**
 * Pure filter logic for the Zone x Time SIMOPS Matrix chips (v3.8.0, T41).
 * No React, no @forge/bridge: imported directly by Vitest.
 */

export type MatrixFilterId =
  | 'ALL'
  | 'BLOCKED'
  | 'RESTRICTED'
  | 'HOT_WORK'
  | 'ELECTRICAL_LOTO'
  | 'FLAMMABLE_LINE'
  | 'CONFINED_SPACE'
  | 'OVERHEAD_CRANE'
  | 'PRESSURE_NDT'
  | 'VERTICAL';

export interface MatrixFilterOption {
  id: MatrixFilterId;
  label: string;
}

export const MATRIX_FILTERS: MatrixFilterOption[] = [
  { id: 'ALL', label: 'All Permits' },
  { id: 'BLOCKED', label: 'Blocked' },
  { id: 'RESTRICTED', label: 'Restricted' },
  { id: 'HOT_WORK', label: 'Hot Work' },
  { id: 'ELECTRICAL_LOTO', label: 'LOTO' },
  { id: 'FLAMMABLE_LINE', label: 'Flammable' },
  { id: 'CONFINED_SPACE', label: 'Confined Space' },
  { id: 'OVERHEAD_CRANE', label: 'Crane / Lifting' },
  { id: 'PRESSURE_NDT', label: 'Pressure / NDT' },
  { id: 'VERTICAL', label: 'Vertical Conflict' },
];

export function matchesMatrixFilter(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  filter: MatrixFilterId,
): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'BLOCKED':
      return evaluation?.simopsStatus === 'PROHIBITED';
    case 'RESTRICTED':
      return evaluation?.simopsStatus === 'RESTRICTED';
    case 'HOT_WORK':
    case 'ELECTRICAL_LOTO':
    case 'FLAMMABLE_LINE':
    case 'CONFINED_SPACE':
    case 'OVERHEAD_CRANE':
    case 'PRESSURE_NDT':
      return permit.hazards.includes(filter);
    case 'VERTICAL':
      return Boolean(
        evaluation?.conflicts.some(
          (c) => c.relation === 'VERTICAL_ABOVE' || c.relation === 'VERTICAL_BELOW',
        ),
      );
  }
}

/**
 * An overdue permit no longer blocks anyone, so its evaluation is ignored by the risk filters
 * (BLOCKED / RESTRICTED / VERTICAL) to keep the chips consistent with the KPI strip.
 */
function liveEvaluation(
  permit: PermitRecord,
  evaluations: Record<string, PermitEvaluationResult>,
  nowMs: number,
): PermitEvaluationResult | undefined {
  return getPermitCountsAsLive(permit, nowMs) ? evaluations[permit.issueKey] : undefined;
}

export function computeMatrixFilterCounts(
  permits: PermitRecord[],
  evaluations: Record<string, PermitEvaluationResult>,
  nowMs: number = Date.now(),
): Record<MatrixFilterId, number> {
  const counts: Record<MatrixFilterId, number> = {
    ALL: permits.length,
    BLOCKED: 0,
    RESTRICTED: 0,
    HOT_WORK: 0,
    ELECTRICAL_LOTO: 0,
    FLAMMABLE_LINE: 0,
    CONFINED_SPACE: 0,
    OVERHEAD_CRANE: 0,
    PRESSURE_NDT: 0,
    VERTICAL: 0,
  };
  for (const permit of permits) {
    const ev = liveEvaluation(permit, evaluations, nowMs);
    for (const option of MATRIX_FILTERS) {
      if (option.id !== 'ALL' && matchesMatrixFilter(permit, ev, option.id)) {
        counts[option.id] += 1;
      }
    }
  }
  return counts;
}

export function filterMatrixPermits(
  permits: PermitRecord[],
  evaluations: Record<string, PermitEvaluationResult>,
  filter: MatrixFilterId,
  nowMs: number = Date.now(),
): PermitRecord[] {
  if (filter === 'ALL') return permits;
  return permits.filter((p) => matchesMatrixFilter(p, liveEvaluation(p, evaluations, nowMs), filter));
}
