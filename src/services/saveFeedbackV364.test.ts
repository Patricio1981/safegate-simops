import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import { getRequiredChecklist } from '../core';
import {
  approveAndIssuePermit,
  applySafeWindow,
  cancelPermit,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getIssuePermitState,
  JiraSyncAdapter,
  savePermitParameters,
  upsertProjectPermit,
} from './index';

const T0 = new Date('2026-12-04T08:00:00.000Z');
const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

function makeDeps(now: () => Date) {
  const storage = evidenceReadyStorage(createMemoryStorageAdapter());
  const jira: JiraSyncAdapter = {
    ...createNoopJiraSyncAdapter(),
    checkProjectPermission: async () => true,
    fetchIssue: async (issueKey) => ({
      issueKey,
      projectKey: 'FB',
      summary: 'Hot work',
      statusName: 'Open',
      statusCategoryKey: 'new',
      labels: [],
      assigneeDisplayName: null,
    }),
  };
  return { storage, jira, now };
}

describe('v3.6.4 save feedback survives the Jira panel refresh', () => {
  it('reports the checklist reset right after a scope edit, for 60 s only', async () => {
    let current = T0;
    const deps = makeDeps(() => current);
    await upsertProjectPermit(
      'FB',
      {
        id: 'FB-1',
        issueKey: 'FB-1',
        title: 'Hot work',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T12:00:00.000Z',
        endTime: '2026-12-04T14:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: hot,
      },
      deps.storage,
    );
    await savePermitParameters(
      {
        issueKey: 'FB-1',
        projectKey: 'FB',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T13:00:00.000Z',
        endTime: '2026-12-04T15:00:00.000Z',
        team: '',
        actorAccountId: 'u1',
      },
      deps,
    );

    current = new Date(T0.getTime() + 20_000);
    const fresh = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(fresh.recentSave?.checklistResetNotice).toMatch(/Checklist reset/);

    current = new Date(T0.getTime() + 5 * 60_000);
    const stale = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(stale.recentSave).toBeUndefined();
  });
});

describe('v3.6.4 stale save banner is dropped when the permit moves on (AUD-07)', () => {
  async function savedPermit(now: () => Date) {
    const deps = makeDeps(now);
    await savePermitParameters(
      {
        issueKey: 'FB-1',
        projectKey: 'FB',
        title: 'Hot work',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T12:00:00.000Z',
        endTime: '2026-12-04T14:00:00.000Z',
        team: '',
        actorAccountId: 'u1',
      },
      deps,
    );
    return deps;
  }

  it('shows the banner while the permit is PENDING right after saving', async () => {
    const deps = await savedPermit(() => T0);
    const state = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(state.recentSave).toBeDefined();
  });

  it('drops it after issuing within 60 s', async () => {
    const deps = await savedPermit(() => T0);
    const issued = await approveAndIssuePermit(
      {
        issueKey: 'FB-1',
        projectKey: 'FB',
        completedChecklistIds: hot,
        actorName: 'Approver B',
        actorAccountId: 'u2',
      },
      deps,
    );
    expect(issued.approved).toBe(true);
    const reloaded = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(reloaded.permit?.status).toBe('ISSUED');
    expect(reloaded.recentSave).toBeUndefined();
    expect(reloaded.permit?.lastSavedAt).toBeUndefined();
  });

  it('drops it after cancelling within 60 s', async () => {
    const deps = await savedPermit(() => T0);
    await cancelPermit(
      { issueKey: 'FB-1', projectKey: 'FB', actorName: 'Approver B', actorAccountId: 'u2' },
      deps,
    );
    const reloaded = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(reloaded.permit?.status).toBe('CANCELLED');
    expect(reloaded.recentSave).toBeUndefined();
  });

  it('drops it after applying a safe window within 60 s', async () => {
    const deps = await savedPermit(() => T0);
    await applySafeWindow(
      {
        issueKey: 'FB-1',
        projectKey: 'FB',
        startTime: '2026-12-04T16:00:00.000Z',
        endTime: '2026-12-04T18:00:00.000Z',
        actorName: 'Approver B',
        actorAccountId: 'u2',
      },
      deps,
    );
    const reloaded = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(reloaded.recentSave).toBeUndefined();
  });

  it('never reports a save on a non-PENDING permit even if a stale timestamp survives', async () => {
    const deps = await savedPermit(() => T0);
    const key = await upsertProjectPermit(
      'FB',
      {
        id: 'FB-1',
        issueKey: 'FB-1',
        title: 'Hot work',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-04T12:00:00.000Z',
        endTime: '2026-12-04T14:00:00.000Z',
        status: 'CANCELLED',
        completedChecklistIds: [],
        lastSavedAt: T0.toISOString(),
      },
      deps.storage,
    );
    expect(key.find((p) => p.issueKey === 'FB-1')?.status).toBe('CANCELLED');
    const reloaded = await getIssuePermitState({ issueKey: 'FB-1', projectKey: 'FB' }, deps);
    expect(reloaded.recentSave).toBeUndefined();
  });
});
