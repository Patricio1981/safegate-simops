import type { GasEvaluation } from '../core/parameterProfile';

export interface GasReadingDraft {
  timeHHMM: string;
  o2Pct: string;
  lelPct: string;
  h2sPpm: string;
  coPpm: string;
  detectorId: string;
  testerName: string;
}

/**
 * Turns the optional "HH:MM today, UTC" field into an ISO timestamp. Blank means now.
 * A time later than now (by more than 5 min) is read as yesterday, since a test cannot be
 * in the future; an unreadable value is passed through so the server rejects it with a message.
 */
export function buildGasReadingTakenAt(timeHHMM: string, now: Date): string | undefined {
  const trimmed = timeHHMM.trim();
  if (!trimmed) return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return trimmed;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return trimmed;
  const candidate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes),
  );
  if (candidate.getTime() > now.getTime() + 5 * 60 * 1000) {
    candidate.setUTCDate(candidate.getUTCDate() - 1);
  }
  return candidate.toISOString();
}

/** Field labels in the testing order of OSHA 29 CFR 1910.146(d)(5)(iii): O2, flammables, toxics. */
export const GAS_FIELD_LABELS = {
  o2: '1. O2 (%)',
  lel: '2. LEL (%)',
  h2s: '3a. H2S (ppm), toxic',
  co: '3b. CO (ppm), toxic',
} as const;

/** Message shown after a reading is recorded: says whether it failed a limit or is only too old. */
export function gasRecordFeedback(ev: GasEvaluation | undefined): {
  appearance: 'success' | 'warning';
  title: string;
  body: string;
} {
  if (ev?.ok) {
    return {
      appearance: 'success',
      title: 'Atmospheric test recorded',
      body: 'The latest reading is within the project profile limits.',
    };
  }
  const outside = Boolean(ev?.checks.some((c) => !c.pass));
  return {
    appearance: 'warning',
    title: outside ? 'Atmospheric test recorded: outside limits' : 'Atmospheric test recorded: too old to issue',
    body: ev?.blockReasons.join(' ') || 'The latest reading does not allow issuing this permit.',
  };
}
