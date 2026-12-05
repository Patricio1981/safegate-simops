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
