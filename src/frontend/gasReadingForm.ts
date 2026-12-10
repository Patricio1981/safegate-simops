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
  // v3.9.0 (F-09): a full UTC date and time, for a test taken on another UTC day.
  const dated = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(trimmed);
  if (dated) {
    const [, y, mo, d, h, mi] = dated.map(Number);
    if (h > 23 || mi > 59 || mo < 1 || mo > 12 || d < 1 || d > 31) return trimmed;
    const ms = Date.UTC(y, mo - 1, d, h, mi);
    const check = new Date(ms);
    // Reject impossible dates such as 2026-02-31 instead of rolling them over.
    if (check.getUTCDate() !== d) return trimmed;
    return check.toISOString();
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return trimmed;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return trimmed;
  const candidate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes),
  );
  // A late-evening time typed just after midnight UTC means yesterday. Any other future time
  // is kept as typed, so the server rejects it as "in the future" instead of the panel moving
  // it to yesterday without a word (E2E 7 Dec, E7).
  if (candidate.getTime() > now.getTime() + 5 * 60 * 1000) {
    const yesterday = new Date(candidate.getTime() - 24 * 60 * 60 * 1000);
    if (now.getTime() - yesterday.getTime() <= 2 * 60 * 60 * 1000) {
      return yesterday.toISOString();
    }
  }
  return candidate.toISOString();
}

/** Readings newest first by test time (not by entry order), so "Latest" is the latest test. */
export function latestReadingsFirst<T extends { takenAt: string }>(readings: readonly T[], limit: number): T[] {
  const time = (r: T) => {
    const ms = Date.parse(r.takenAt);
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
  };
  return readings
    .map((r, index) => ({ r, index }))
    .sort((a, b) => time(b.r) - time(a.r) || b.index - a.index)
    .slice(0, limit)
    .map((x) => x.r);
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

/** What the panel shows under the test-time field: the date and time the server will store. */
export function describeGasTestTime(typed: string, now: Date): string {
  const iso = buildGasReadingTakenAt(typed, now);
  if (iso === undefined) return 'Blank: the time you press Record';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'Use HH:MM, or YYYY-MM-DD HH:MM for another UTC day';
  return `Read as ${iso.slice(0, 16).replace('T', ' ')} UTC`;
}
