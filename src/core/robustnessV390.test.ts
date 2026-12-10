import { describe, expect, it } from 'vitest';
import {
  defaultProfile,
  evaluateGasReadings,
  evaluatePermit,
  FacilityConfig,
  findNextSafeWindow,
  getFacilityPreset,
  getRequiredChecklist,
  PermitRecord,
  resolveProfile,
  validateFacilityConfig,
  validateParameterValue,
} from './index';

/**
 * v3.9.0 robustness round (external report 10 Dec 2026, F-02, F-05, F-06, F-09, F-13).
 * Principle: on doubt, stale data or missing data, block or revoke; never allow.
 */

const DC = getFacilityPreset('DATA_CENTER');

function permit(over: Partial<PermitRecord> & Pick<PermitRecord, 'issueKey'>): PermitRecord {
  return {
    id: over.issueKey,
    title: over.issueKey,
    zoneId: 'DC_HALL_B',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-10T14:00:00.000Z',
    endTime: '2026-12-10T16:00:00.000Z',
    status: 'PENDING',
    completedChecklistIds: [],
    ...over,
  };
}

describe('F-02 closing a hot-work permit keeps the post-work fire watch', () => {
  const closedHotWork = permit({
    issueKey: 'HW-1',
    status: 'CANCELLED',
    closeReason: 'COMPLETED',
    closedAt: '2026-12-10T15:00:00.000Z',
  });

  it('a confined-space entry 10 min after the close is PROHIBITED (inside the 30-min buffer)', () => {
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T15:10:00.000Z',
      endTime: '2026-12-10T16:00:00.000Z',
    });
    const result = evaluatePermit(cs, [closedHotWork, cs], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
    const tail = result.conflicts.find((c) => c.conflictingIssueKey === 'HW-1');
    expect(tail?.source).toBe('FIRE_WATCH_TAIL');
    expect(tail?.reason).toMatch(/fire watch/i);
  });

  it('the same entry after the buffer is CLEAR', () => {
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T15:31:00.000Z',
      endTime: '2026-12-10T16:30:00.000Z',
    });
    const result = evaluatePermit(cs, [closedHotWork, cs], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((c) => c.conflictingIssueKey === 'HW-1')).toHaveLength(0);
  });

  it('a hot-work request cancelled without ever being issued leaves no tail', () => {
    const revoked = { ...closedHotWork, closeReason: 'REVOKED' as const };
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T15:10:00.000Z',
      endTime: '2026-12-10T16:00:00.000Z',
    });
    const result = evaluatePermit(cs, [revoked, cs], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((c) => c.conflictingIssueKey === 'HW-1')).toHaveLength(0);
  });

  it('an issued hot-work permit cancelled after its start keeps the fire watch (review HIGH-1)', () => {
    const cancelled = { ...closedHotWork, closeReason: 'REVOKED' as const, issuedBy: 'Ana' };
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T15:10:00.000Z',
      endTime: '2026-12-10T16:00:00.000Z',
    });
    const result = evaluatePermit(cs, [cancelled, cs], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
    expect(result.conflicts.find((c) => c.conflictingIssueKey === 'HW-1')?.source).toBe(
      'FIRE_WATCH_TAIL',
    );
  });

  it('a revoked-then-cancelled hot-work permit keeps the fire watch too', () => {
    const cancelled = {
      ...closedHotWork,
      closeReason: 'REVOKED' as const,
      revokedAt: '2026-12-10T14:50:00.000Z',
    };
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T15:10:00.000Z',
      endTime: '2026-12-10T16:00:00.000Z',
    });
    const result = evaluatePermit(cs, [cancelled, cs], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
  });

  it('an issued hot-work permit cancelled before its window opened leaves no tail', () => {
    const cancelled = {
      ...closedHotWork,
      closeReason: 'REVOKED' as const,
      issuedBy: 'Ana',
      closedAt: '2026-12-10T13:00:00.000Z',
    };
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T13:10:00.000Z',
      endTime: '2026-12-10T13:50:00.000Z',
    });
    const result = evaluatePermit(cs, [cancelled, cs], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((c) => c.conflictingIssueKey === 'HW-1')).toHaveLength(0);
  });

  it('a completed hot-work permit with no close time (corrupt) keeps the tail up to its window end', () => {
    const noClose = { ...closedHotWork, closedAt: undefined };
    const cs = permit({
      issueKey: 'CS-1',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T16:10:00.000Z',
      endTime: '2026-12-10T17:00:00.000Z',
    });
    const result = evaluatePermit(cs, [noClose, cs], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
  });

  it('the safe-window solver also avoids the fire-watch tail', () => {
    const slots = findNextSafeWindow(
      {
        zoneId: 'DC_HALL_B',
        hazards: ['CONFINED_SPACE'],
        durationMinutes: 30,
        earliestStart: '2026-12-10T15:00:00.000Z',
        bufferMinutes: 30,
        maxSuggestions: 1,
      },
      [closedHotWork],
      DC,
    );
    expect(Date.parse(slots[0].startTime)).toBeGreaterThanOrEqual(Date.parse('2026-12-10T15:30:00.000Z'));
  });
});

describe('F-05 topology invariants and crane drop zone through every level below', () => {
  const zone = (id: string, level: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    level,
    adjacentZones: [],
    zonesBelow: [],
    zonesAbove: [],
    ...extra,
  });

  it('rejects an ISOLATED zone with vertical or adjacent relations', () => {
    const result = validateFacilityConfig({
      name: 'Site',
      zones: [
        zone('ROOF_DECK', 'ROOF'),
        zone('HALL', 'GROUND'),
        zone('SUMP', 'ISOLATED', { adjacentZones: ['HALL'], zonesBelow: ['ROOF_DECK'] }),
      ],
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.join(' ')).toMatch(/ISOLATED/);
    }
  });

  it('rejects an ISOLATED zone that another zone lists as above it', () => {
    const result = validateFacilityConfig({
      name: 'Site',
      zones: [zone('ROOF_DECK', 'ROOF', { zonesBelow: ['SUMP'] }), zone('SUMP', 'ISOLATED')],
    });
    expect(result.valid).toBe(false);
  });

  const threeLevels: FacilityConfig = (() => {
    const r = validateFacilityConfig({
      name: 'Three levels',
      zones: [
        zone('ROOF_CRANE', 'ROOF', { zonesBelow: ['MEZZ'] }),
        zone('MEZZ', 'ELEVATED', { zonesBelow: ['SKID'] }),
        zone('SKID', 'GROUND'),
      ],
    });
    if (!r.valid) throw new Error(r.errors.join(' '));
    return r.facility;
  })();

  const crane = permit({
    issueKey: 'CR-1',
    zoneId: 'ROOF_CRANE',
    hazards: ['OVERHEAD_CRANE'],
    status: 'ISSUED',
    startTime: '2026-12-10T23:00:00.000Z',
    endTime: '2026-12-11T01:00:00.000Z',
  });

  it('LOTO work two levels below an active crane is PROHIBITED', () => {
    const loto = permit({
      issueKey: 'EL-1',
      zoneId: 'SKID',
      hazards: ['ELECTRICAL_LOTO'],
      startTime: '2026-12-11T00:00:00.000Z',
      endTime: '2026-12-11T01:00:00.000Z',
    });
    const result = evaluatePermit(loto, [crane, loto], threeLevels, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
    const c = result.conflicts.find((x) => x.conflictingIssueKey === 'CR-1');
    expect(c?.relation).toBe('VERTICAL_ABOVE');
    expect(c?.reason).toMatch(/every level below/);
  });

  it('a crane two levels above the candidate is found from the crane side too', () => {
    const lotoIssued = permit({
      issueKey: 'EL-1',
      zoneId: 'SKID',
      hazards: ['ELECTRICAL_LOTO'],
      status: 'ISSUED',
      startTime: '2026-12-11T00:00:00.000Z',
      endTime: '2026-12-11T01:00:00.000Z',
    });
    const craneDraft = { ...crane, status: 'PENDING' as const };
    const result = evaluatePermit(craneDraft, [craneDraft, lotoIssued], threeLevels, {
      bufferMinutes: 30,
    });
    expect(result.simopsStatus).toBe('PROHIBITED');
    expect(result.conflicts[0].relation).toBe('VERTICAL_BELOW');
  });

  it('non-falling hazards do not propagate beyond one level', () => {
    const roofLoto = { ...crane, hazards: ['ELECTRICAL_LOTO' as const] };
    const lower = permit({
      issueKey: 'EL-2',
      zoneId: 'SKID',
      hazards: ['ELECTRICAL_LOTO'],
      startTime: '2026-12-11T00:00:00.000Z',
      endTime: '2026-12-11T01:00:00.000Z',
    });
    const result = evaluatePermit(lower, [roofLoto, lower], threeLevels, { bufferMinutes: 30 });
    expect(result.conflicts).toHaveLength(0);
  });

  it('the safe-window solver also blocks two levels below the crane', () => {
    const slots = findNextSafeWindow(
      {
        zoneId: 'SKID',
        hazards: ['ELECTRICAL_LOTO'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T23:00:00.000Z',
        bufferMinutes: 30,
        maxSuggestions: 1,
      },
      [crane],
      threeLevels,
    );
    expect(Date.parse(slots[0].startTime)).toBeGreaterThanOrEqual(Date.parse('2026-12-11T01:30:00.000Z'));
  });
});

describe('F-06 hot-work LEL fixed at 0 % and gas validity never looser than the default', () => {
  it('rejects any hot-work LEL above 0 %', () => {
    expect(validateParameterValue('lelHotWorkPct', 9.9)).not.toBeNull();
    expect(validateParameterValue('lelHotWorkPct', 1)).not.toBeNull();
    expect(validateParameterValue('lelHotWorkPct', 0)).toBeNull();
  });

  it('rejects a gas validity longer than 60 min and accepts a shorter one', () => {
    expect(validateParameterValue('readingValidityMinutes', 240)).not.toBeNull();
    expect(validateParameterValue('readingValidityMinutes', 61)).not.toBeNull();
    expect(validateParameterValue('readingValidityMinutes', 30)).toBeNull();
  });

  it('stored looser values from older versions fall back to the default (fail closed)', () => {
    const p = resolveProfile({ lelHotWorkPct: 9.9, readingValidityMinutes: 240 });
    expect(p.lelHotWorkPct).toBe(0);
    expect(p.readingValidityMinutes).toBe(60);
  });
});

describe('F-09 / F-03 gas test freshness is measured when the work starts, and pre-stop tests are void', () => {
  const profile = defaultProfile();
  const reading = {
    id: 'r1',
    takenAt: '2026-12-09T23:46:00.000Z',
    o2Pct: 20.9,
    lelPct: 0,
    h2sPpm: 0,
    coPpm: 0,
    detectorId: 'D1',
    testerName: 'JP',
    recordedAt: '2026-12-09T23:46:00.000Z',
  };
  const cs = { hazards: ['CONFINED_SPACE' as const], gasReadings: [reading] };
  const start = '2026-12-10T03:00:00.000Z';

  it('a test taken 3 h before the window opens does not pass the 60-min validity', () => {
    const now = Date.parse('2026-12-09T23:50:00.000Z');
    const ev = evaluateGasReadings(cs, profile, now, { startMs: Date.parse(start) });
    expect(ev.ok).toBe(false);
    expect(ev.blockReasons.join(' ')).toMatch(/when the window opens/);
  });

  it('the same test passes when the window opens within the validity', () => {
    const now = Date.parse('2026-12-09T23:50:00.000Z');
    const ev = evaluateGasReadings(cs, profile, now, {
      startMs: Date.parse('2026-12-10T00:30:00.000Z'),
    });
    expect(ev.ok).toBe(true);
  });

  it('a test taken before the last Emergency Stop is ignored', () => {
    const now = Date.parse('2026-12-09T23:55:00.000Z');
    const ev = evaluateGasReadings(cs, profile, now, {
      voidBeforeMs: Date.parse('2026-12-09T23:50:00.000Z'),
    });
    expect(ev.ok).toBe(false);
    expect(ev.latest).toBeUndefined();
    expect(ev.blockReasons.join(' ')).toMatch(/Emergency Stop/);
  });

  it('an out-of-limits latest reading is flagged even on hazards that do not require a test', () => {
    const now = Date.parse('2026-12-09T23:50:00.000Z');
    const ev = evaluateGasReadings(
      { hazards: ['ELECTRICAL_LOTO'], gasReadings: [{ ...reading, o2Pct: 16 }] },
      profile,
      now,
    );
    expect(ev.ok).toBe(false);
    expect(ev.outOfLimits).toBe(true);
  });
});

describe('F-13 an unapproved PENDING request does not block another request', () => {
  const draftA = permit({ issueKey: 'D-1', hazards: ['CONFINED_SPACE'], startTime: '2026-12-10T15:00:00.000Z' });
  const draftB = permit({ issueKey: 'D-2', hazards: ['HOT_WORK'] });
  const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

  it('PENDING vs PENDING is an advisory, not a PROHIBITED verdict', () => {
    const result = evaluatePermit({ ...draftB, completedChecklistIds: hot }, [draftA, draftB], DC, {
      bufferMinutes: 30,
    });
    expect(result.simopsStatus).toBe('CLEAR');
    expect(result.advisories?.[0]?.conflictingIssueKey).toBe('D-1');
    expect(result.advisories?.[0]?.severity).toBe('PROHIBITED');
  });

  it('once one is ISSUED, the other is blocked', () => {
    const issuedA = { ...draftA, status: 'ISSUED' as const };
    const result = evaluatePermit(draftB, [issuedA, draftB], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
  });

  it('a corrupt PENDING neighbor still holds every request (fail closed)', () => {
    const corrupt = { ...draftA, startTime: 'not-a-date' };
    const result = evaluatePermit(draftB, [corrupt, draftB], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('INVALID');
  });
});

describe('Review HIGH-1: a revoked permit keeps its slot until re-issued or cancelled', () => {
  const revokedHot = permit({
    issueKey: 'HW-9',
    status: 'PENDING',
    revokedAt: '2026-12-10T14:30:00.000Z',
  });
  const cs = permit({
    issueKey: 'CS-9',
    hazards: ['CONFINED_SPACE'],
    startTime: '2026-12-10T14:45:00.000Z',
    endTime: '2026-12-10T15:30:00.000Z',
  });

  it('blocks a new request in the same zone (gas, stop or config revocation)', () => {
    const result = evaluatePermit(cs, [revokedHot, cs], DC, { bufferMinutes: 30 });
    expect(result.simopsStatus).toBe('PROHIBITED');
    const c = result.conflicts.find((x) => x.conflictingIssueKey === 'HW-9');
    expect(c?.reason).toMatch(/was revoked at 2026-12-10 14:30 UTC/);
    expect(result.advisories ?? []).toHaveLength(0);
  });

  it('does not cascade onto an already-ISSUED permit', () => {
    const issued = { ...cs, status: 'ISSUED' as const };
    const result = evaluatePermit(issued, [revokedHot, issued], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((x) => x.conflictingIssueKey === 'HW-9')).toHaveLength(0);
  });

  it('once cancelled before its start it no longer holds the slot', () => {
    const cancelled = {
      ...revokedHot,
      status: 'CANCELLED' as const,
      closeReason: 'REVOKED' as const,
      closedAt: '2026-12-10T13:00:00.000Z',
    };
    const result = evaluatePermit(cs, [cancelled, cs], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((x) => x.conflictingIssueKey === 'HW-9')).toHaveLength(0);
  });
});

describe('Review MEDIUM-2: a bad gas reading entered late with an earlier test time still counts', () => {
  const profile = defaultProfile();
  const base = {
    o2Pct: 20.9,
    lelPct: 0,
    h2sPpm: 0,
    coPpm: 0,
    detectorId: 'D1',
    testerName: 'JP',
  };
  const good = { ...base, id: 'g', takenAt: '2026-12-10T10:30:00.000Z', recordedAt: '2026-12-10T10:31:00.000Z' };
  const lateBad = {
    ...base,
    id: 'b',
    h2sPpm: 50,
    takenAt: '2026-12-10T10:20:00.000Z',
    recordedAt: '2026-12-10T10:40:00.000Z',
  };
  const now = Date.parse('2026-12-10T10:45:00.000Z');

  it('is out of limits even though an older-recorded good test has a later time', () => {
    const ev = evaluateGasReadings(
      { hazards: ['CONFINED_SPACE'], gasReadings: [good, lateBad] },
      profile,
      now,
    );
    expect(ev.ok).toBe(false);
    expect(ev.outOfLimits).toBe(true);
    expect(ev.blockReasons.join(' ')).toMatch(/taken at 2026-12-10 10:20 UTC/);
  });

  it('is cleared by a test both taken and recorded after it', () => {
    const retest = { ...good, id: 'g2', takenAt: '2026-12-10T10:42:00.000Z', recordedAt: '2026-12-10T10:43:00.000Z' };
    const ev = evaluateGasReadings(
      { hazards: ['CONFINED_SPACE'], gasReadings: [good, lateBad, retest] },
      profile,
      now,
    );
    expect(ev.ok).toBe(true);
    expect(ev.latest?.id).toBe('g2');
  });
});

describe('Second review: revocations before the window opened hold nothing; pre-stop bad tests still alarm', () => {
  it('a permit revoked before its start (e.g. Emergency Stop hours ahead) does not hold its slot', () => {
    const early = permit({ issueKey: 'HW-7', status: 'PENDING', revokedAt: '2026-12-10T10:00:00.000Z' });
    const cs = permit({
      issueKey: 'CS-7',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T14:30:00.000Z',
      endTime: '2026-12-10T15:00:00.000Z',
    });
    const result = evaluatePermit(cs, [early, cs], DC, { bufferMinutes: 30 });
    expect(result.conflicts.filter((c) => c.conflictingIssueKey === 'HW-7')).toHaveLength(0);
    expect(result.advisories?.[0]?.conflictingIssueKey).toBe('HW-7');
  });

  it('a bad test taken before the Emergency Stop still raises the alarm; a good one is void', () => {
    const profile = defaultProfile();
    const bad = {
      id: 'b',
      takenAt: '2026-12-10T09:00:00.000Z',
      recordedAt: '2026-12-10T09:30:00.000Z',
      o2Pct: 16,
      lelPct: 0,
      h2sPpm: 0,
      coPpm: 0,
      detectorId: 'D1',
      testerName: 'JP',
    };
    const ev = evaluateGasReadings(
      { hazards: ['CONFINED_SPACE'], gasReadings: [bad] },
      profile,
      Date.parse('2026-12-10T09:40:00.000Z'),
      { voidBeforeMs: Date.parse('2026-12-10T09:20:00.000Z') },
    );
    expect(ev.outOfLimits).toBe(true);
    const good = { ...bad, id: 'g', o2Pct: 20.9 };
    const ev2 = evaluateGasReadings(
      { hazards: ['CONFINED_SPACE'], gasReadings: [good] },
      profile,
      Date.parse('2026-12-10T09:40:00.000Z'),
      { voidBeforeMs: Date.parse('2026-12-10T09:20:00.000Z') },
    );
    expect(ev2.ok).toBe(false);
    expect(ev2.latest).toBeUndefined();
  });
});
