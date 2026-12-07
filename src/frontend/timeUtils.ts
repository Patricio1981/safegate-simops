export const TIME_SLOTS = Array.from({ length: 48 }, (_, idx) => {
  const h = String(Math.floor(idx / 2)).padStart(2, '0');
  const m = idx % 2 === 0 ? '00' : '30';
  return `${h}:${m}`;
});

export interface UtcWindowParts {
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  sameStartAndEnd: boolean;
  isFullDay: boolean;
  durationMinutes: number;
  /** False while the date, start or end time is missing or malformed (E2E 7 Dec, E6). */
  valid: boolean;
}

export function splitIsoToDateAndTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    // E2E 7 Dec (E6): never invent a time for a malformed value; the empty field keeps Save disabled.
    const datePart = /^\d{4}-\d{2}-\d{2}/.exec(iso ?? '')?.[0];
    return {
      date: datePart ?? new Date().toISOString().slice(0, 10),
      time: '',
    };
  }
  return {
    date: d.toISOString().slice(0, 10),
    time: d.toISOString().slice(11, 16),
  };
}

export function buildUtcWindow(
  dateStr: string,
  startHHMM: string,
  endHHMM: string,
  allowSameTimeAsFullDay = false,
): UtcWindowParts {
  const startIso = `${dateStr}T${startHHMM}:00.000Z`;
  const startMs = Date.parse(startIso);
  let endIso = `${dateStr}T${endHHMM}:00.000Z`;
  let endMs = Date.parse(endIso);
  let crossesMidnight = false;
  let isFullDay = false;
  const sameClockTime = Boolean(startHHMM && endHHMM && startHHMM === endHHMM);

  if (sameClockTime && allowSameTimeAsFullDay && !Number.isNaN(startMs)) {
    endMs = startMs + 24 * 60 * 60 * 1000;
    endIso = new Date(endMs).toISOString();
    crossesMidnight = true;
    isFullDay = true;
  } else if (!sameClockTime && !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
    endMs += 24 * 60 * 60 * 1000;
    endIso = new Date(endMs).toISOString();
    crossesMidnight = true;
  }

  const durationMinutes =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 60000)
      : 0;

  const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(dateStr) &&
    hhmm.test(startHHMM) &&
    hhmm.test(endHHMM) &&
    !Number.isNaN(startMs) &&
    !Number.isNaN(endMs);

  return {
    startTime: startIso,
    endTime: endIso,
    valid,
    crossesMidnight,
    sameStartAndEnd: sameClockTime && !isFullDay,
    isFullDay,
    durationMinutes,
  };
}

export function getTimeSlots(...values: string[]): string[] {
  const slots = new Set(TIME_SLOTS);
  for (const value of values) {
    if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      slots.add(value);
    }
  }
  return Array.from(slots).sort();
}

export function formatUtcWindow(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return `${startIso} – ${endIso}`;
  }
  const sDate = s.toISOString().slice(0, 10);
  const eDate = e.toISOString().slice(0, 10);
  const sTime = s.toISOString().slice(11, 16);
  const eTime = e.toISOString().slice(11, 16);
  return sDate === eDate
    ? `${sDate} ${sTime}–${eTime} UTC`
    : `${sDate} ${sTime} – ${eDate} ${eTime} UTC`;
}

export function cleanBridgeErrorMessage(err: unknown, fallback = 'Operation failed.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw
    .replace(/^There was an error invoking the function\s*[-–:]\s*/i, '')
    .trim();
  return cleaned || fallback;
}

export function formatLocalWindowPreview(startIso: string, endIso: string): string | null {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return null;
  }
  try {
    const tzName =
      new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
        .formatToParts(s)
        .find((part) => part.type === 'timeZoneName')?.value ?? 'Local';
    const formatIsoLocalDate = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    const timeFmt = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const sDate = formatIsoLocalDate(s);
    const eDate = formatIsoLocalDate(e);
    const sTime = timeFmt.format(s);
    const eTime = timeFmt.format(e);
    return sDate === eDate
      ? `${sDate} ${sTime}–${eTime} ${tzName}`
      : `${sDate} ${sTime} – ${eDate} ${eTime} ${tzName}`;
  } catch {
    return null;
  }
}

export function getDecisionLozengeAppearance(
  decision?: string,
): 'removed' | 'moved' | 'success' | 'default' {
  if (decision === 'PROHIBITED') return 'removed';
  if (decision === 'RESTRICTED') return 'moved';
  if (decision === 'CLEAR') return 'success';
  return 'default';
}