import { describe, expect, it } from 'vitest';
import { getRequiredChecklist } from '../core';
import {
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
  const storage = createMemoryStorageAdapter();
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
