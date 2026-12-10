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
  computeDesiredLabels,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  listConfigAuditEntries,
  listProjectPermits,
  savePermitParameters,
  saveProjectSettings,
  seedDemoFacility,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import type { JiraSyncAdapter } from './jiraSync';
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

