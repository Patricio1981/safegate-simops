import {
  evaluateGasReadings,
  GAS_RECORD_CHECKLIST_IDS,
  isolationReferenceRequired,
  type ResolvedProfile,
} from '../../../src/core';
import type { PermitEvaluationResult, PermitRecord } from './types';

/**
 * Pure model of the Permit Inspector "Evidence & People" section (F-11). The drawer must never
 * state that an atmospheric test exists when none is recorded, and must list the evidence gates
 * (gas test, isolation reference) next to the SIMOPS gates the server returned.
 */

export type InspectorGasStatus = 'NOT_REQUIRED' | 'MISSING' | 'OUT_OF_LIMITS' | 'STALE' | 'OK';

export interface InspectorEvidence {
  requester: string;
  issuer: string;
  gas: { status: InspectorGasStatus; text: string };
  isolation: { status: 'NOT_REQUIRED' | 'MISSING' | 'RECORDED'; text: string };
  /** Checklist items shown as done (gas-record items only when a test is recorded). */
  verifiedChecklistIds: string[];
  /** Gas-record items stored as ticked although no test is recorded: shown as not verified. */
  unbackedChecklistIds: string[];
  /** Evidence gates still open that the server's blockReasons do not already state. */
  extraBlockingGates: string[];
}

const NOT_RECORDED = 'Not recorded';

function utcMinute(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

export function buildInspectorEvidence(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  profile: ResolvedProfile,
  nowMs: number,
  lastEmergencyStopAt: string | null = null,
): InspectorEvidence {
  const readings = permit.gasReadings ?? [];
  const parsedStart = Date.parse(permit.startTime);
  const startMs = Number.isNaN(parsedStart) ? null : parsedStart;
  const parsedStop = lastEmergencyStopAt ? Date.parse(lastEmergencyStopAt) : NaN;
  const voidBeforeMs = Number.isNaN(parsedStop) ? null : parsedStop;
  const gasEval = evaluateGasReadings(permit, profile, nowMs, { startMs, voidBeforeMs });
  const isOpen = permit.status === 'PENDING' || permit.status === 'DRAFT';

  let gas: InspectorEvidence['gas'];
  if (!gasEval.required && !gasEval.latest) {
    gas = { status: 'NOT_REQUIRED', text: 'No atmospheric test required for these hazards.' };
  } else if (!gasEval.latest) {
    gas =
      (gasEval.voidedReadings ?? 0) > 0 && lastEmergencyStopAt
        ? {
            status: 'MISSING',
            text: `Earlier atmospheric tests were taken before the Emergency Stop of ${utcMinute(lastEmergencyStopAt)} and are void. Record a new test.`,
          }
        : { status: 'MISSING', text: 'No atmospheric test recorded.' };
  } else {
    const r = gasEval.latest;
    const values = `O2 ${r.o2Pct} % · LEL ${r.lelPct} % · H2S ${r.h2sPpm} ppm · CO ${r.coPpm} ppm · tester ${r.testerName} · detector ${r.detectorId}`;
    const failed = gasEval.checks.filter((c) => !c.pass);
    const age = gasEval.ageMinutes ?? 0;
    if (failed.length > 0) {
      gas = {
        status: 'OUT_OF_LIMITS',
        text: `Latest test ${utcMinute(r.takenAt)} is outside the profile limits (${failed
          .map((c) => `${c.parameter} ${c.reading} ${c.unit}, limit ${c.limitText}`)
          .join('; ')}): ${values}`,
      };
    } else if (gasEval.required && !gasEval.ok) {
      const futureStart = startMs !== null && startMs > nowMs;
      const ageAtStart = futureStart
        ? Math.max(0, Math.round((startMs - Date.parse(r.takenAt)) / 60000))
        : age;
      gas = {
        status: 'STALE',
        text: futureStart
          ? `Latest test ${utcMinute(r.takenAt)} will be ${ageAtStart} min old when the window opens at ${utcMinute(permit.startTime)} (profile validity ${profile.readingValidityMinutes} min): ${values}`
          : `Latest test ${utcMinute(r.takenAt)} is ${age} min old (profile validity ${profile.readingValidityMinutes} min): ${values}`,
      };
    } else {
      gas = { status: 'OK', text: `Latest test ${utcMinute(r.takenAt)}, within limits: ${values}` };
    }
  }

  const isolationNeeded = isolationReferenceRequired(permit.hazards);
  const isoRef = (permit.isolationReference ?? '').trim();
  const isolation: InspectorEvidence['isolation'] = !isolationNeeded && !isoRef
    ? { status: 'NOT_REQUIRED', text: 'No isolation / LOTO reference required for these hazards.' }
    : isoRef.length >= 3
      ? { status: 'RECORDED', text: isoRef }
      : { status: 'MISSING', text: 'No isolation / LOTO reference recorded.' };

  const completed = new Set(permit.completedChecklistIds);
  const required = evaluation?.requiredChecklist ?? [];
  const unbackedChecklistIds = readings.length === 0
    ? required.filter((c) => completed.has(c.id) && GAS_RECORD_CHECKLIST_IDS.has(c.id)).map((c) => c.id)
    : [];
  const verifiedChecklistIds = required
    .filter((c) => completed.has(c.id) && !unbackedChecklistIds.includes(c.id))
    .map((c) => c.id);

  const serverText = (evaluation?.blockReasons ?? []).join(' ').toLowerCase();
  const extraBlockingGates: string[] = [];
  const gasGateOpen =
    gas.status === 'MISSING' ||
    gas.status === 'OUT_OF_LIMITS' ||
    ((isOpen || permit.status === 'ISSUED') && gas.status === 'STALE');
  if (gasGateOpen && !serverText.includes('atmospheric test')) {
    extraBlockingGates.push(
      gas.status === 'MISSING'
        ? 'Atmospheric test: record a test (O2, LEL, H2S, CO, detector, tester) for this hot work / confined-space permit.'
        : `Atmospheric test: ${gas.text}`,
    );
  }
  if (isolation.status === 'MISSING' && !serverText.includes('isolation')) {
    extraBlockingGates.push(
      'Isolation / LOTO reference: record the lockbox ID, isolation certificate or tag numbers.',
    );
  }

  return {
    requester: permit.requestedByDisplayName?.trim() || NOT_RECORDED,
    issuer: permit.status === 'ISSUED' || permit.issuedBy ? permit.issuedBy?.trim() || NOT_RECORDED : 'Not issued yet',
    gas,
    isolation,
    verifiedChecklistIds,
    unbackedChecklistIds,
    extraBlockingGates,
  };
}
