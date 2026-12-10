import { describe, expect, it } from 'vitest';
import {
  evaluateGasReadings,
  getRequiredChecklist,
  gasReadingsRequired,
  isolationReferenceRequired,
  PermitEvaluationResult,
  PermitRecord,
  resolveProfile,
} from '../core';
import {
  approveAndIssuePermit,
  classifyGovernanceWarning,
  computeDesiredLabels,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  listConfigAuditEntries,
  listProjectPermits,
  listRegisteredProjects,
  saveChecklistProgress,
  saveEmergencyStopState,
  savePermitParameters,
  saveProjectSettings,
  seedDemoFacility,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import type { JiraSyncAdapter } from './jiraSync';
import type { EmergencyStopState } from './storage';
import { isEndedWindowSaveBlocked, shouldRefreshAfterLabelFix } from '../frontend/panelStatus';
import { reconcileExpiredPermitLabels } from './labelReconciler';
import { buildSaveFeedback } from '../frontend/savePayload';
import { buildPanelBadges, canEditPermitScope } from '../frontend/panelStatus';
import { createLatestWinsSaver } from '../frontend/latestWinsSaver';
import { describeWindowEnded } from '../core/display';
import { summarizeAuditEntry } from '../../static/control-room/src/auditSummary';
import { buildInspectorEvidence } from '../../static/control-room/src/inspectorEvidence';
import { demoSeedBlockReason } from '../../static/control-room/src/demoSeedGuard';
import { formatSeparationBuffer } from '../../static/control-room/src/bufferLabel';
import {
  computeMatrixFilterCounts,
  MATRIX_FILTERS,
} from '../../static/control-room/src/matrixFilters';
import type { IssuePermitState } from './serviceTypes';

const NOW = new Date('2026-12-10T09:15:00.000Z');
const now = () => NOW;

function permit(patch: Partial<PermitRecord>): PermitRecord {
  return {
    id: 'ASPC-1',
    issueKey: 'ASPC-1',
    title: 'Permit',
    zoneId: 'DC_HALL_B',
    hazards: ['HOT_WORK'],
    startTime: '2026-12-10T10:00:00.000Z',
    endTime: '2026-12-10T12:00:00.000Z',
    status: 'PENDING',
    completedChecklistIds: [],
    ...patch,
  };
}

function trackingJira(labelsByKey: Record<string, string[]> = {}) {
  const base = createNoopJiraSyncAdapter();
  const puts: Array<{ issueKey: string; labels: string[] }> = [];
  const jira: JiraSyncAdapter = {
    ...base,
    async fetchIssue(issueKey: string) {
      const snap = await base.fetchIssue(issueKey);
      return snap ? { ...snap, labels: labelsByKey[issueKey] ?? [] } : null;
    },
    async reconcileManagedLabels(issueKey: string, byState: { idle: string[] }) {
      const desired = byState.idle;
      const current = labelsByKey[issueKey] ?? [];
      const managedNow = current.filter((l) => l.startsWith('ptw-') || l.startsWith('simops-')).sort();
      if (managedNow.join(',') === [...desired].sort().join(',')) return 'unchanged';
      labelsByKey[issueKey] = [
        ...current.filter((l) => !(l.startsWith('ptw-') || l.startsWith('simops-'))),
        ...desired,
      ];
      puts.push({ issueKey, labels: [...desired] });
      return 'updated';
    },
  };
  return { jira, puts, labelsByKey };
}

describe('F-10 demo seeder respects the evidence invariants and is audited', () => {
  for (const presetId of ['DATA_CENTER', 'ENERGY_PLANT'] as const) {
    it(`${presetId}: no ISSUED seed fails the gas or isolation gate`, async () => {
      const storage = createMemoryStorageAdapter();
      const deps = { storage, jira: createNoopJiraSyncAdapter(), now };
      await seedDemoFacility({ projectKey: 'ASPC', presetId }, deps);
      const permits = await listProjectPermits('ASPC', storage);
      const profile = resolveProfile({});
      for (const p of permits) {
        const gas = evaluateGasReadings(p, profile, NOW.getTime());
        if (p.status === 'ISSUED') {
          expect(gas.ok, `${p.title} issued without a valid gas test`).toBe(true);
          if (isolationReferenceRequired(p.hazards)) {
            expect((p.isolationReference ?? '').trim().length).toBeGreaterThanOrEqual(3);
          }
          expect(p.issuedBy).toBeTruthy();
          expect(p.issuedBy).not.toBe(p.requestedByDisplayName);
        }
        // A ticked gas checklist item must be backed by a recorded test.
        const ticksGas = p.completedChecklistIds.some((id) => id === 'hw_gas_test' || id === 'cs_atmosphere_test');
        if (ticksGas) expect((p.gasReadings ?? []).length).toBeGreaterThan(0);
        if (gasReadingsRequired(p.hazards) && (p.gasReadings ?? []).length > 0) {
          expect(p.gasReadings?.[0].testerName).toMatch(/demo/i);
        }
      }
    });
  }

  it('records the seeding in the configuration audit log', async () => {
    const storage = createMemoryStorageAdapter();
    await seedDemoFacility(
      { projectKey: 'ASPC', presetId: 'DATA_CENTER' },
      { storage, jira: createNoopJiraSyncAdapter(), now },
    );
    const audit = await listConfigAuditEntries('ASPC', storage);
    expect(audit[0]?.eventType).toBe('DEMO_SEED');
    expect(audit[0]?.seededIssueKeys).toHaveLength(6);
    const state = await getControlRoomState({ projectKey: 'ASPC' }, { storage, jira: createNoopJiraSyncAdapter(), now });
    expect(summarizeAuditEntry(state.configAudit![0])).toMatch(/^Demo dataset loaded \(Data Center\): 6 permits/);
  });
});

describe('F-11 Permit Inspector shows evidence, people and the real gates', () => {
  const profile = resolveProfile({});
  const hotWorkEval: PermitEvaluationResult = {
    permitId: 'ASPC-3', issueKey: 'ASPC-3', decision: 'CLEAR', simopsStatus: 'CLEAR', canApprove: true,
    conflicts: [], validationErrors: [], requiredChecklist: getRequiredChecklist(['HOT_WORK']),
    missingChecklistIds: [], requiresSupervisorSignOff: false, blockReasons: [], bufferMinutesApplied: 30,
  };

  it('never shows the gas checklist item as done without a recorded test', () => {
    const p = permit({
      issueKey: 'ASPC-3',
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
      requestedByDisplayName: 'Rita Requester',
      issuedBy: 'Ivan Issuer',
    });
    const ev = buildInspectorEvidence(p, hotWorkEval, profile, NOW.getTime());
    expect(ev.gas.status).toBe('MISSING');
    expect(ev.unbackedChecklistIds).toContain('hw_gas_test');
    expect(ev.verifiedChecklistIds).not.toContain('hw_gas_test');
    expect(ev.requester).toBe('Rita Requester');
    expect(ev.issuer).toBe('Ivan Issuer');
    expect(ev.extraBlockingGates.join(' ')).toMatch(/atmospheric test/i);
  });

  it('flags an out-of-limit latest reading', () => {
    const p = permit({
      hazards: ['CONFINED_SPACE'],
      gasReadings: [
        { id: 'r1', takenAt: '2026-12-10T09:00:00.000Z', o2Pct: 16, lelPct: 25, h2sPpm: 0, coPpm: 0, detectorId: 'D1', testerName: 'T', recordedAt: '2026-12-10T09:01:00.000Z' },
      ],
    });
    const ev = buildInspectorEvidence(p, { ...hotWorkEval, requiredChecklist: getRequiredChecklist(['CONFINED_SPACE']) }, profile, NOW.getTime());
    expect(ev.gas.status).toBe('OUT_OF_LIMITS');
    expect(ev.gas.text).toMatch(/outside/i);
    expect(ev.isolation.status).toBe('MISSING');
    expect(ev.extraBlockingGates.join(' ')).toMatch(/isolation/i);
  });

  it('does not duplicate gates the server already listed', () => {
    const p = permit({ hazards: ['ELECTRICAL_LOTO'] });
    const ev = buildInspectorEvidence(
      p,
      { ...hotWorkEval, requiredChecklist: getRequiredChecklist(['ELECTRICAL_LOTO']), blockReasons: ['Record the isolation / LOTO reference (lockbox ID, isolation certificate or tag numbers) before issuing a LOTO, line-break or confined-space permit.'] },
      profile,
      NOW.getTime(),
    );
    expect(ev.gas.status).toBe('NOT_REQUIRED');
    expect(ev.extraBlockingGates).toHaveLength(0);
    expect(ev.requester).toBe('Not recorded');
  });
});

describe('F-12 Jira labels follow natural expiry', () => {
  it('computes labels with the caller clock, not the wall clock (permitService test was time-of-day dependent)', () => {
    const p = permit({ status: 'ISSUED', endTime: '2026-12-10T12:00:00.000Z' });
    const ev = { simopsStatus: 'CLEAR' } as PermitEvaluationResult;
    expect(computeDesiredLabels(p, ev, NOW.getTime())).toContain('ptw-issued');
  });

  it('issue path reports labels computed at the injected time', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now };
    await saveProjectSettings('ASPC', 'ENERGY_PLANT', 30, storage);
    await savePermitParameters(
      { issueKey: 'ASPC-1', projectKey: 'ASPC', zoneId: 'ZONE_E', hazards: ['PRESSURE_NDT'], startTime: '2026-12-10T10:00:00.000Z', endTime: '2026-12-10T11:00:00.000Z' },
      deps,
    );
    const issued = await approveAndIssuePermit(
      { issueKey: 'ASPC-1', projectKey: 'ASPC', completedChecklistIds: getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id) },
      deps,
    );
    expect(issued.approved).toBe(true);
    expect(issued.lastSync?.labelsApplied).toContain('ptw-issued');
  });

  it('scheduled reconciler moves ptw-issued to ptw-expired on naturally expired permits, once', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-3', id: 'ASPC-3', status: 'ISSUED', startTime: '2026-12-10T02:30:00.000Z', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-4', id: 'ASPC-4', status: 'ISSUED', startTime: '2026-12-10T09:00:00.000Z', endTime: '2026-12-10T12:00:00.000Z' }), storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-DEMO-1', id: 'ASPC-DEMO-1', status: 'ISSUED', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    const { jira, puts, labelsByKey } = trackingJira({
      'ASPC-3': ['ptw-issued', 'safegate-demo', 'simops-restricted'],
      'ASPC-4': ['ptw-issued', 'simops-clear'],
    });
    const first = await reconcileExpiredPermitLabels({ storage, jira, now });
    expect(first.updated).toEqual(['ASPC-3']);
    expect(labelsByKey['ASPC-3']).toEqual(['safegate-demo', 'ptw-expired']);
    expect(labelsByKey['ASPC-4']).toEqual(['ptw-issued', 'simops-clear']);
    const second = await reconcileExpiredPermitLabels({ storage, jira, now });
    expect(second.updated).toEqual([]);
    expect(puts).toHaveLength(1);
  });

  it('panel load says when it corrected stale Jira labels so the issue view can refresh', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-3', id: 'ASPC-3', status: 'ISSUED', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    const { jira } = trackingJira({ 'ASPC-3': ['ptw-issued', 'simops-restricted'] });
    const stale = await getIssuePermitState({ issueKey: 'ASPC-3' }, { storage, jira, now });
    expect(stale.labelsReconciledOnLoad).toBe(true);
    const { jira: jira2 } = trackingJira({ 'ASPC-3': ['ptw-expired'] });
    const fresh = await getIssuePermitState({ issueKey: 'ASPC-3' }, { storage, jira: jira2, now });
    expect(fresh.labelsReconciledOnLoad).toBe(false);
  });
});

describe('F-14 KPI strip counts only issued work and surfaces pending hand-back', () => {
  it('expiring and active KPIs ignore PENDING drafts; overdue ISSUED counts as governance', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-8', id: 'ASPC-8', zoneId: 'DC_GEN_YARD', hazards: ['PRESSURE_NDT'], status: 'PENDING', startTime: '2026-12-10T09:00:00.000Z', endTime: '2026-12-10T10:00:00.000Z' }), storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-3', id: 'ASPC-3', status: 'ISSUED', startTime: '2026-12-10T02:30:00.000Z', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    const state = await getControlRoomState({ projectKey: 'ASPC' }, { storage, jira: createNoopJiraSyncAdapter(), now });
    expect(state.kpis.issuedPermits).toBe(0);
    expect(state.kpis.activePermits).toBe(0);
    expect(state.kpis.pendingPermits).toBe(1);
    expect(state.kpis.expiringSoon).toBe(0);
    expect(state.briefing.expiringWithinTwoHours).toHaveLength(0);
    expect(state.kpis.pendingHandBack).toBe(1);
    expect(state.kpis.governanceAlerts).toBe(1);
  });
});

describe('F-15 / F-20 issue panel status is single and truthful', () => {
  it('a closed permit shows CLOSED, not a live SIMOPS verdict, and cannot be edited in place', () => {
    const closed = permit({ status: 'CANCELLED', closeReason: 'COMPLETED' });
    const badges = buildPanelBadges(closed, { simopsStatus: 'PROHIBITED', decision: 'PROHIBITED' }, false);
    expect(badges.simops.text).toBe('SIMOPS: CLOSED');
    expect(badges.ptw.text).toBe('PTW: CLOSED (WORK COMPLETED)');
    expect(canEditPermitScope(closed)).toBe(false);
    expect(canEditPermitScope(permit({ status: 'PENDING' }))).toBe(true);
  });

  it('header shows the SIMOPS status; checklist progress is a separate badge', () => {
    const p = permit({ status: 'PENDING' });
    const badges = buildPanelBadges(p, { simopsStatus: 'CLEAR', decision: 'INCOMPLETE' }, false);
    expect(badges.simops.text).toBe('SIMOPS: CLEAR');
    expect(badges.checklist?.text).toBe('CHECKLIST INCOMPLETE');
  });

  it('save feedback names the SIMOPS status, not INCOMPLETE', () => {
    const fb = buildSaveFeedback({
      permit: permit({}),
      evaluation: { simopsStatus: 'CLEAR', decision: 'INCOMPLETE', conflicts: [], blockReasons: [] },
    } as unknown as IssuePermitState);
    expect(fb.title).toBe('Permit parameters saved — SIMOPS: CLEAR · checklist incomplete');
  });

  it('checklist saver sends every toggle in order and only applies the newest answer', async () => {
    const sent: string[][] = [];
    const releases: Array<() => void> = [];
    const applied: string[][] = [];
    const saver = createLatestWinsSaver<string[], string[]>(
      (ids) =>
        new Promise((resolve) => {
          sent.push(ids);
          releases.push(() => resolve(ids));
        }),
      (result) => applied.push(result),
    );
    saver.push(['a']);
    saver.push(['a', 'b']);
    saver.push(['a', 'b', 'c']);
    expect(sent).toEqual([['a']]);
    releases[0]();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([['a'], ['a', 'b', 'c']]);
    releases[1]();
    await new Promise((r) => setTimeout(r, 0));
    expect(applied).toEqual([['a', 'b', 'c']]);
    expect(saver.pending()).toBe(false);
  });
});

describe('F-16 matrix quick filters cover all six hazard classes', () => {
  it('has a chip for confined space, crane and pressure/NDT', () => {
    const ids = MATRIX_FILTERS.map((f) => f.id);
    for (const id of ['HOT_WORK', 'FLAMMABLE_LINE', 'CONFINED_SPACE', 'ELECTRICAL_LOTO', 'OVERHEAD_CRANE', 'PRESSURE_NDT']) {
      expect(ids).toContain(id);
    }
    const counts = computeMatrixFilterCounts(
      [permit({ hazards: ['CONFINED_SPACE'] }), permit({ issueKey: 'X-2', hazards: ['OVERHEAD_CRANE', 'PRESSURE_NDT'] })],
      {},
      NOW.getTime(),
    );
    expect(counts.CONFINED_SPACE).toBe(1);
    expect(counts.OVERHEAD_CRANE).toBe(1);
    expect(counts.PRESSURE_NDT).toBe(1);
  });
});

describe('F-19 past windows are rejected at save with a readable message', () => {
  it('save of a window that already ended is refused', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await expect(
      savePermitParameters(
        { issueKey: 'ASPC-8', projectKey: 'ASPC', zoneId: 'DC_HALL_A', hazards: ['ELECTRICAL_LOTO'], startTime: '2025-01-15T10:00:00.000Z', endTime: '2025-01-15T12:00:00.000Z' },
        { storage, jira: createNoopJiraSyncAdapter(), now },
      ),
    ).rejects.toThrow('This shift window already ended (2025-01-15 12:00 UTC). Choose a date and time in the future.');
  });

  it('a window that started but has not ended can still be saved', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    const state = await savePermitParameters(
      { issueKey: 'ASPC-8', projectKey: 'ASPC', zoneId: 'DC_HALL_A', hazards: ['ELECTRICAL_LOTO'], startTime: '2026-12-10T09:00:00.000Z', endTime: '2026-12-10T11:00:00.000Z' },
      { storage, jira: createNoopJiraSyncAdapter(), now },
    );
    expect(state.permit?.status).toBe('PENDING');
  });

  it('the expired-window gate text has no internal syntax', () => {
    const text = describeWindowEnded('2025-01-15T12:00:00.000Z');
    expect(text).not.toMatch(/endTime|<=/);
    expect(text).toContain('2025-01-15 12:00 UTC');
  });
});

describe('F-21 one name for the separation buffer', () => {
  it('formats the buffer as a two-sided separation', () => {
    expect(formatSeparationBuffer(30)).toBe('30 min separation buffer');
  });
});

describe('F-22 demo seeder guard and audit noise', () => {
  it('client refuses to offer the seeder while real permits are active', () => {
    const reason = demoSeedBlockReason([
      permit({ issueKey: 'ASPC-7', status: 'ISSUED', isDemo: false }),
      permit({ issueKey: 'ASPC-1', status: 'PENDING', isDemo: true }),
    ]);
    expect(reason).toMatch(/1 real active permit \(ASPC-7\)/);
    expect(demoSeedBlockReason([permit({ status: 'CANCELLED' }), permit({ isDemo: true })])).toBeNull();
  });

  it('a save that changes nothing writes no audit entry', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now };
    await updateFacilityConfig({ projectKey: 'ASPC', presetId: 'DATA_CENTER', bufferMinutes: 30 }, deps);
    expect(await listConfigAuditEntries('ASPC', storage)).toHaveLength(0);
    await updateFacilityConfig({ projectKey: 'ASPC', presetId: 'DATA_CENTER', bufferMinutes: 60 }, deps);
    expect(await listConfigAuditEntries('ASPC', storage)).toHaveLength(1);
  });
});


describe('v3.9.0 review fixes (PR #14)', () => {
  it('R1: a queued checklist save from the old scope does not re-tick a re-scoped permit', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now };
    const oldScope = { zoneId: 'DC_HALL_A', hazards: ['ELECTRICAL_LOTO'] as PermitRecord['hazards'], startTime: '2026-12-10T10:00:00.000Z', endTime: '2026-12-10T12:00:00.000Z' };
    await savePermitParameters({ issueKey: 'ASPC-2', projectKey: 'ASPC', ...oldScope }, deps);
    const ids = getRequiredChecklist(['ELECTRICAL_LOTO']).map((c) => c.id);
    await saveChecklistProgress({ issueKey: 'ASPC-2', projectKey: 'ASPC', completedChecklistIds: ids, baseScope: oldScope }, deps);
    await savePermitParameters({ issueKey: 'ASPC-2', projectKey: 'ASPC', ...oldScope, startTime: '2026-12-10T13:00:00.000Z', endTime: '2026-12-10T15:00:00.000Z', baseScope: oldScope }, deps);
    // The queued tick request arrives after the scope change, still carrying the old scope.
    await saveChecklistProgress({ issueKey: 'ASPC-2', projectKey: 'ASPC', completedChecklistIds: ids, baseScope: oldScope }, deps);
    const stored = (await listProjectPermits('ASPC', storage)).find((p) => p.issueKey === 'ASPC-2');
    expect(stored?.completedChecklistIds).toEqual([]);
  });

  it('R1: a checklist save without the panel scope is refused', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now };
    const scope = { zoneId: 'DC_HALL_A', hazards: ['ELECTRICAL_LOTO'] as PermitRecord['hazards'], startTime: '2026-12-10T10:00:00.000Z', endTime: '2026-12-10T12:00:00.000Z' };
    await savePermitParameters({ issueKey: 'ASPC-2', projectKey: 'ASPC', ...scope }, deps);
    const ids = getRequiredChecklist(['ELECTRICAL_LOTO']).map((c) => c.id);
    await expect(
      saveChecklistProgress({ issueKey: 'ASPC-2', projectKey: 'ASPC', completedChecklistIds: ids }, deps),
    ).rejects.toThrow(/Reload the SafeGate panel/);
    const ok = await saveChecklistProgress({ issueKey: 'ASPC-2', projectKey: 'ASPC', completedChecklistIds: ids, baseScope: scope }, deps);
    expect(ok.permit?.completedChecklistIds.length).toBeGreaterThan(0);
  });

  it('R1: the demo seed buttons are disabled while an Emergency Stop is active', () => {
    expect(demoSeedBlockReason([], true)).toMatch(/Emergency Stop is active/);
    expect(demoSeedBlockReason([], false)).toBeNull();
  });

  it('R1: the saver can drop a queued value and ignore the in-flight answer', async () => {
    const applied: number[] = [];
    let release: () => void = () => undefined;
    const saver = createLatestWinsSaver<number, number>(
      (v) => new Promise((resolve) => { release = () => resolve(v); }),
      (r) => applied.push(r),
    );
    saver.push(1);
    saver.push(2);
    saver.cancel();
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(applied).toEqual([]);
    expect(saver.pending()).toBe(false);
  });

  it('R2: the demo seeder refuses to run while an Emergency Stop is active', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await saveEmergencyStopState('ASPC', { active: true, triggeredAt: NOW.toISOString(), triggeredByDisplayName: 'Ada', reason: 'Gas alarm', revokedIssueKeys: [] } as unknown as EmergencyStopState, storage);
    await expect(
      seedDemoFacility({ projectKey: 'ASPC', presetId: 'DATA_CENTER' }, { storage, jira: createNoopJiraSyncAdapter(), now }),
    ).rejects.toThrow(/Emergency Stop is active/);
  });

  it('R3: the reconciler finds projects through the registry and survives a failing project', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('AAA', 'DATA_CENTER', 30, storage);
    await saveProjectSettings('ZZZ', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit('AAA', permit({ issueKey: 'AAA-1', id: 'AAA-1', status: 'ISSUED', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    await upsertProjectPermit('ZZZ', permit({ issueKey: 'ZZZ-1', id: 'ZZZ-1', status: 'ISSUED', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    expect((await listRegisteredProjects(storage)).sort()).toEqual(['AAA', 'ZZZ']);
    const { jira } = trackingJira({ 'AAA-1': ['ptw-issued'], 'ZZZ-1': ['ptw-issued'] });
    const failing: JiraSyncAdapter = {
      ...jira,
      async reconcileManagedLabels(issueKey, desired) {
        if (issueKey === 'AAA-1') throw new Error('boom');
        return jira.reconcileManagedLabels!(issueKey, desired);
      },
    };
    const result = await reconcileExpiredPermitLabels({ storage, jira: failing, now });
    expect(result.updated).toEqual(['ZZZ-1']);
    expect(result.failed).toEqual(['AAA-1']);
  });

  it('R5: hand-back count in the KPI text excludes permits already listed as alerts', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('ASPC', 'DATA_CENTER', 30, storage);
    await upsertProjectPermit('ASPC', permit({ issueKey: 'ASPC-3', id: 'ASPC-3', status: 'ISSUED', endTime: '2026-12-10T04:30:00.000Z' }), storage);
    const base = createNoopJiraSyncAdapter();
    const jira: JiraSyncAdapter = {
      ...base,
      async fetchIssuesStatusMap() {
        return { 'ASPC-3': { statusName: 'In Progress', statusCategoryKey: 'indeterminate' } };
      },
    };
    const state = await getControlRoomState({ projectKey: 'ASPC' }, { storage, jira, now });
    expect(state.governanceAlerts.map((a) => a.issueKey)).toContain('ASPC-3');
    expect(state.kpis.governanceAlerts).toBe(state.governanceAlerts.length);
    expect(state.kpis.pendingHandBack).toBe(0);
  });

  it('R7: an unchanged scope whose window ended can still be saved from the panel', () => {
    const current = { status: 'PENDING', zoneId: 'Z', hazards: ['HOT_WORK'] as PermitRecord['hazards'], startTime: '2025-01-15T10:00:00.000Z', endTime: '2025-01-15T12:00:00.000Z' };
    expect(isEndedWindowSaveBlocked(current, { ...current }, NOW.getTime())).toBe(false);
    expect(isEndedWindowSaveBlocked(current, { ...current, startTime: '2025-01-16T10:00:00.000Z', endTime: '2025-01-16T12:00:00.000Z' }, NOW.getTime())).toBe(true);
    expect(isEndedWindowSaveBlocked(null, current, NOW.getTime())).toBe(true);
    expect(isEndedWindowSaveBlocked({ ...current, status: 'CANCELLED' }, current, NOW.getTime())).toBe(true);
  });

  it('R6: the issue view is refreshed at most once per issue after a label fix', () => {
    expect(shouldRefreshAfterLabelFix('ASPC-3')).toBe(true);
    expect(shouldRefreshAfterLabelFix('ASPC-3')).toBe(false);
    expect(shouldRefreshAfterLabelFix('ASPC-4')).toBe(true);
  });

  it('F-15: a permit closed as work completed while Jira is still In Progress reports CLOSED_IN_PROGRESS, not REVOKED_IN_PROGRESS', () => {
    const completed = permit({ status: 'CANCELLED', closeReason: 'COMPLETED' });
    const revoked = permit({ status: 'CANCELLED', closeReason: 'REVOKED' });
    const jiraInProgress = {
      issueKey: 'ASPC-1',
      projectKey: 'ASPC',
      summary: 'Hot work',
      statusName: 'En curso',
      statusCategoryKey: 'indeterminate' as const,
      assigneeDisplayName: null,
      labels: [],
    };
    const wCompleted = classifyGovernanceWarning(completed, null, jiraInProgress, NOW);
    expect(wCompleted?.category).toBe('CLOSED_IN_PROGRESS');
    expect(wCompleted?.message).toContain('closed as work completed');
    expect(wCompleted?.message).not.toContain('CANCELLED');

    const wRevoked = classifyGovernanceWarning(revoked, null, jiraInProgress, NOW);
    expect(wRevoked?.category).toBe('REVOKED_IN_PROGRESS');
  });

  it('F-11: Permit Inspector flags STALE gas on an ISSUED permit in extraBlockingGates', () => {
    const issuedStale = permit({
      status: 'ISSUED',
      issuedBy: 'usuario2',
      gasReadings: [
        {
          id: 'g-stale',
          takenAt: '2026-12-10T08:00:00.000Z',
          o2Pct: 20.9,
          lelPct: 0,
          h2sPpm: 0,
          coPpm: 0,
          testerName: 'J. Perez',
          detectorId: 'MSA-1',
          recordedAt: '2026-12-10T08:01:00.000Z',
        },
      ],
    });
    const ev = buildInspectorEvidence(issuedStale, undefined, resolveProfile({}), NOW.getTime());
    expect(ev.gas.status).toBe('STALE');
    expect(ev.extraBlockingGates.some((g) => g.toLowerCase().includes('atmospheric test'))).toBe(true);
  });

  it('F-11 + F-09: Permit Inspector flags a reading that will be stale when a future permit window opens', () => {
    const futurePermit = permit({
      status: 'PENDING',
      startTime: '2026-12-10T15:00:00.000Z',
      endTime: '2026-12-10T17:00:00.000Z',
      gasReadings: [
        {
          id: 'g-early',
          takenAt: '2026-12-10T11:55:00.000Z',
          o2Pct: 20.9,
          lelPct: 0,
          h2sPpm: 0,
          coPpm: 0,
          testerName: 'J. Perez',
          detectorId: 'MSA-1',
          recordedAt: '2026-12-10T11:56:00.000Z',
        },
      ],
    });
    const ev = buildInspectorEvidence(futurePermit, undefined, resolveProfile({}), NOW.getTime());
    expect(ev.gas.status).toBe('STALE');
    expect(ev.gas.text).toContain('when the window opens');
    expect(ev.extraBlockingGates.some((g) => g.toLowerCase().includes('atmospheric test'))).toBe(true);
  });

  it('F-11 + F-03: Permit Inspector marks pre-Emergency-Stop gas readings as void (MISSING)', () => {
    const preStopPermit = permit({
      status: 'PENDING',
      startTime: '2026-12-10T12:00:00.000Z',
      endTime: '2026-12-10T14:00:00.000Z',
      gasReadings: [
        {
          id: 'g-pre-stop',
          takenAt: '2026-12-10T11:45:00.000Z',
          o2Pct: 20.9,
          lelPct: 0,
          h2sPpm: 0,
          coPpm: 0,
          testerName: 'J. Perez',
          detectorId: 'MSA-1',
          recordedAt: '2026-12-10T11:46:00.000Z',
        },
      ],
    });
    const ev = buildInspectorEvidence(
      preStopPermit,
      undefined,
      resolveProfile({}),
      NOW.getTime(),
      '2026-12-10T11:55:00.000Z',
    );
    expect(ev.gas.status).toBe('MISSING');
    expect(ev.gas.text).toContain('Emergency Stop');
    expect(ev.extraBlockingGates.some((g) => g.toLowerCase().includes('atmospheric test'))).toBe(true);
  });

  it('F-20: debounced createLatestWinsSaver batches rapid consecutive ticks into one request and cancel clears pending timer', async () => {
    const sent: number[][] = [];
    const applied: number[][] = [];
    const saver = createLatestWinsSaver<number[], number[]>(
      async (v) => {
        sent.push(v);
        return v;
      },
      (r) => applied.push(r),
      undefined,
      { debounceMs: 30 },
    );
    saver.push([1]);
    saver.push([1, 2]);
    saver.push([1, 2, 3]);
    expect(saver.pending()).toBe(true);
    expect(sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 60));
    expect(sent).toEqual([[1, 2, 3]]);
    expect(applied).toEqual([[1, 2, 3]]);
    expect(saver.pending()).toBe(false);

    saver.push([1, 2, 3, 4]);
    saver.cancel();
    await new Promise((r) => setTimeout(r, 60));
    expect(sent).toEqual([[1, 2, 3]]);
    expect(saver.pending()).toBe(false);
  });
});
