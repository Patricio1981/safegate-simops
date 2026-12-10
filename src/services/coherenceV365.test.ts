import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, PermitRecord } from '../core';
import { getSiteSafetyBriefingAction } from '../rovo/actions';
import {
  getPermitCountsAsLive,
} from '../../static/control-room/src/permitVisuals';
import {
  acknowledgeEmergencyStop,
  approveAndIssuePermit,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  JiraSyncAdapter,
  savePermitParameters,
  StorageAdapter,
  triggerEmergencyStop,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import { getEmergencyStopState } from './storage';
import { evaluateWorkflowTransition } from './workflowValidator';

const NOW = new Date('2026-12-04T08:00:00.000Z');
const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

function issued(key: string, zoneId: string, start: string, end: string): PermitRecord {
  return {
    id: key,
    issueKey: key,
    title: `Issued ${key}`,
    zoneId,
    hazards: ['HOT_WORK'],
    startTime: start,
    endTime: end,
    status: 'ISSUED',
    completedChecklistIds: hot,
    supervisorSignOff: true,
    issuedBy: 'Approver B',
  };
}

function adminJira(): JiraSyncAdapter {
  return {
    ...createNoopJiraSyncAdapter(),
    checkProjectPermission: async () => true,
    fetchCurrentUserDisplayName: async () => 'Safety Officer',
  };
}

/** Saves a PENDING draft for ESTOP-9 (Hall A, future window) ready to be issued. */
async function seedPendingDraft(deps: { storage: StorageAdapter; jira: JiraSyncAdapter; now: () => Date }) {
  await savePermitParameters(
    {
      issueKey: 'ESTOP-9',
      projectKey: 'ESTOP',
      zoneId: 'DC_ROOF_CHILLER',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-04T16:00:00.000Z',
      endTime: '2026-12-04T18:00:00.000Z',
      team: 'Crew',
      completedChecklistIds: hot,
      actorAccountId: 'req-1',
    },
    deps,
  );
}

describe('v3.6.5 Emergency Stop is an end-to-end brake', () => {
  it('persists the active flag BEFORE revoking, so a mid-loop failure still leaves the stop active', async () => {
    const mem = evidenceReadyStorage(createMemoryStorageAdapter());
    let writesAfterFlag = 0;
    const storage: StorageAdapter = {
      ...mem,
      async set(key, value) {
        // Simulate a Forge timeout / write failure while revoking the second permit.
        if (key.includes('ESTOP-2')) {
          throw new Error('simulated KVS failure while revoking ESTOP-2');
        }
        writesAfterFlag += 1;
        return mem.set(key, value);
      },
    };
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await mem.set('seed', 1);
    await upsertProjectPermit('ESTOP', issued('ESTOP-1', 'DC_HALL_A', '2026-12-04T07:00:00.000Z', '2026-12-04T10:00:00.000Z'), mem);
    await upsertProjectPermit('ESTOP', issued('ESTOP-2', 'DC_ROOF_CHILLER', '2026-12-04T07:00:00.000Z', '2026-12-04T10:00:00.000Z'), mem);

    await expect(
      triggerEmergencyStop({ projectKey: 'ESTOP', reason: 'Gas alarm', actorAccountId: 'u-admin' }, deps),
    ).rejects.toThrow(/simulated KVS failure/);

    const state = await getEmergencyStopState('ESTOP', mem);
    expect(state?.active).toBe(true);
    expect(writesAfterFlag).toBeGreaterThan(0);
  });

  it('blocks issuing a new permit while the stop is active, and allows it again after acknowledge', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await seedPendingDraft(deps);
    await triggerEmergencyStop({ projectKey: 'ESTOP', reason: 'H2S alarm', actorAccountId: 'u-admin' }, deps);

    const blocked = await approveAndIssuePermit(
      { issueKey: 'ESTOP-9', projectKey: 'ESTOP', completedChecklistIds: hot, actorAccountId: 'sup-2' },
      deps,
    );
    expect(blocked.approved).toBe(false);
    expect(blocked.permit?.status).toBe('PENDING');
    expect(blocked.evaluation?.blockReasons.join(' ')).toMatch(/Emergency Stop/i);

    await acknowledgeEmergencyStop(
      { projectKey: 'ESTOP', actorAccountId: 'u-admin', allClearNote: 'Area checked, all clear' },
      deps,
    );
    const resumed = await approveAndIssuePermit(
      { issueKey: 'ESTOP-9', projectKey: 'ESTOP', completedChecklistIds: hot, actorAccountId: 'sup-2' },
      deps,
    );
    expect(resumed.approved).toBe(true);
    expect(resumed.permit?.status).toBe('ISSUED');
  });

  it('the issue panel state exposes the active stop so the panel can show a banner', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await seedPendingDraft(deps);
    const before = await getIssuePermitState({ issueKey: 'ESTOP-9', projectKey: 'ESTOP' }, deps);
    expect(before.emergencyStop ?? null).toBeNull();

    await triggerEmergencyStop({ projectKey: 'ESTOP', reason: 'Evacuation drill', actorAccountId: 'u-admin' }, deps);
    const during = await getIssuePermitState({ issueKey: 'ESTOP-9', projectKey: 'ESTOP' }, deps);
    expect(during.emergencyStop?.active).toBe(true);
    expect(during.emergencyStop?.reason).toBe('Evacuation drill');
  });

  it('the workflow validator refuses transitions while the stop is active', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await seedPendingDraft(deps);
    // A permit that somehow is ISSUED (for example restored from a backup) must still be held.
    await upsertProjectPermit('ESTOP', issued('ESTOP-9', 'DC_ROOF_CHILLER', '2026-12-04T08:30:00.000Z', '2026-12-04T10:00:00.000Z'), storage);
    const ok = await evaluateWorkflowTransition({ issue: { key: 'ESTOP-9' } }, deps);
    expect(ok.result).toBe(true);

    await storage.set('project:ESTOP:emergency_stop', {
      active: true,
      reason: 'Fire alarm',
      triggeredAt: NOW.toISOString(),
      triggeredByDisplayName: 'Safety Officer',
      revokedIssueKeys: [],
    });
    const held = await evaluateWorkflowTransition({ issue: { key: 'ESTOP-9' } }, deps);
    expect(held.result).toBe(false);
    expect(held.errorMessage).toMatch(/Emergency Stop/i);
  });
});

describe('v3.6.5 MCP site briefing lists the schedule and the stop', () => {
  it('returns scheduledPermits (live, visible, not cancelled/expired) and emergencyStop', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await upsertProjectPermit('ESTOP', issued('ESTOP-1', 'DC_HALL_A', '2026-12-04T07:00:00.000Z', '2026-12-04T10:00:00.000Z'), storage);
    await upsertProjectPermit('ESTOP', issued('ESTOP-2', 'DC_ROOF_CHILLER', '2026-12-04T12:00:00.000Z', '2026-12-04T14:00:00.000Z'), storage);
    await upsertProjectPermit('ESTOP', issued('ESTOP-3', 'DC_UPS_ROOM', '2026-12-04T01:00:00.000Z', '2026-12-04T03:00:00.000Z'), storage);

    const briefing = await getSiteSafetyBriefingAction({ projectKey: 'ESTOP' }, deps);
    expect(briefing.ok).toBe(true);
    const keys = (briefing.scheduledPermits ?? []).map((p: { issueKey: string }) => p.issueKey);
    expect(keys).toEqual(['ESTOP-1', 'ESTOP-2']); // ESTOP-3 already ended; ordered by start
    expect(briefing.scheduledPermits?.[0]).toMatchObject({
      zoneId: 'DC_HALL_A',
      hazards: ['HOT_WORK'],
      status: 'ISSUED',
    });
    expect(briefing.emergencyStop ?? null).toBeNull();

    await triggerEmergencyStop({ projectKey: 'ESTOP', reason: 'Gas alarm', actorAccountId: 'u-admin' }, deps);
    const during = await getSiteSafetyBriefingAction({ projectKey: 'ESTOP' }, deps);
    expect(during.emergencyStop?.active).toBe(true);
    expect(during.emergencyStop?.reason).toBe('Gas alarm');
  });
});

describe('v3.6.5 every use of the single-user admin override is audited', () => {
  it('writes a SELF_APPROVAL_OVERRIDE_USED entry to config_audit with the issue key', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    await updateFacilityConfig(
      {
        projectKey: 'ESTOP',
        presetId: 'DATA_CENTER',
        allowSingleUserAdminOverride: true,
        overrideReason: 'Single-person night shift',
        actorAccountId: 'u-admin',
      },
      deps,
    );
    await savePermitParameters(
      {
        issueKey: 'ESTOP-9',
        projectKey: 'ESTOP',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T16:00:00.000Z',
        endTime: '2026-12-04T18:00:00.000Z',
        team: 'Crew',
        completedChecklistIds: hot,
        actorAccountId: 'u-admin',
      },
      deps,
    );
    const result = await approveAndIssuePermit(
      { issueKey: 'ESTOP-9', projectKey: 'ESTOP', completedChecklistIds: hot, actorAccountId: 'u-admin' },
      deps,
    );
    expect(result.approved).toBe(true);

    const room = await getControlRoomState({ projectKey: 'ESTOP' }, deps);
    const entry = room.configAudit?.find((e) => e.eventType === 'SELF_APPROVAL_OVERRIDE_USED');
    expect(entry).toBeDefined();
    expect(entry?.overrideReason).toContain('ESTOP-9');
  });
});

describe('v3.6.5 Control Room counts only live permits (map/matrix vs KPI coherence)', () => {
  const nowMs = NOW.getTime();
  const base = issued('P-1', 'DC_HALL_A', '2026-12-04T05:00:00.000Z', '2026-12-04T07:00:00.000Z');

  it('treats an ISSUED permit past its end as not live', () => {
    expect(getPermitCountsAsLive(base, nowMs)).toBe(false);
  });
  it('treats a PENDING permit past its end as not live', () => {
    expect(getPermitCountsAsLive({ ...base, status: 'PENDING' }, nowMs)).toBe(false);
  });
  it('keeps current and future permits live', () => {
    expect(getPermitCountsAsLive({ ...base, endTime: '2026-12-04T09:00:00.000Z' }, nowMs)).toBe(true);
    expect(getPermitCountsAsLive({ ...base, startTime: '2026-12-04T12:00:00.000Z', endTime: '2026-12-04T13:00:00.000Z' }, nowMs)).toBe(true);
  });
  it('never counts cancelled or expired permits', () => {
    const future = { ...base, endTime: '2026-12-04T23:00:00.000Z' };
    expect(getPermitCountsAsLive({ ...future, status: 'CANCELLED' }, nowMs)).toBe(false);
    expect(getPermitCountsAsLive({ ...future, status: 'EXPIRED' }, nowMs)).toBe(false);
  });
});

describe('v3.6.5 Control Room evaluations ignore permits whose window already ended', () => {
  it('a live permit is not conflicted by an overdue neighbour, so evaluations agree with the KPIs', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    // Overdue ISSUED hot work in Hall A (ended 2 h ago) and a live hot work in adjacent Hall B.
    await upsertProjectPermit('ESTOP', issued('ESTOP-1', 'DC_HALL_A', '2026-12-04T03:00:00.000Z', '2026-12-04T06:00:00.000Z'), storage);
    await upsertProjectPermit('ESTOP', { ...issued('ESTOP-2', 'DC_HALL_B', '2026-12-04T07:30:00.000Z', '2026-12-04T10:00:00.000Z'), status: 'PENDING' }, storage);

    const room = await getControlRoomState({ projectKey: 'ESTOP' }, deps);
    expect(room.kpis.prohibitedCollisions).toBe(0);
    expect(room.kpis.restrictedGates).toBe(0);
    const liveEval = room.evaluations['ESTOP-2'];
    expect(liveEval.conflicts.some((c) => c.conflictingIssueKey === 'ESTOP-1')).toBe(false);
  });
});

describe('v3.6.5 (AUD-10) post-work buffer tail still counts in Control Room evaluations', () => {
  it('keeps a just-ended permit in the evaluation pool for the safety buffer, like the issue panel', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: adminJira(), now: () => NOW };
    // ESTOP-1 ended 10 min ago in Hall A; default buffer is 30 min, so Hall A is still hot.
    await upsertProjectPermit('ESTOP', issued('ESTOP-1', 'DC_HALL_A', '2026-12-04T05:00:00.000Z', '2026-12-04T07:50:00.000Z'), storage);
    await upsertProjectPermit('ESTOP', { ...issued('ESTOP-2', 'DC_HALL_A', '2026-12-04T08:05:00.000Z', '2026-12-04T10:00:00.000Z'), status: 'PENDING' }, storage);

    const room = await getControlRoomState({ projectKey: 'ESTOP' }, deps);
    const panel = await getIssuePermitState({ issueKey: 'ESTOP-2', projectKey: 'ESTOP' }, deps);
    expect(panel.evaluation?.simopsStatus).not.toBe('CLEAR');
    expect(room.evaluations['ESTOP-2'].simopsStatus).toBe(panel.evaluation?.simopsStatus);
  });
});
