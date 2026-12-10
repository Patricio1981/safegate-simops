import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ invoke: vi.fn(), router: { open: vi.fn() } }));

import { getRequiredChecklist, PermitRecord } from '../core';
import { computeTimelineOriginMs } from '../../static/control-room/src/timeline';
import { buildSaveFeedback, willRevokeIssuedPermit } from '../frontend/savePayload';
import {
  applySafeWindow,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  JiraSyncAdapter,
  listProjectPermits,
  saveChecklistProgress,
  upsertProjectPermit,
} from './index';
import type { IssuePermitState } from './serviceTypes';

// E2E review, 7 Dec 2026 (handoff/E2E-2026-12-07.md), findings E8, E9, E11, E13.

const T0 = new Date('2026-12-07T15:00:00.000Z');

function base(overrides: Partial<PermitRecord> = {}): PermitRecord {
  return {
    id: 'E2E-1',
    issueKey: 'E2E-1',
    title: 'Hot work',
    zoneId: 'DC_HALL_B',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-07T16:00:00.000Z',
    endTime: '2026-12-07T18:00:00.000Z',
    status: 'PENDING',
    completedChecklistIds: [],
    ...overrides,
  };
}

function makeDeps(comments: string[] = []) {
  const storage = createMemoryStorageAdapter();
  const noop = createNoopJiraSyncAdapter();
  const jira: JiraSyncAdapter = {
    ...noop,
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
    async syncPermitState(issueKey, permit, evaluation, options) {
      if (options?.auditEvent) comments.push(options.auditEvent);
      if (options?.note) comments.push(options.note);
      return noop.syncPermitState(issueKey, permit, evaluation, options);
    },
  };
  return { storage, jira, now: () => T0 };
}

describe('v3.8.3 E8: the matrix opens on now when it has nothing to draw', () => {
  const nowMs = Date.parse('2026-12-07T15:48:00.000Z');

  it('expired drafts (never drawn) do not pull the grid back to their day', () => {
    const origin = computeTimelineOriginMs(
      [base({ startTime: '2026-12-05T04:00:00.000Z', endTime: '2026-12-05T06:00:00.000Z' })],
      0,
      nowMs,
    );
    expect(new Date(origin).toISOString()).toBe('2026-12-07T15:00:00.000Z');
  });

  it('an overdue ISSUED permit (still drawn as OVERDUE) keeps anchoring the grid', () => {
    const origin = computeTimelineOriginMs(
      [base({ status: 'ISSUED', startTime: '2026-12-07T10:00:00.000Z', endTime: '2026-12-07T12:00:00.000Z' })],
      0,
      nowMs,
    );
    expect(new Date(origin).toISOString()).toBe('2026-12-07T10:00:00.000Z');
  });
});

describe('v3.8.3 E9: warn before a save revokes an issued permit', () => {
  const issued = base({ status: 'ISSUED' });
  const sameScope = {
    zoneId: issued.zoneId,
    hazards: issued.hazards,
    startTime: issued.startTime,
    endTime: issued.endTime,
  };

  it('detects a scope change on an ISSUED permit only', () => {
    expect(willRevokeIssuedPermit(issued, sameScope)).toBe(false);
    expect(willRevokeIssuedPermit(issued, { ...sameScope, endTime: '2026-12-07T17:30:00.000Z' })).toBe(true);
    expect(willRevokeIssuedPermit(issued, { ...sameScope, hazards: ['HOT_WORK', 'OVERHEAD_CRANE'] })).toBe(true);
    expect(willRevokeIssuedPermit(issued, { ...sameScope, hazards: [...issued.hazards].reverse() })).toBe(false);
    expect(willRevokeIssuedPermit(base(), { ...sameScope, zoneId: 'DC_HALL_A' })).toBe(false);
    expect(willRevokeIssuedPermit(null, sameScope)).toBe(false);
  });

  it('the result after a revoking save is an error, not a green "saved"', () => {
    const at = '2026-12-07T15:00:00.000Z';
    const fb = buildSaveFeedback({
      permit: base({ status: 'PENDING', revokedAt: at, lastSavedAt: at }),
      evaluation: { simopsStatus: 'CLEAR', decision: 'CLEAR', blockReasons: [], conflicts: [] },
    } as unknown as IssuePermitState);
    expect(fb.appearance).toBe('error');
    expect(fb.title).toMatch(/revoked/i);
    expect(fb.body).toMatch(/stop/i);
  });
});

describe('v3.8.3 E11: applying the same safe window twice posts one comment', () => {
  it('a second identical Apply Safe Window is a no-op', async () => {
    const comments: string[] = [];
    const deps = makeDeps(comments);
    await upsertProjectPermit('E2E', base(), deps.storage);
    const request = {
      issueKey: 'E2E-1',
      projectKey: 'E2E',
      startTime: '2026-12-07T18:30:00.000Z',
      endTime: '2026-12-07T20:30:00.000Z',
      actorAccountId: 'u1',
    };
    const first = await applySafeWindow(request, deps);
    expect(first.rescheduled).toBe(true);
    const afterFirst = comments.length;
    expect(afterFirst).toBeGreaterThan(0);
    // N2 (live, 9 Dec): the Notes line showed raw ISO timestamps ("2026-12-07T16:00:00.000Z").
    expect(comments.join(' ')).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    const second = await applySafeWindow(request, deps);
    expect(second.rescheduled).toBe(true);
    expect(second.rejectionReason).toBeUndefined();
    expect(comments.length).toBe(afterFirst);
    const [stored] = await listProjectPermits('E2E', deps.storage);
    expect(stored.startTime).toBe(request.startTime);
  });
});

describe('v3.8.3 E13: the gas-test checklist item needs a recorded test', () => {
  const hot = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

  it('is dropped when no atmospheric test is recorded', async () => {
    const deps = makeDeps();
    await upsertProjectPermit('E2E', base(), deps.storage);
    const state = await saveChecklistProgress(
      { issueKey: 'E2E-1', projectKey: 'E2E', completedChecklistIds: hot, actorAccountId: 'u1', baseScope: base() },
      deps,
    );
    expect(state.permit?.completedChecklistIds).not.toContain('hw_gas_test');
    expect(state.permit?.completedChecklistIds).toEqual(hot.filter((id) => id !== 'hw_gas_test'));
  });

  it('is kept once a test is recorded', async () => {
    const deps = makeDeps();
    await upsertProjectPermit(
      'E2E',
      base({
        gasReadings: [
          {
            id: 'r1',
            takenAt: '2026-12-07T14:55:00.000Z',
            recordedAt: '2026-12-07T14:55:00.000Z',
            o2Pct: 20.9,
            lelPct: 0,
            h2sPpm: 0,
            coPpm: 0,
            detectorId: 'D',
            testerName: 'T',
          },
        ],
      }),
      deps.storage,
    );
    const state = await saveChecklistProgress(
      { issueKey: 'E2E-1', projectKey: 'E2E', completedChecklistIds: hot, actorAccountId: 'u1', baseScope: base() },
      deps,
    );
    expect(state.permit?.completedChecklistIds).toContain('hw_gas_test');
  });
});
