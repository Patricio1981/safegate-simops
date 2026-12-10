import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, type PermitRecord } from '../core';
import {
  createMemoryStorageAdapter,
  saveProjectSettings,
  upsertProjectPermit,
  type StorageAdapter,
} from './storage';
import { evaluateWorkflowTransition } from './workflowValidator';

function makePermit(overrides: Partial<PermitRecord> = {}): PermitRecord {
  const issueKey = overrides.issueKey ?? 'WF-1';
  const hazards = overrides.hazards ?? ['HOT_WORK'];
  return {
    id: overrides.id ?? issueKey,
    issueKey,
    title: overrides.title ?? 'Hot work in Hall A',
    zoneId: overrides.zoneId ?? 'DC_HALL_A',
    hazards,
    startTime: overrides.startTime ?? '2026-12-03T10:00:00.000Z',
    endTime: overrides.endTime ?? '2026-12-03T14:00:00.000Z',
    status: overrides.status ?? 'ISSUED',
    completedChecklistIds:
      overrides.completedChecklistIds ?? getRequiredChecklist(hazards).map((c) => c.id),
    supervisorSignOff: overrides.supervisorSignOff ?? false,
    supervisorName: overrides.supervisorName,
    supervisorAccountId: overrides.supervisorAccountId,
    mitigationNotes: overrides.mitigationNotes,
    // v3.9.0: the start gate re-checks the evidence, so a valid permit carries a recent test
    // (10 min before the validator clock) and an isolation reference.
    gasReadings: overrides.gasReadings ?? [
      {
        id: 'g1',
        takenAt: '2026-12-03T10:50:00.000Z',
        recordedAt: '2026-12-03T10:50:00.000Z',
        o2Pct: 20.9,
        lelPct: 0,
        h2sPpm: 0,
        coPpm: 0,
        detectorId: 'D1',
        testerName: 'JP',
      },
    ],
    isolationReference: overrides.isolationReference ?? 'LB-1',
  };
}

describe('workflowValidator — server-side Jira transition gate', () => {
  const now = () => new Date('2026-12-03T11:00:00.000Z');

  it('v3.9.0 (F-04): blocks a ticket with no permit unless the project turned the requirement off', async () => {
    const storage = createMemoryStorageAdapter();
    const blocked = await evaluateWorkflowTransition({ issue: { key: 'WF-99' } }, { storage, now });
    expect(blocked.result).toBe(false);
    await saveProjectSettings('WF', 'DATA_CENTER', 30, storage, { permitRequired: false });
    const res = await evaluateWorkflowTransition({ issue: { key: 'WF-99' } }, { storage, now });
    expect(res).toEqual({ result: true });
  });

  it('blocks when issue key is missing or malformed', async () => {
    const storage = createMemoryStorageAdapter();
    const missing = await evaluateWorkflowTransition({}, { storage, now });
    expect(missing.result).toBe(false);
    expect(missing.errorMessage).toMatch(/valid Jira issue key/i);

    const malformed = await evaluateWorkflowTransition(
      { issue: { key: 'NOT_A_KEY' } },
      { storage, now },
    );
    expect(malformed.result).toBe(false);
  });

  it('blocks transitions when the permit status is PENDING', async () => {
    const storage = createMemoryStorageAdapter();
    await upsertProjectPermit('WF', makePermit({ issueKey: 'WF-1', status: 'PENDING' }), storage);

    const res = await evaluateWorkflowTransition({ issue: { key: 'WF-1' } }, { storage, now });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/PENDING/);
  });

  it('blocks transitions when an ISSUED permit has expired in UTC', async () => {
    const storage = createMemoryStorageAdapter();
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-2',
        status: 'ISSUED',
        startTime: '2026-12-03T06:00:00.000Z',
        endTime: '2026-12-03T10:00:00.000Z',
      }),
      storage,
    );

    const res = await evaluateWorkflowTransition({ issue: { key: 'WF-2' } }, { storage, now });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/expired/i);
  });

  it('blocks transitions when an ISSUED permit has a live PROHIBITED SIMOPS collision', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('WF', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-3',
        zoneId: 'DC_GEN_YARD',
        hazards: ['HOT_WORK'],
        status: 'ISSUED',
      }),
      storage,
    );
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-4',
        zoneId: 'DC_GEN_YARD',
        hazards: ['FLAMMABLE_LINE'],
        status: 'ISSUED',
      }),
      storage,
    );

    const res = await evaluateWorkflowTransition({ issue: { key: 'WF-3' } }, { storage, now });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/PROHIBITED/i);
  });

  it('blocks transitions when an ISSUED RESTRICTED permit lacks an authenticated Shift Supervisor', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('WF', 'DATA_CENTER', 30, storage);
    // Adjacent HOT_WORK in DC_HALL_A and CONFINED_SPACE in DC_HALL_B produces RESTRICTED
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-5',
        zoneId: 'DC_HALL_A',
        hazards: ['HOT_WORK'],
        status: 'ISSUED',
        supervisorSignOff: true,
        supervisorName: '   ',
        mitigationNotes: 'Continuous gas monitoring and fire watch barrier in place.',
      }),
      storage,
    );
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-6',
        zoneId: 'DC_HALL_B',
        hazards: ['CONFINED_SPACE'],
        status: 'ISSUED',
        supervisorSignOff: true,
        supervisorName: 'M. Vance',
        supervisorAccountId: 'u-vance',
        mitigationNotes: 'Continuous gas monitoring and fire watch barrier in place.',
      }),
      storage,
    );

    const blocked = await evaluateWorkflowTransition({ issue: { key: 'WF-5' } }, { storage, now });
    expect(blocked.result).toBe(false);
    expect(blocked.errorMessage).toMatch(/Shift Supervisor/i);

    const allowed = await evaluateWorkflowTransition({ issue: { key: 'WF-6' } }, { storage, now });
    expect(allowed).toEqual({ result: true });
  });

  it('passes transitions for a valid, non-expired ISSUED CLEAR permit', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('WF', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit(
      'WF',
      makePermit({
        issueKey: 'WF-7',
        zoneId: 'DC_HALL_A',
        hazards: ['HOT_WORK'],
        status: 'ISSUED',
      }),
      storage,
    );

    const res = await evaluateWorkflowTransition({ issue: { key: 'WF-7' } }, { storage, now });
    expect(res).toEqual({ result: true });
  });

  it('fails closed when Forge storage throws an error', async () => {
    const failingStorage: StorageAdapter = {
      async get() {
        throw new Error('KVS timeout');
      },
      async set() {
        throw new Error('KVS timeout');
      },
      async delete() {
        throw new Error('KVS timeout');
      },
      async listByPrefix() {
        throw new Error('KVS timeout');
      },
    };

    const res = await evaluateWorkflowTransition(
      { issue: { key: 'WF-8' } },
      { storage: failingStorage, now },
    );
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/fail-closed/i);
    expect(res.errorMessage).toMatch(/KVS timeout/);
  });
});
