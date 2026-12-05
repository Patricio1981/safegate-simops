import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, PermitRecord } from '../core';
import { compareToReference, defaultProfile, evaluateGasReadings } from '../core/parameterProfile';
import { GAS_FIELD_LABELS, gasRecordFeedback } from '../frontend/gasReadingForm';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  JiraSyncAdapter,
  triggerEmergencyStop,
  upsertProjectPermit,
} from './index';

describe('v3.7.1 G1: profile values are labelled against the reference default, not the floor', () => {
  it('a value looser than the default but inside the floor is LOOSER', () => {
    expect(compareToReference('h2sMaxPpm', 15)).toBe('LOOSER');
    expect(compareToReference('coMaxPpm', 50)).toBe('LOOSER');
  });
  it('a value tighter than the default is STRICTER, in both directions', () => {
    expect(compareToReference('h2sMaxPpm', 5)).toBe('STRICTER');
    expect(compareToReference('o2MinPct', 20)).toBe('STRICTER');
    expect(compareToReference('o2MaxPct', 22)).toBe('STRICTER');
    expect(compareToReference('readingValidityMinutes', 30)).toBe('STRICTER');
  });
  it('the default itself is DEFAULT', () => {
    expect(compareToReference('h2sMaxPpm', 10)).toBe('DEFAULT');
  });
});

describe('v3.7.1 G3/G4: atmospheric test form texts', () => {
  const now = Date.parse('2026-12-05T21:00:00.000Z');
  const base = { id: 'r1', recordedAt: '2026-12-05T21:00:00.000Z', o2Pct: 20.9, lelPct: 0, h2sPpm: 0, coPpm: 0, detectorId: 'D', testerName: 'T' };

  it('labels follow the testing order: oxygen, flammables, then the two toxics', () => {
    expect(GAS_FIELD_LABELS).toEqual({
      o2: '1. O2 (%)',
      lel: '2. LEL (%)',
      h2s: '3a. H2S (ppm), toxic',
      co: '3b. CO (ppm), toxic',
    });
  });

  it('a reading inside every limit but too old is reported as too old, not "outside limits"', () => {
    const ev = evaluateGasReadings(
      { hazards: ['HOT_WORK'], gasReadings: [{ ...base, takenAt: '2026-12-05T19:00:00.000Z' }] },
      defaultProfile(),
      now,
    );
    const fb = gasRecordFeedback(ev);
    expect(fb.appearance).toBe('warning');
    expect(fb.title).toBe('Atmospheric test recorded: too old to issue');
    expect(fb.title).not.toMatch(/outside limits/);
  });

  it('a reading outside a limit is reported as outside limits', () => {
    const ev = evaluateGasReadings(
      { hazards: ['HOT_WORK'], gasReadings: [{ ...base, lelPct: 5, takenAt: '2026-12-05T20:55:00.000Z' }] },
      defaultProfile(),
      now,
    );
    expect(gasRecordFeedback(ev).title).toBe('Atmospheric test recorded: outside limits');
  });

  it('a recent reading inside every limit is a success', () => {
    const ev = evaluateGasReadings(
      { hazards: ['HOT_WORK'], gasReadings: [{ ...base, takenAt: '2026-12-05T20:55:00.000Z' }] },
      defaultProfile(),
      now,
    );
    expect(gasRecordFeedback(ev)).toMatchObject({ appearance: 'success', title: 'Atmospheric test recorded' });
  });
});

describe('v3.7.1 T08: Emergency Stop revokes in parallel batches', () => {
  const NOW = new Date('2026-12-04T08:00:00.000Z');
  const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);
  const zones = ['DC_HALL_A', 'DC_HALL_B', 'DC_UPS_ROOM', 'DC_ROOF_CHILLER', 'DC_GEN_YARD'];

  function issued(n: number): PermitRecord {
    return {
      id: `ES-${n}`,
      issueKey: `ES-${n}`,
      title: `Issued ${n}`,
      zoneId: zones[n % zones.length],
      hazards: ['HOT_WORK'],
      startTime: `2026-12-04T${String(9 + n).padStart(2, '0')}:00:00.000Z`,
      endTime: `2026-12-04T${String(9 + n).padStart(2, '0')}:30:00.000Z`,
      status: 'ISSUED',
      completedChecklistIds: hot,
      supervisorSignOff: true,
      issuedBy: 'Approver B',
    };
  }

  it('runs several Jira syncs at once (bounded), and still revokes every permit', async () => {
    const storage = createMemoryStorageAdapter();
    let inFlight = 0;
    let maxInFlight = 0;
    const synced: string[] = [];
    const jira: JiraSyncAdapter = {
      ...createNoopJiraSyncAdapter(),
      checkProjectPermission: async () => true,
      fetchCurrentUserDisplayName: async () => 'Safety Officer',
      syncPermitState: async (issueKey) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        synced.push(issueKey);
        return { labelsSynced: true } as never;
      },
    };
    for (let n = 1; n <= 12; n++) await upsertProjectPermit('ES', issued(n), storage);

    const result = await triggerEmergencyStop(
      { projectKey: 'ES', reason: 'Gas alarm drill', actorAccountId: 'acc-1' },
      { storage, jira, now: () => NOW },
    );

    expect(result.revokedIssueKeys.sort()).toEqual(
      Array.from({ length: 12 }, (_, i) => `ES-${i + 1}`).sort(),
    );
    expect(synced).toHaveLength(12);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(result.emergencyStop.revokedIssueKeys).toHaveLength(12);
  });
});
