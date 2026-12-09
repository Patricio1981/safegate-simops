import { describe, expect, it } from 'vitest';
import { buildAuditAdfComment } from './jiraSync';
import {
  ENERGY_PLANT_FACILITY,
  evaluatePermit,
  FacilityConfig,
  generateSiteSafetyBriefing,
  PermitRecord,
} from '../core';
import { inferDraftFromIssueTitle } from './draftInference';
import { cloneWindowFor } from './cloneWindow';

/* Regression tests for the findings of the E2E walkthrough of 7 Dec 2026
 * (handoff/E2E-2026-12-07.md). Each block names its finding. */

const NOW = new Date('2026-12-07T15:00:00Z');

describe('E15: "Expiring within 2 hours" only lists permits that already started', () => {
  it('does not list a PENDING permit that has not started yet', () => {
    const permits: PermitRecord[] = [
      {
        id: 'P-PEND',
        issueKey: 'EVSG-15',
        title: 'Lifting in Zone D',
        zoneId: 'ZONE_D',
        hazards: ['OVERHEAD_CRANE'],
        startTime: '2026-12-07T15:30:00Z',
        endTime: '2026-12-07T16:30:00Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
    ];

    const briefing = generateSiteSafetyBriefing(permits, ENERGY_PLANT_FACILITY, NOW.toISOString());

    expect(briefing.expiringWithinTwoHours).toEqual([]);
  });

  it('still lists an ISSUED permit that ends within two hours', () => {
    const permits: PermitRecord[] = [
      {
        id: 'P-ISS',
        issueKey: 'EVSG-20',
        title: 'Lifting in Zone D',
        zoneId: 'ZONE_D',
        hazards: ['OVERHEAD_CRANE'],
        startTime: '2026-12-07T14:00:00Z',
        endTime: '2026-12-07T16:30:00Z',
        status: 'ISSUED',
        completedChecklistIds: [],
      },
    ];

    const briefing = generateSiteSafetyBriefing(permits, ENERGY_PLANT_FACILITY, NOW.toISOString());

    expect(briefing.expiringWithinTwoHours.map((p) => p.issueKey)).toEqual(['EVSG-20']);
  });
});

describe('E16: zone names in the Jira title do not create hazards', () => {
  // Zone B renamed so its name contains "Combustible", as in the walkthrough (EVSG).
  const facility: FacilityConfig = {
    ...ENERGY_PLANT_FACILITY,
    zones: ENERGY_PLANT_FACILITY.zones.map((z) =>
      z.id === 'ZONE_B' ? { ...z, name: 'Patio de Combustible y Tuberias B' } : z,
    ),
  };

  it('does not infer FLAMMABLE_LINE from the zone name alone', () => {
    const draft = inferDraftFromIssueTitle(
      'Soldadura de tuberia en Patio de Combustible y Tuberias B',
      facility,
      [],
      NOW,
    );

    expect(draft.zoneId).toBe('ZONE_B');
    expect(draft.hazards).toEqual(['HOT_WORK']);
    expect(draft.reason).not.toMatch(/mutually PROHIBITED/);
  });

  it('still infers FLAMMABLE_LINE when the word is used for the work, outside the zone name', () => {
    const draft = inferDraftFromIssueTitle(
      'Fuel purge in Patio de Combustible y Tuberias B',
      facility,
      [],
      NOW,
    );

    expect(draft.zoneId).toBe('ZONE_B');
    expect(draft.hazards).toEqual(['FLAMMABLE_LINE']);
  });
});

describe('E14: "Clone as New Permit" proposes a window without a PROHIBITED conflict', () => {
  it('avoids a PROHIBITED window with an existing permit at 16:00-18:00', () => {
    const existing: PermitRecord[] = [
      {
        id: 'P-HOT',
        issueKey: 'EVSG-14',
        title: 'Welding in Zone B',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-07T16:00:00Z',
        endTime: '2026-12-07T18:00:00Z',
        status: 'ISSUED',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
    ];
    const cancelled: PermitRecord = {
      id: 'P-CRANE',
      issueKey: 'EVSG-15',
      title: 'Lifting in Zone D',
      zoneId: 'ZONE_D',
      hazards: ['OVERHEAD_CRANE'],
      startTime: '2026-12-07T16:00:00Z',
      endTime: '2026-12-07T18:00:00Z',
      status: 'CANCELLED',
      completedChecklistIds: [],
    };

    const window = cloneWindowFor(
      cancelled,
      existing,
      ENERGY_PLANT_FACILITY,
      NOW,
      ENERGY_PLANT_FACILITY.defaultBufferMinutes,
    );
    expect(window).not.toBeNull();
    const startMs = Date.parse(window!.startTime);
    expect(startMs).toBeGreaterThanOrEqual(NOW.getTime());

    const candidate: PermitRecord = {
      ...cancelled,
      id: 'P-CLONE',
      issueKey: 'EVSG-15-CLONE',
      startTime: window!.startTime,
      endTime: window!.endTime,
      status: 'PENDING',
    };
    const result = evaluatePermit(candidate, existing, ENERGY_PLANT_FACILITY);
    // The zone-intrinsic crane restriction is not what E14 is about: no pairwise PROHIBITED
    // conflict with the existing EVSG-14 permit may remain.
    const pairwiseWithExisting = result.conflicts.filter(
      (c) => c.conflictingIssueKey === 'EVSG-14' && c.severity === 'PROHIBITED',
    );
    expect(pairwiseWithExisting).toEqual([]);
  });
});

describe('E17: texts in Jira comments and overdue list', () => {
  const issued: PermitRecord = {
    id: 'P-ISS-17',
    issueKey: 'EVSG-17',
    title: 'Hot work Zone B',
    zoneId: 'ZONE_B',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-07T20:30:00Z',
    endTime: '2026-12-07T22:30:00Z',
    status: 'PENDING',
    completedChecklistIds: [],
  };

  it('keeps expired PENDING permits in overduePermits (the panel labels them as never issued)', () => {
    const stale: PermitRecord = {
      ...issued,
      id: 'P-STALE',
      issueKey: 'EVSG-18',
      startTime: '2026-12-07T10:00:00Z',
      endTime: '2026-12-07T12:00:00Z',
    };

    const briefing = generateSiteSafetyBriefing(
      [stale],
      ENERGY_PLANT_FACILITY,
      NOW.toISOString(),
    );

    expect(briefing.overduePermits.map((p) => p.issueKey)).toEqual(['EVSG-18']);
  });

  it('writes the reschedule comment with readable UTC times and without the issuing-authority line', () => {
    const evaluation = evaluatePermit(issued, [], ENERGY_PLANT_FACILITY);
    const doc = buildAuditAdfComment(issued, evaluation, {
      auditEvent: 'RESCHEDULED',
      actorName: 'Ana',
    });
    const text = JSON.stringify(doc);

    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/);
    expect(text).toContain('2026-12-07 20:30');
    expect(text).not.toContain('Recorded by (Issuing / Acting Authority)');
    expect(text).toContain('Rescheduled by: Ana');
  });
});

// N1 regression pair (9 Dec 2026). The discriminator is the permit history (revokedAt), not the
// Jira label: simops-invalidated is also set on permits that were never issued.
describe('N1: REVOKED only for a permit that was really revoked', () => {
  const issue = {
    issueKey: 'X-1',
    projectKey: 'X',
    summary: 't',
    statusName: 'Work in progress',
    statusCategoryKey: 'indeterminate',
    labels: ['simops-invalidated'],
    assigneeDisplayName: null,
  };
  const base = {
    id: 'X-1',
    issueKey: 'X-1',
    title: 't',
    zoneId: 'HALL_A',
    hazards: [],
    startTime: '2026-12-04T20:00:00.000Z',
    endTime: '2026-12-04T23:00:00.000Z',
    status: 'PENDING' as const,
    completedChecklistIds: [],
  };
  const now = new Date('2026-12-09T10:00:00.000Z');

  it('never issued + expired + label: NO_ISSUED_PERMIT, never "revoked"', async () => {
    const { classifyGovernanceWarning } = await import('./governance');
    const { DATA_CENTER_FACILITY, evaluatePermit } = await import('../core');
    const w = classifyGovernanceWarning(base, evaluatePermit(base, [base], DATA_CENTER_FACILITY), issue, now);
    expect(w?.category).toBe('NO_ISSUED_PERMIT');
    expect(w?.message).not.toMatch(/revoked/i);
  });

  it('issued, then revoked (revokedAt), then expired in progress: REVOKED_IN_PROGRESS', async () => {
    const { classifyGovernanceWarning } = await import('./governance');
    const { DATA_CENTER_FACILITY, evaluatePermit } = await import('../core');
    const p = { ...base, revokedAt: '2026-12-04T21:00:00.000Z' };
    const w = classifyGovernanceWarning(p, evaluatePermit(p, [p], DATA_CENTER_FACILITY), issue, now);
    expect(w?.category).toBe('REVOKED_IN_PROGRESS');
  });
});

// The gas-test rejection travels as data (Forge truncates long thrown messages).
describe('recordGasReadingOrReject envelope', () => {
  it('returns { rejected: true, message } with the full validation text', async () => {
    const { recordGasReadingOrReject } = await import('./evidence');
    const { createMemoryStorageAdapter } = await import('./index');
    const res = await recordGasReadingOrReject(
      { issueKey: 'X-9', projectKey: 'X', actorAccountId: 'u1', reading: {} as never },
      { storage: createMemoryStorageAdapter() },
    );
    expect(res).toMatchObject({ rejected: true });
    expect((res as { message: string }).message.length).toBeGreaterThan(10);
  });
});
