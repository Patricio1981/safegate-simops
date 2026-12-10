import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, PermitRecord } from '../core';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  JiraSyncAdapter,
  savePermitParameters,
  triggerEmergencyStop,
  upsertProjectPermit,
} from './index';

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

async function seed() {
  const storage = createMemoryStorageAdapter();
  const jira: JiraSyncAdapter = {
    ...createNoopJiraSyncAdapter(),
    checkProjectPermission: async () => true,
    fetchCurrentUserDisplayName: async () => 'Safety Officer',
    fetchIssuesStatusMap: async (keys) =>
      Object.fromEntries(
        keys.map((k) => [k, { statusName: 'In Progress', statusCategoryKey: 'indeterminate' }]),
      ),
    fetchIssuesVisibilityAndStatus: undefined,
  };
  const deps = { storage, jira, now: () => NOW };
  // One permit inside its window, one future, one whose window already ended but still ISSUED.
  await upsertProjectPermit('ESTOP', issued('ESTOP-1', 'DC_HALL_A', '2026-12-04T07:00:00.000Z', '2026-12-04T10:00:00.000Z'), storage);
  await upsertProjectPermit('ESTOP', issued('ESTOP-2', 'DC_HALL_B', '2026-12-04T12:00:00.000Z', '2026-12-04T14:00:00.000Z'), storage);
  await upsertProjectPermit('ESTOP', issued('ESTOP-3', 'DC_UPS_ROOM', '2026-12-04T02:00:00.000Z', '2026-12-04T06:00:00.000Z'), storage);
  return deps;
}

describe('v3.6.3 Emergency Stop honesty', () => {
  it('the confirmation preview counts exactly the permits that will be revoked', async () => {
    const deps = await seed();
    const before = await getControlRoomState({ projectKey: 'ESTOP' }, deps);
    const result = await triggerEmergencyStop(
      { projectKey: 'ESTOP', reason: 'Gas alarm', actorAccountId: 'u-admin' },
      deps,
    );
    expect(before.emergencyStopPreview.issuedTotal).toBe(result.revokedIssueKeys.length);
    expect(before.emergencyStopPreview.issuedTotal).toBe(3);
    expect(before.emergencyStopPreview.issuedPastWindowEnd).toBe(1);
  });

  it('a permit revoked while its ticket is In Progress is flagged REVOKED_IN_PROGRESS in the Control Room', async () => {
    const deps = await seed();
    const result = await triggerEmergencyStop(
      { projectKey: 'ESTOP', reason: 'Gas alarm', actorAccountId: 'u-admin' },
      deps,
    );
    const revoked = result.controlRoom.permits.find((p) => p.issueKey === 'ESTOP-1');
    expect(revoked?.revokedAt).toBe(NOW.toISOString());
    const alert = result.controlRoom.governanceAlerts.find((a) => a.issueKey === 'ESTOP-1');
    expect(alert?.category).toBe('REVOKED_IN_PROGRESS');
  });

  it('a never-issued PENDING permit In Progress stays NO_ISSUED_PERMIT', async () => {
    const deps = await seed();
    await upsertProjectPermit(
      'ESTOP',
      { ...issued('ESTOP-4', 'DC_HALL_A', '2026-12-04T12:00:00.000Z', '2026-12-04T14:00:00.000Z'), hazards: ['ELECTRICAL_LOTO'], status: 'PENDING', completedChecklistIds: [], issuedBy: undefined },
      deps.storage,
    );
    const state = await getControlRoomState({ projectKey: 'ESTOP' }, deps);
    expect(state.governanceAlerts.find((a) => a.issueKey === 'ESTOP-4')?.category).toBe('NO_ISSUED_PERMIT');
  });

  it('a CANCELLED permit reopened as a new permit drops the old revokedAt', async () => {
    const deps = await seed();
    await upsertProjectPermit(
      'ESTOP',
      {
        ...issued('ESTOP-5', 'DC_HALL_A', '2026-12-04T12:00:00.000Z', '2026-12-04T14:00:00.000Z'),
        status: 'CANCELLED',
        issuedBy: undefined,
        revokedAt: '2026-12-04T07:00:00.000Z',
        // v3.9.0: cancelled before its window opened, so no fire watch blocks the reuse.
        closeReason: 'REVOKED',
        closedAt: '2026-12-04T07:30:00.000Z',
      },
      deps.storage,
    );
    const saved = await savePermitParameters(
      {
        issueKey: 'ESTOP-5',
        projectKey: 'ESTOP',
        zoneId: 'DC_HALL_A',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T12:00:00.000Z',
        endTime: '2026-12-04T14:00:00.000Z',
        team: '',
        actorAccountId: 'req-1',
      },
      deps,
    );
    expect(saved.permit?.status).toBe('PENDING');
    expect(saved.permit?.revokedAt).toBeUndefined();
  });
});

describe('v3.6.4 revoked-while-in-progress wording', () => {
  it('tells the user the permit was revoked and to halt work, not to "issue the permit"', async () => {
    const deps = await seed();
    const result = await triggerEmergencyStop(
      { projectKey: 'ESTOP', reason: 'Gas alarm', actorAccountId: 'u-admin' },
      deps,
    );
    const alert = result.controlRoom.governanceAlerts.find((a) => a.issueKey === 'ESTOP-1');
    expect(alert?.category).toBe('REVOKED_IN_PROGRESS');
    expect(alert?.message).toMatch(/revoked/i);
    expect(alert?.message).toMatch(/halt work/i);
    expect(alert?.message).not.toMatch(/before SafeGate Permit-to-Work authorization/);
  });
});
