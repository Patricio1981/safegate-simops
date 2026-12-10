import { describe, expect, it } from 'vitest';
import { DATA_CENTER_FACILITY, getRequiredChecklist, PermitRecord } from '../core';
import { diffRemovedIntrinsicRestrictions } from '../core/facilityValidation';
import { buildGasReadingTakenAt, latestReadingsFirst } from '../frontend/gasReadingForm';
import { buildBaseScope } from '../frontend/savePayload';
import { buildUtcWindow, splitIsoToDateAndTime } from '../frontend/timeUtils';
import { buildSavePermitInput } from '../resolvers';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  JiraSyncAdapter,
  listProjectPermits,
  savePermitParameters,
  upsertProjectPermit,
} from './index';

// E2E review, 7 Dec 2026 (handoff/E2E-2026-12-07.md), findings E1, E5, E6, E7.

const T0 = new Date('2026-12-07T15:00:00.000Z');
const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

function makeDeps() {
  const storage = createMemoryStorageAdapter();
  const jira: JiraSyncAdapter = {
    ...createNoopJiraSyncAdapter(),
    checkProjectPermission: async () => true,
    fetchIssue: async (issueKey) => ({
      issueKey,
      projectKey: 'E2E',
      summary: 'Hot work',
      statusName: 'Open',
      statusCategoryKey: 'new',
      labels: [],
      assigneeDisplayName: null,
    }),
  };
  return { storage, jira, now: () => T0 };
}

const original: PermitRecord = {
  id: 'E2E-1',
  issueKey: 'E2E-1',
  title: 'Hot work',
  zoneId: 'DC_HALL_B',
  hazards: ['HOT_WORK'],
  startTime: '2026-12-07T16:00:00.000Z',
  endTime: '2026-12-07T18:00:00.000Z',
  status: 'PENDING',
  completedChecklistIds: hot,
  supervisorSignOff: true,
  supervisorName: 'Ana Supervisor',
  isolationReference: 'LB-7',
};

const originalScope = {
  zoneId: original.zoneId,
  hazards: original.hazards,
  startTime: original.startTime,
  endTime: original.endTime,
};

describe('v3.8.2 E1: a stale second save cannot restore checks cleared by a scope change', () => {
  const staleClientFields = {
    completedChecklistIds: hot,
    supervisorSignOff: true,
    supervisorName: 'Ana Supervisor',
    isolationReference: 'LB-7',
    baseScope: originalScope,
  };
  const newScope = {
    issueKey: 'E2E-1',
    projectKey: 'E2E',
    zoneId: 'DC_HALL_A',
    hazards: original.hazards,
    startTime: original.startTime,
    endTime: original.endTime,
    actorAccountId: 'u1',
  };

  it('double click: the second save, sent with the pre-change checks, keeps them cleared', async () => {
    const deps = makeDeps();
    await upsertProjectPermit('E2E', original, deps.storage);
    const first = await savePermitParameters({ ...newScope, ...staleClientFields }, deps);
    expect(first.permit?.completedChecklistIds).toEqual([]);
    const second = await savePermitParameters({ ...newScope, ...staleClientFields }, deps);
    expect(second.permit?.completedChecklistIds).toEqual([]);
    expect(second.permit?.supervisorSignOff).toBe(false);
    expect(second.permit?.supervisorName).toBeUndefined();
    expect(second.permit?.isolationReference).toBeUndefined();
  });

  it('the panel sends the scope it is showing', () => {
    expect(buildBaseScope(original)).toEqual(originalScope);
    expect(buildBaseScope(null)).toBeUndefined();
  });

  it('the resolver passes the panel scope through and drops a malformed one', () => {
    const ctx = { accountId: 'u1', extension: { issue: { key: 'E2E-1' }, project: { key: 'E2E' } } };
    const base = { zoneId: 'DC_HALL_A', hazards: ['HOT_WORK'], startTime: original.startTime, endTime: original.endTime };
    expect(buildSavePermitInput({ payload: { ...base, baseScope: originalScope }, context: ctx }).baseScope).toEqual(originalScope);
    expect(buildSavePermitInput({ payload: { ...base, baseScope: { zoneId: 1 } }, context: ctx }).baseScope).toBeUndefined();
    expect(buildSavePermitInput({ payload: base, context: ctx }).baseScope).toBeUndefined();
  });

  it('a save from an up-to-date panel still records the client checks', async () => {
    const deps = makeDeps();
    await upsertProjectPermit('E2E', { ...original, completedChecklistIds: [], supervisorSignOff: false }, deps.storage);
    const saved = await savePermitParameters(
      {
        ...newScope,
        zoneId: original.zoneId,
        completedChecklistIds: [hot[1]], // not the gas item: that one needs a recorded test (v3.8.3 E13)
        supervisorSignOff: true,
        supervisorName: 'Ana Supervisor',
        baseScope: originalScope,
      },
      deps,
    );
    expect(saved.permit?.completedChecklistIds).toEqual([hot[1]]);
    // v3.9.0 (F-08): a supervisor sign-off sent by the panel is ignored; only the supervisor's
    // own sign-off in their Jira session sets it.
    expect(saved.permit?.supervisorSignOff).toBe(false);
  });
});

describe('v3.8.2 E6: a malformed or empty window is never stored', () => {
  it('rejects an end time with no clock part', async () => {
    const deps = makeDeps();
    await expect(
      savePermitParameters(
        {
          issueKey: 'E2E-1',
          projectKey: 'E2E',
          zoneId: 'DC_HALL_B',
          hazards: ['HOT_WORK'],
          startTime: '2026-12-07T16:00:00.000Z',
          endTime: '2026-12-07T:00.000Z',
          actorAccountId: 'u1',
        },
        deps,
      ),
    ).rejects.toThrow(/start and end time/i);
    expect(await listProjectPermits('E2E', deps.storage)).toHaveLength(0);
  });

  it('rejects an end time that is not after the start', async () => {
    const deps = makeDeps();
    await expect(
      savePermitParameters(
        {
          issueKey: 'E2E-1',
          projectKey: 'E2E',
          zoneId: 'DC_HALL_B',
          hazards: ['HOT_WORK'],
          startTime: '2026-12-07T16:00:00.000Z',
          endTime: '2026-12-07T15:00:00.000Z',
          actorAccountId: 'u1',
        },
        deps,
      ),
    ).rejects.toThrow(/after the start/i);
  });

  it('the editor does not invent 10:00 for a stored malformed time', () => {
    expect(splitIsoToDateAndTime('2026-12-07T:00.000Z')).toEqual({ date: '2026-12-07', time: '' });
    expect(splitIsoToDateAndTime('2026-12-07T16:30:00.000Z')).toEqual({ date: '2026-12-07', time: '16:30' });
  });

  it('the editor flags an empty end time as invalid', () => {
    expect(buildUtcWindow('2026-12-07', '16:00', '').valid).toBe(false);
    expect(buildUtcWindow('2026-12-07', '', '18:00').valid).toBe(false);
    expect(buildUtcWindow('', '16:00', '18:00').valid).toBe(false);
    expect(buildUtcWindow('2026-12-07', '16:00', '18:00').valid).toBe(true);
  });
});

describe('v3.8.2 E5: deleting a zone counts as removing its intrinsic restrictions', () => {
  it('lists the restrictions of a deleted zone', () => {
    const withoutUps = {
      ...DATA_CENTER_FACILITY,
      id: 'CUSTOM',
      zones: DATA_CENTER_FACILITY.zones.filter((z) => z.id !== 'DC_UPS_ROOM'),
    };
    const removed = diffRemovedIntrinsicRestrictions(DATA_CENTER_FACILITY, withoutUps);
    expect(removed.map((r) => `${r.zoneId}:${r.hazard}`).sort()).toEqual([
      'DC_UPS_ROOM:FLAMMABLE_LINE',
      'DC_UPS_ROOM:HOT_WORK',
    ]);
    expect(removed.every((r) => r.zoneDeleted)).toBe(true);
  });

  it('a first custom layout sharing no zone with the preset is not a deletion; editing a CUSTOM one is', () => {
    const fresh = { zones: [{ id: 'WING_A', intrinsicRestrictions: [] }] };
    expect(diffRemovedIntrinsicRestrictions(DATA_CENTER_FACILITY, fresh)).toEqual([]);
    expect(
      diffRemovedIntrinsicRestrictions(DATA_CENTER_FACILITY, fresh, { previousIsCustom: true }).length,
    ).toBeGreaterThan(0);
  });

  it('deleting a zone with no restrictions needs no confirmation', () => {
    const bare = DATA_CENTER_FACILITY.zones.find((z) => (z.intrinsicRestrictions ?? []).length === 0);
    expect(bare).toBeDefined();
    const next = {
      ...DATA_CENTER_FACILITY,
      zones: DATA_CENTER_FACILITY.zones.filter((z) => z.id !== bare!.id),
    };
    expect(diffRemovedIntrinsicRestrictions(DATA_CENTER_FACILITY, next)).toEqual([]);
  });
});

describe('v3.8.2 E7: atmospheric test time and "Latest"', () => {
  const now = new Date('2026-12-07T15:48:00.000Z');

  it('a time later today is not silently moved to yesterday (server then rejects it as future)', () => {
    expect(buildGasReadingTakenAt('23:30', now)).toBe('2026-12-07T23:30:00.000Z');
  });

  it('just after midnight UTC, a late-evening time still means yesterday', () => {
    expect(buildGasReadingTakenAt('23:50', new Date('2026-12-08T00:10:00.000Z'))).toBe(
      '2026-12-07T23:50:00.000Z',
    );
  });

  it('a past time today stays today', () => {
    expect(buildGasReadingTakenAt('15:40', now)).toBe('2026-12-07T15:40:00.000Z');
  });

  it('readings are listed by test time, newest first, whatever the entry order', () => {
    const r = (id: string, takenAt: string) => ({
      id,
      takenAt,
      recordedAt: takenAt,
      o2Pct: 20.9,
      lelPct: 0,
      h2sPpm: 0,
      coPpm: 0,
      detectorId: 'D',
      testerName: 'T',
    });
    const list = latestReadingsFirst(
      [r('a', '2026-12-07T15:47:00.000Z'), r('b', '2026-12-06T23:30:00.000Z'), r('c', '2026-12-07T10:00:00.000Z')],
      5,
    );
    expect(list.map((x) => x.id)).toEqual(['a', 'c', 'b']);
    expect(latestReadingsFirst([], 5)).toEqual([]);
  });
});
