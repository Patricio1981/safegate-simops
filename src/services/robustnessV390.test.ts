import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, PermitRecord } from '../core';
import {
  acknowledgeEmergencyStop,
  applySafeWindow,
  approveAndIssuePermit,
  closePermit,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  JiraSyncAdapter,
  JiraSyncOptions,
  listConfigAuditEntries,
  listProjectPermits,
  recordGasReading,
  savePermitParameters,
  saveProjectSettings,
  signOffAsSupervisor,
  triggerEmergencyStop,
  updateFacilityConfig,
  updateParameterProfile,
  upsertProjectPermit,
} from './index';
import { evaluateWorkflowTransition } from './workflowValidator';
import { RESTRICTED_ISSUE_KEY, redactEvaluationConflicts } from './visibility';
import { revokeIssuedPermitsThatLostClearance, stampWorkStarted } from './failSafe';
import { getProjectSettings } from './storage';
import { evaluatePermit, getFacilityPreset } from '../core';

/**
 * v3.9.0 robustness round, services (external report 10 Dec 2026: F-01, F-02, F-03, F-04,
 * F-07, F-08, F-09, plus the fail-safe sweep over every transition: issue, start, close,
 * stop, resume, configuration change). On doubt, stale or missing data: block or revoke.
 */

const NOW = new Date('2026-12-10T14:00:00.000Z');
const P = 'ROB';

const GOOD = { o2Pct: 20.9, lelPct: 0, h2sPpm: 0, coPpm: 0, detectorId: 'BW-1', testerName: 'J. Perez' };
const LETHAL = { o2Pct: 16, lelPct: 25, h2sPpm: 45, coPpm: 150, detectorId: 'BW-LETHAL', testerName: 'J. Perez' };

function reading(takenAt: string, values = GOOD) {
  return { id: `r-${takenAt}`, takenAt, recordedAt: takenAt, ...values };
}

function permit(over: Partial<PermitRecord> & Pick<PermitRecord, 'issueKey'>): PermitRecord {
  const hazards = over.hazards ?? ['CONFINED_SPACE'];
  return {
    id: over.issueKey,
    title: over.issueKey,
    zoneId: 'DC_UPS_ROOM',
    hazards,
    startTime: '2026-12-10T13:30:00.000Z',
    endTime: '2026-12-10T16:00:00.000Z',
    status: 'ISSUED',
    completedChecklistIds: getRequiredChecklist(hazards).map((c) => c.id),
    isolationReference: 'LB-01',
    gasReadings: [reading('2026-12-10T13:50:00.000Z')],
    issuedBy: 'Issuer',
    requestedByAccountId: 'u-req',
    ...over,
  };
}

interface Synced {
  issueKey: string;
  event?: JiraSyncOptions['auditEvent'];
  inProgress?: boolean;
  status: string;
  note?: string;
}

function harness(opts: { inProgress?: string[]; admin?: boolean; now?: Date } = {}) {
  const storage = createMemoryStorageAdapter();
  const synced: Synced[] = [];
  const names: Record<string, string> = { 'u-req': 'Requester', 'u-iss': 'Issuer', 'u-sup': 'Supervisor', 'u-adm': 'Admin' };
  let current = 'u-iss';
  const clock = opts.now ?? NOW;
  const base = createNoopJiraSyncAdapter(() => clock);
  const jira: JiraSyncAdapter = {
    ...base,
    checkProjectPermission: async (_k, perm) => (perm === 'ADMINISTER_PROJECTS' ? Boolean(opts.admin) : true),
    fetchCurrentUserDisplayName: async () => names[current] ?? null,
    fetchUserDisplayName: async (id) => names[id] ?? null,
    async fetchIssue(issueKey) {
      const snap = await base.fetchIssue(issueKey);
      if (snap && opts.inProgress?.includes(issueKey)) {
        return { ...snap, statusName: 'En curso', statusCategoryKey: 'indeterminate' };
      }
      return snap;
    },
    fetchIssuesStatusMap: async (keys) =>
      Object.fromEntries(
        keys.map((k) => [
          k,
          opts.inProgress?.includes(k)
            ? { statusName: 'En curso', statusCategoryKey: 'indeterminate' }
            : { statusName: 'Backlog', statusCategoryKey: 'new' },
        ]),
      ),
    async syncPermitState(issueKey, p, evaluation, options) {
      synced.push({
        issueKey,
        event: options?.auditEvent,
        inProgress: options?.isInProgressInJira,
        status: p.status,
        note: options?.note,
      });
      return base.syncPermitState(issueKey, p, evaluation, options);
    },
  };
  const deps = { storage, jira, now: () => clock };
  return {
    storage,
    jira,
    deps,
    synced,
    as(accountId: string) {
      current = accountId;
      return accountId;
    },
  };
}

async function stored(storage: ReturnType<typeof createMemoryStorageAdapter>, key: string) {
  return (await listProjectPermits(P, storage)).find((p) => p.issueKey === key)!;
}

describe('F-01 a lethal atmosphere on an ISSUED permit revokes it and blocks the start', () => {
  it('recording an out-of-limits test revokes ISSUED -> PENDING and marks the In Progress ticket invalidated', async () => {
    const h = harness({ inProgress: ['ROB-5'] });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5' }), h.storage);
    const state = await recordGasReading(
      { issueKey: 'ROB-5', projectKey: P, actorAccountId: 'u-iss', reading: LETHAL },
      h.deps,
    );
    expect(state.permit?.status).toBe('PENDING');
    expect(state.permit?.revokedAt).toBe(NOW.toISOString());
    const revoke = h.synced.find((s) => s.issueKey === 'ROB-5' && s.event === 'REVOKED');
    expect(revoke?.inProgress).toBe(true);
    expect(revoke?.note).toMatch(/atmospheric test/i);
  });

  it('the Control Room lists the atmosphere alarm', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5' }), h.storage);
    await recordGasReading({ issueKey: 'ROB-5', projectKey: P, reading: LETHAL }, h.deps);
    const room = await getControlRoomState({ projectKey: P }, h.deps);
    expect(room.atmosphereAlarms.map((a) => a.issueKey)).toEqual(['ROB-5']);
  });

  it('the workflow validator blocks an ISSUED permit whose latest test is outside limits', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-5', gasReadings: [reading('2026-12-10T13:55:00.000Z', LETHAL)] }),
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-5' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/outside/i);
  });

  it('a valid test on an ISSUED permit leaves it ISSUED', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5' }), h.storage);
    const state = await recordGasReading({ issueKey: 'ROB-5', projectKey: P, reading: GOOD }, h.deps);
    expect(state.permit?.status).toBe('ISSUED');
  });
});

describe('F-02 closing a permit', () => {
  it('cannot close as work completed before the window starts', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-3', hazards: ['HOT_WORK'], startTime: '2026-12-10T15:00:00.000Z' }),
      h.storage,
    );
    await expect(closePermit({ issueKey: 'ROB-3', projectKey: P }, h.deps)).rejects.toThrow(
      /has not started/,
    );
  });

  it('closing hot work keeps the neighbor entry blocked during the fire watch', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-3', zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], startTime: '2026-12-10T13:00:00.000Z' }),
      h.storage,
    );
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-6',
        zoneId: 'DC_HALL_B',
        status: 'PENDING',
        startTime: '2026-12-10T14:10:00.000Z',
        endTime: '2026-12-10T15:00:00.000Z',
      }),
      h.storage,
    );
    await closePermit({ issueKey: 'ROB-3', projectKey: P }, h.deps);
    const neighbor = await getIssuePermitState({ issueKey: 'ROB-6', projectKey: P }, h.deps);
    expect(neighbor.evaluation?.simopsStatus).toBe('PROHIBITED');
    expect(neighbor.evaluation?.conflicts[0].source).toBe('FIRE_WATCH_TAIL');
  });
});

describe('F-03 Emergency Stop and resume', () => {
  it('stopping never waits for text: an empty reason still stops the site', async () => {
    const h = harness({ admin: true });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-1' }), h.storage);
    const res = await triggerEmergencyStop({ projectKey: P, reason: '', actorAccountId: 'u-adm' }, h.deps);
    expect(res.emergencyStop.active).toBe(true);
    expect(res.revokedIssueKeys).toEqual(['ROB-1']);
  });

  it('revoked tickets that are In Progress get the invalidated flag', async () => {
    const h = harness({ admin: true, inProgress: ['ROB-1'] });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-1' }), h.storage);
    await triggerEmergencyStop({ projectKey: P, reason: 'Gas alarm', actorAccountId: 'u-adm' }, h.deps);
    expect(h.synced.find((s) => s.issueKey === 'ROB-1' && s.event === 'REVOKED')?.inProgress).toBe(true);
  });

  it('resuming requires an all-clear note, which is audited', async () => {
    const h = harness({ admin: true });
    await triggerEmergencyStop({ projectKey: P, reason: 'Gas alarm', actorAccountId: 'u-adm' }, h.deps);
    await expect(
      acknowledgeEmergencyStop({ projectKey: P, actorAccountId: 'u-adm', allClearNote: '' }, h.deps),
    ).rejects.toThrow(/all-clear/i);
    const res = await acknowledgeEmergencyStop(
      { projectKey: P, actorAccountId: 'u-adm', allClearNote: 'Area re-tested by J. Perez, alarm cause found' },
      h.deps,
    );
    expect(res.emergencyStop?.active).toBe(false);
    expect(res.emergencyStop?.allClearNote).toMatch(/re-tested/);
    const audit = await listConfigAuditEntries(P, h.storage);
    expect(audit[0].overrideReason).toMatch(/re-tested/);
  });

  it('gas tests taken before the stop are void: the permit cannot be re-issued on them', async () => {
    const h = harness({ admin: true });
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-1', requestedByAccountId: 'u-req', zoneId: 'DC_HALL_A' }),
      h.storage,
    );
    await triggerEmergencyStop({ projectKey: P, reason: 'Gas alarm', actorAccountId: 'u-adm' }, h.deps);
    await acknowledgeEmergencyStop({ projectKey: P, actorAccountId: 'u-adm', allClearNote: 'All clear after re-test' }, h.deps);
    h.as('u-iss');
    const res = await approveAndIssuePermit(
      {
        issueKey: 'ROB-1',
        projectKey: P,
        actorAccountId: 'u-iss',
        completedChecklistIds: getRequiredChecklist(['CONFINED_SPACE']).map((c) => c.id),
      },
      h.deps,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/Emergency Stop/);
  });

  it('the Control Room state carries the last stop time so open screens can refresh', async () => {
    const h = harness({ admin: true });
    await triggerEmergencyStop({ projectKey: P, reason: 'Gas alarm', actorAccountId: 'u-adm' }, h.deps);
    const room = await getControlRoomState({ projectKey: P }, h.deps);
    expect(room.lastEmergencyStopAt).toBe(NOW.toISOString());
  });
});

describe('F-04 mandatory permit mode', () => {
  it('by default the validator blocks a ticket with no SafeGate permit', async () => {
    const h = harness();
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-9' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/requires a SafeGate permit/);
  });

  it('turning the requirement off needs a justification and is audited; then unconfigured tickets pass', async () => {
    const h = harness({ admin: true });
    await expect(
      updateFacilityConfig({ projectKey: P, presetId: 'DATA_CENTER', permitRequired: false }, h.deps),
    ).rejects.toThrow(/justification/i);
    await updateFacilityConfig(
      { projectKey: P, presetId: 'DATA_CENTER', permitRequired: false, overrideReason: 'Shared workflow with IT tickets' },
      h.deps,
    );
    const audit = await listConfigAuditEntries(P, h.storage);
    expect(audit[0].nextPermitRequired).toBe(false);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-9' } }, h.deps);
    expect(res.result).toBe(true);
  });

  it('other settings saves keep the requirement as it was', async () => {
    const h = harness({ admin: true });
    await updateFacilityConfig({ projectKey: P, presetId: 'DATA_CENTER', bufferMinutes: 45 }, h.deps);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-9' } }, h.deps);
    expect(res.result).toBe(false);
  });
});

describe('F-06 looser-than-reference profile values need an audited justification', () => {
  it('rejects a looser H2S limit without a reason and records the reason when given', async () => {
    const h = harness({ admin: true });
    await expect(
      updateParameterProfile({ projectKey: P, parameterId: 'h2sMaxPpm', value: 15 }, h.deps),
    ).rejects.toThrow(/justification/i);
    await updateParameterProfile(
      { projectKey: P, parameterId: 'h2sMaxPpm', value: 15, justification: 'Site standard SG-12 rev 4' },
      h.deps,
    );
    const audit = await listConfigAuditEntries(P, h.storage);
    expect(audit[0].overrideReason).toMatch(/SG-12/);
  });

  it('a stricter profile revokes an ISSUED permit whose latest test no longer passes', async () => {
    const h = harness({ admin: true });
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-5', gasReadings: [reading('2026-12-10T13:50:00.000Z', { ...GOOD, coPpm: 30 })] }),
      h.storage,
    );
    await updateParameterProfile({ projectKey: P, parameterId: 'coMaxPpm', value: 25 }, h.deps);
    expect((await stored(h.storage, 'ROB-5')).status).toBe('PENDING');
  });
});

describe('F-07 configuration changes revoke ISSUED permits that lose clearance', () => {
  async function craneAndHotWork(h: ReturnType<typeof harness>) {
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-2',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['OVERHEAD_CRANE'],
        startTime: '2026-12-10T23:00:00.000Z',
        endTime: '2026-12-11T01:00:00.000Z',
        gasReadings: [],
      }),
      h.storage,
    );
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-3',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-11T02:30:00.000Z',
        endTime: '2026-12-11T04:30:00.000Z',
        gasReadings: [reading('2026-12-11T02:00:00.000Z')],
      }),
      h.storage,
    );
  }

  it('raising the buffer revokes the later of two ISSUED permits that now collide', async () => {
    const h = harness({ admin: true });
    await craneAndHotWork(h);
    await updateFacilityConfig({ projectKey: P, presetId: 'DATA_CENTER', bufferMinutes: 120 }, h.deps);
    expect((await stored(h.storage, 'ROB-3')).status).toBe('PENDING');
    expect((await stored(h.storage, 'ROB-2')).status).toBe('ISSUED');
    expect(h.synced.find((s) => s.issueKey === 'ROB-3')?.event).toBe('REVOKED');
  });

  it('a buffer that keeps them apart revokes nothing', async () => {
    const h = harness({ admin: true });
    await craneAndHotWork(h);
    await updateFacilityConfig({ projectKey: P, presetId: 'DATA_CENTER', bufferMinutes: 60 }, h.deps);
    expect((await stored(h.storage, 'ROB-3')).status).toBe('ISSUED');
  });
});

describe('F-08 the Shift Supervisor is an authenticated Jira user, not typed text', () => {
  const restricted = () =>
    permit({
      issueKey: 'ROB-8',
      zoneId: 'DC_UPS_ROOM',
      hazards: ['HOT_WORK'],
      status: 'PENDING',
      issuedBy: undefined,
      requestedByAccountId: 'u-req',
      mitigationNotes: 'Fire blankets, H2 monitor, watch',
      supervisorName: 'usuario2',
      supervisorSignOff: true,
    });
  const hotChecks = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

  it('a typed supervisor name and a ticked box do not issue a RESTRICTED permit', async () => {
    const h = harness();
    await upsertProjectPermit(P, restricted(), h.storage);
    h.as('u-iss');
    const res = await approveAndIssuePermit(
      {
        issueKey: 'ROB-8',
        projectKey: P,
        actorAccountId: 'u-iss',
        completedChecklistIds: hotChecks,
        supervisorSignOff: true,
        supervisorName: 'usuario2',
      },
      h.deps,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/signs off in their own Jira session/);
  });

  it('the requester cannot sign as supervisor', async () => {
    const h = harness();
    await upsertProjectPermit(P, restricted(), h.storage);
    h.as('u-req');
    await expect(
      signOffAsSupervisor({ issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-req' }, h.deps),
    ).rejects.toThrow(/different/);
  });

  it('the supervisor cannot also be the issuer', async () => {
    const h = harness();
    await upsertProjectPermit(P, restricted(), h.storage);
    h.as('u-iss');
    await signOffAsSupervisor({ issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-iss' }, h.deps);
    const res = await approveAndIssuePermit(
      { issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-iss', completedChecklistIds: hotChecks },
      h.deps,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/cannot also issue/);
  });

  it('requester, supervisor and issuer as three people issue the permit', async () => {
    const h = harness();
    await upsertProjectPermit(P, restricted(), h.storage);
    h.as('u-sup');
    const signed = await signOffAsSupervisor({ issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-sup' }, h.deps);
    expect(signed.permit?.supervisorName).toBe('Supervisor');
    h.as('u-iss');
    const res = await approveAndIssuePermit(
      { issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-iss', completedChecklistIds: hotChecks },
      h.deps,
    );
    expect(res.approved).toBe(true);
    expect(res.permit?.supervisorAccountId).toBe('u-sup');
  });

  it('changing the mitigation notes after the sign-off clears it', async () => {
    const h = harness();
    await upsertProjectPermit(P, restricted(), h.storage);
    h.as('u-sup');
    await signOffAsSupervisor({ issueKey: 'ROB-8', projectKey: P, actorAccountId: 'u-sup' }, h.deps);
    const p = await stored(h.storage, 'ROB-8');
    h.as('u-iss');
    const saved = await savePermitParameters(
      {
        issueKey: 'ROB-8',
        projectKey: P,
        zoneId: p.zoneId,
        hazards: p.hazards,
        startTime: p.startTime,
        endTime: p.endTime,
        mitigationNotes: 'Different controls',
        actorAccountId: 'u-iss',
      },
      h.deps,
    );
    expect(saved.permit?.supervisorAccountId).toBeUndefined();
    expect(saved.permit?.supervisorSignOff).toBe(false);
  });

  it('the validator blocks a RESTRICTED ISSUED permit without an authenticated supervisor', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      { ...restricted(), status: 'ISSUED', gasReadings: [reading('2026-12-10T13:50:00.000Z')] },
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-8' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/Supervisor/);
  });
});

describe('F-09 gas test freshness when work starts', () => {
  it('cannot issue on a test that will be more than 60 min old when the window opens', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-5',
        status: 'PENDING',
        issuedBy: undefined,
        zoneId: 'DC_HALL_A',
        startTime: '2026-12-10T17:00:00.000Z',
        endTime: '2026-12-10T18:30:00.000Z',
        gasReadings: [reading('2026-12-10T13:55:00.000Z')],
      }),
      h.storage,
    );
    h.as('u-iss');
    const res = await approveAndIssuePermit(
      {
        issueKey: 'ROB-5',
        projectKey: P,
        actorAccountId: 'u-iss',
        completedChecklistIds: getRequiredChecklist(['CONFINED_SPACE']).map((c) => c.id),
      },
      h.deps,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/when the window opens/);
  });

  it('the validator blocks the start on a test older than the validity, and passes on a fresh one', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-5', gasReadings: [reading('2026-12-10T12:30:00.000Z')] }),
      h.storage,
    );
    const stale = await evaluateWorkflowTransition({ issue: { key: 'ROB-5' } }, h.deps);
    expect(stale.result).toBe(false);
    expect(stale.errorMessage).toMatch(/new atmospheric test/i);

    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-5', gasReadings: [reading('2026-12-10T13:45:00.000Z')] }),
      h.storage,
    );
    const fresh = await evaluateWorkflowTransition({ issue: { key: 'ROB-5' } }, h.deps);
    expect(fresh).toEqual({ result: true });
  });

  it('a test entered with yesterday\'s date (before midnight UTC) is accepted', async () => {
    const h = harness({ now: new Date('2026-12-10T00:05:00.000Z') });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5', status: 'PENDING' }), h.storage);
    const state = await recordGasReading(
      { issueKey: 'ROB-5', projectKey: P, reading: { ...GOOD, takenAt: '2026-12-09T23:50:00.000Z' } },
      h.deps,
    );
    expect(state.permit?.gasReadings?.at(-1)?.takenAt).toBe('2026-12-09T23:50:00.000Z');
  });
});

describe('Fail-safe sweep: the start gate holds on any missing or doubtful evidence', () => {
  it('blocks a LOTO permit with no isolation reference', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-7', hazards: ['ELECTRICAL_LOTO'], isolationReference: undefined, gasReadings: [] }),
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-7' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/isolation/i);
  });

  it('blocks a gas-gated permit with no test at all', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-7', gasReadings: [] }), h.storage);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-7' } }, h.deps);
    expect(res.result).toBe(false);
  });

  it('blocks a gas-gated permit whose only test predates the last Emergency Stop', async () => {
    const h = harness({ admin: true });
    await triggerEmergencyStop({ projectKey: P, reason: 'Drill', actorAccountId: 'u-adm' }, h.deps);
    await acknowledgeEmergencyStop({ projectKey: P, actorAccountId: 'u-adm', allClearNote: 'Drill over, all clear' }, h.deps);
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-7', gasReadings: [reading('2026-12-10T13:50:00.000Z')] }),
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-7' } }, h.deps);
    expect(res.result).toBe(false);
  });

  it('blocks when the project settings cannot be read', async () => {
    const h = harness();
    const broken = { ...h.storage, get: async () => { throw new Error('KVS down'); } };
    const res = await evaluateWorkflowTransition(
      { issue: { key: 'ROB-7' } },
      { ...h.deps, storage: broken },
    );
    expect(res.result).toBe(false);
  });

  it('preset switch revokes ISSUED permits the same way (configuration change)', async () => {
    const h = harness({ admin: true });
    await saveProjectSettings(P, 'DATA_CENTER', 30, h.storage);
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5', gasReadings: [reading('2026-12-10T13:50:00.000Z', LETHAL)] }), h.storage);
    await updateFacilityConfig({ projectKey: P, presetId: 'DATA_CENTER', bufferMinutes: 30 }, h.deps);
    expect((await stored(h.storage, 'ROB-5')).status).toBe('PENDING');
  });
});

describe('Independent review fixes (PR #15)', () => {
  it('MEDIUM-2: a lethal test entered late with an earlier time still revokes the ISSUED permit', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-5' }), h.storage);
    const state = await recordGasReading(
      {
        issueKey: 'ROB-5',
        projectKey: P,
        reading: { ...LETHAL, takenAt: '2026-12-10T13:40:00.000Z' },
      },
      h.deps,
    );
    expect(state.permit?.status).toBe('PENDING');
    expect(h.synced.some((x) => x.issueKey === 'ROB-5' && x.event === 'REVOKED')).toBe(true);
  });

  it('MEDIUM-3: panel load revokes a RESTRICTED ISSUED permit that only has a typed supervisor name', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-8',
        hazards: ['HOT_WORK'],
        mitigationNotes: 'Fire blankets, H2 monitor, watch',
        supervisorName: 'usuario2',
        supervisorSignOff: true,
      }),
      h.storage,
    );
    const state = await getIssuePermitState({ issueKey: 'ROB-8', projectKey: P }, h.deps);
    expect(state.permit?.status).toBe('PENDING');
    expect((await stored(h.storage, 'ROB-8')).revokedAt).toBe(NOW.toISOString());
  });

  it('MEDIUM-4: overlap advisories are redacted for issues the caller cannot see', () => {
    const DC = getFacilityPreset('DATA_CENTER');
    const a = permit({ issueKey: 'SEC-1', zoneId: 'DC_HALL_B', hazards: ['CONFINED_SPACE'], status: 'PENDING' });
    const b = permit({ issueKey: 'SEC-2', zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], status: 'PENDING' });
    const raw = evaluatePermit(b, [a, b], DC, { bufferMinutes: 30 });
    expect(raw.advisories?.[0]?.conflictingIssueKey).toBe('SEC-1');
    const red = redactEvaluationConflicts(raw, 'SEC-2', new Set(['SEC-2']));
    expect(red.advisories?.[0]?.conflictingIssueKey).toBe(RESTRICTED_ISSUE_KEY);
    expect(JSON.stringify(red.advisories)).not.toContain('SEC-1');
  });
});

describe('Second review fixes (PR #15)', () => {
  const base = { issueKey: 'ROB-20', projectKey: P, actorAccountId: 'u-req' };

  it('NEW-HIGH-1: a started ISSUED permit cannot move its window (the slot stays held)', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-20' }), h.storage);
    await expect(
      savePermitParameters(
        {
          ...base,
          zoneId: 'DC_UPS_ROOM',
          hazards: ['CONFINED_SPACE'],
          startTime: '2026-12-11T13:30:00.000Z',
          endTime: '2026-12-11T16:00:00.000Z',
        },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
    expect((await stored(h.storage, 'ROB-20')).status).toBe('ISSUED');
  });

  it('NEW-HIGH-1: a started ISSUED permit cannot change zone or drop a hazard', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-20', hazards: ['CONFINED_SPACE', 'HOT_WORK'] }),
      h.storage,
    );
    const p = await stored(h.storage, 'ROB-20');
    await expect(
      savePermitParameters(
        { ...base, zoneId: 'DC_HALL_B', hazards: p.hazards, startTime: p.startTime, endTime: p.endTime },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
    await expect(
      savePermitParameters(
        { ...base, zoneId: p.zoneId, hazards: ['CONFINED_SPACE'], startTime: p.startTime, endTime: p.endTime },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
  });

  it('NEW-HIGH-1: a permit revoked after its start cannot be rescheduled either', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-20', status: 'PENDING', issuedBy: undefined, revokedAt: '2026-12-10T13:45:00.000Z' }),
      h.storage,
    );
    await expect(
      applySafeWindow(
        { ...base, startTime: '2026-12-11T10:00:00.000Z', endTime: '2026-12-11T12:00:00.000Z' },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
  });

  it('an ISSUED permit that has not started yet can still be rescheduled (and drops to PENDING)', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-20', startTime: '2026-12-10T15:00:00.000Z', endTime: '2026-12-10T16:00:00.000Z' }),
      h.storage,
    );
    const p = await stored(h.storage, 'ROB-20');
    const saved = await savePermitParameters(
      { ...base, zoneId: p.zoneId, hazards: p.hazards, startTime: '2026-12-10T17:00:00.000Z', endTime: '2026-12-10T18:00:00.000Z' },
      h.deps,
    );
    expect(saved.permit?.status).toBe('PENDING');
  });
});

describe('Third review fixes (PR #15): work that started before its window counts as started', () => {
  const early = { startTime: '2026-12-10T15:00:00.000Z', endTime: '2026-12-10T17:00:00.000Z' };
  const base = { issueKey: 'ROB-30', projectKey: P, actorAccountId: 'u-req' };

  it('P1: an ISSUED permit whose ticket is In Progress before the window cannot be moved', async () => {
    const h = harness({ inProgress: ['ROB-30'] });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-30', ...early }), h.storage);
    await expect(
      savePermitParameters(
        { ...base, zoneId: 'DC_UPS_ROOM', hazards: ['CONFINED_SPACE'], startTime: '2026-12-11T15:00:00.000Z', endTime: '2026-12-11T17:00:00.000Z' },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
  });

  it('P1: the validator records the early start, which then blocks a move even if Jira says otherwise', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-30', ...early }), h.storage);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-30' } }, h.deps);
    expect(res.result).toBe(true);
    expect((await stored(h.storage, 'ROB-30')).workStartedAt).toBe(NOW.toISOString());
    await expect(
      applySafeWindow(
        { ...base, startTime: '2026-12-11T15:00:00.000Z', endTime: '2026-12-11T17:00:00.000Z' },
        h.deps,
      ),
    ).rejects.toThrow(/has started/);
  });

  it('P2: an early-started permit revoked by a bad gas test before its window still holds the zone', async () => {
    const h = harness({ inProgress: ['ROB-30'] });
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-30', zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], ...early }),
      h.storage,
    );
    const state = await recordGasReading({ issueKey: 'ROB-30', projectKey: P, reading: LETHAL }, h.deps);
    expect(state.permit?.status).toBe('PENDING');
    expect(state.permit?.workStartedAt).toBe(NOW.toISOString());
    const all = await listProjectPermits(P, h.storage);
    const cs = permit({
      issueKey: 'ROB-31',
      zoneId: 'DC_HALL_B',
      status: 'PENDING',
      startTime: '2026-12-10T14:05:00.000Z',
      endTime: '2026-12-10T14:45:00.000Z',
    });
    const ev = evaluatePermit(cs, [...all, cs], getFacilityPreset('DATA_CENTER'), { bufferMinutes: 30 });
    expect(ev.simopsStatus).toBe('PROHIBITED');
  });

  it('negative: with no early start, a not-yet-started ISSUED permit can still be moved', async () => {
    const h = harness();
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-30', ...early }), h.storage);
    const saved = await savePermitParameters(
      { ...base, zoneId: 'DC_UPS_ROOM', hazards: ['CONFINED_SPACE'], startTime: '2026-12-11T15:00:00.000Z', endTime: '2026-12-11T17:00:00.000Z' },
      h.deps,
    );
    expect(saved.permit?.status).toBe('PENDING');
    expect(saved.permit?.revokedAt).toBeUndefined();
    expect(saved.permit?.workStartedAt).toBeUndefined();
  });

  it('MEDIUM-1: editing the scope of a permit revoked before its start clears the old revocation (no phantom hold)', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-30', status: 'PENDING', issuedBy: undefined, revokedAt: '2026-12-10T10:00:00.000Z', ...early }),
      h.storage,
    );
    const saved = await savePermitParameters(
      { ...base, zoneId: 'DC_HALL_B', hazards: ['CONFINED_SPACE'], startTime: '2026-12-10T09:00:00.000Z', endTime: '2026-12-10T18:00:00.000Z' },
      h.deps,
    );
    expect(saved.permit?.revokedAt).toBeUndefined();
  });

  it('a started permit may widen its scope (add a hazard) and keeps holding the zone', async () => {
    const h = harness({ inProgress: ['ROB-30'] });
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-30' }), h.storage);
    const saved = await savePermitParameters(
      { ...base, zoneId: 'DC_UPS_ROOM', hazards: ['CONFINED_SPACE', 'ELECTRICAL_LOTO'], startTime: '2026-12-10T13:30:00.000Z', endTime: '2026-12-10T16:00:00.000Z' },
      h.deps,
    );
    expect(saved.permit?.status).toBe('PENDING');
    expect(saved.permit?.revokedAt).toBe(NOW.toISOString());
    expect(saved.permit?.workStartedAt).toBe(NOW.toISOString());
  });
});

describe('Fourth review fixes (PR #15)', () => {
  const DCF = getFacilityPreset('DATA_CENTER');
  const early = { startTime: '2026-12-10T15:00:00.000Z', endTime: '2026-12-10T17:00:00.000Z' };
  const shortReq = (key: string) =>
    permit({
      issueKey: key,
      zoneId: 'DC_HALL_B',
      status: 'PENDING',
      startTime: '2026-12-10T14:05:00.000Z',
      endTime: '2026-12-10T14:20:00.000Z',
    });

  it('HIGH-1 (probe A): a hold occupies the zone from the real start of work, not only its window', async () => {
    const h = harness({ inProgress: ['ROB-40'] });
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-40', zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], ...early }),
      h.storage,
    );
    await recordGasReading({ issueKey: 'ROB-40', projectKey: P, reading: LETHAL }, h.deps);
    const all = await listProjectPermits(P, h.storage);
    const cs = shortReq('ROB-41');
    const ev = evaluatePermit(cs, [...all, cs], DCF, { bufferMinutes: 30 });
    expect(ev.simopsStatus).toBe('PROHIBITED');
  });

  it('HIGH-1 (probe A2): an ISSUED permit that started early occupies the zone from that start', () => {
    const hot = permit({
      issueKey: 'ROB-40',
      zoneId: 'DC_HALL_B',
      hazards: ['HOT_WORK'],
      workStartedAt: '2026-12-10T13:55:00.000Z',
      ...early,
    });
    const cs = shortReq('ROB-41');
    const ev = evaluatePermit(cs, [hot, cs], DCF, { bufferMinutes: 30 });
    expect(ev.simopsStatus).toBe('PROHIBITED');
  });

  it('HIGH-2 (probe D): a hot-work permit closed as completed cannot be reused during its fire watch', async () => {
    const h = harness({ now: new Date('2026-12-10T14:10:00.000Z') });
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-42',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        status: 'CANCELLED',
        closeReason: 'COMPLETED',
        closedAt: '2026-12-10T14:00:00.000Z',
      }),
      h.storage,
    );
    await expect(
      savePermitParameters(
        {
          issueKey: 'ROB-42',
          projectKey: P,
          zoneId: 'DC_HALL_B',
          hazards: ['HOT_WORK'],
          startTime: '2026-12-11T10:00:00.000Z',
          endTime: '2026-12-11T12:00:00.000Z',
          actorAccountId: 'u-req',
        },
        h.deps,
      ),
    ).rejects.toThrow(/fire watch until 2026-12-10 14:30 UTC/);
  });

  it('MEDIUM-1 (probe B): the start stamp re-reads the record and never writes over a revocation', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-43', status: 'PENDING', issuedBy: undefined, revokedAt: NOW.toISOString(), ...early }),
      h.storage,
    );
    const out = await stampWorkStarted(P, 'ROB-43', h.storage, NOW.toISOString());
    expect(out?.status).toBe('PENDING');
    const after = await stored(h.storage, 'ROB-43');
    expect(after.status).toBe('PENDING');
    expect(after.workStartedAt).toBeUndefined();
  });

  it('LOW-1: a revocation when Jira cannot report the status counts the work as possibly started', async () => {
    const h = harness({ admin: true });
    const jira = { ...h.jira, fetchIssuesStatusMap: async () => ({}) };
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-44', ...early }), h.storage);
    await triggerEmergencyStop({ projectKey: P, reason: '', actorAccountId: 'u-adm' }, { ...h.deps, jira });
    expect((await stored(h.storage, 'ROB-44')).workStartedAt).toBe(NOW.toISOString());
  });

  it('LOW-2: work started early can be closed as completed', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-45', workStartedAt: '2026-12-10T13:50:00.000Z', ...early }),
      h.storage,
    );
    const res = await closePermit({ issueKey: 'ROB-45', projectKey: P, actorAccountId: 'u-iss' }, h.deps);
    expect(res.permit?.status).toBe('CANCELLED');
  });
});

describe('Fifth review fix (PR #15): a permit that starts early is checked from its real start', () => {
  const DCF = getFacilityPreset('DATA_CENTER');
  const entry = () =>
    permit({
      issueKey: 'ROB-52',
      zoneId: 'DC_HALL_B',
      hazards: ['CONFINED_SPACE'],
      startTime: '2026-12-10T13:30:00.000Z',
      endTime: '2026-12-10T14:25:00.000Z',
    });
  const hot = (over: Partial<PermitRecord> = {}) =>
    permit({
      issueKey: 'ROB-50',
      zoneId: 'DC_HALL_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-10T14:56:00.000Z',
      endTime: '2026-12-10T17:00:00.000Z',
      ...over,
    });

  it('F3: the validator refuses an early start on top of an ISSUED neighbor still in the zone', async () => {
    const h = harness();
    await upsertProjectPermit(P, entry(), h.storage);
    await upsertProjectPermit(P, hot(), h.storage);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-50' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/ROB-52/);
    expect((await stored(h.storage, 'ROB-50')).workStartedAt).toBeUndefined();
  });

  it('F: the re-check revokes the permit that started early, not the neighbor already in the zone', async () => {
    const h = harness();
    await upsertProjectPermit(P, entry(), h.storage);
    await upsertProjectPermit(P, hot({ workStartedAt: NOW.toISOString() }), h.storage);
    const all = await listProjectPermits(P, h.storage);
    const evHot = evaluatePermit(all.find((p) => p.issueKey === 'ROB-50')!, all, DCF, { bufferMinutes: 30 });
    expect(evHot.simopsStatus).toBe('PROHIBITED');
    const settings = await getProjectSettings(P, h.storage);
    const out = await revokeIssuedPermitsThatLostClearance({
      projectKey: P,
      storage: h.storage,
      jira: h.jira,
      facility: DCF,
      settings: { ...settings, presetId: 'DATA_CENTER', bufferMinutes: 30 },
      now: NOW,
      stop: null,
      actorLabel: undefined,
      context: 'test',
    });
    expect(out.revokedKeys).toEqual(['ROB-50']);
    expect((await stored(h.storage, 'ROB-52')).status).toBe('ISSUED');
  });

  it('the same early start is allowed when the zone is free', async () => {
    const h = harness();
    await upsertProjectPermit(P, hot(), h.storage);
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-50' } }, h.deps);
    expect(res.result).toBe(true);
  });
});

describe('Sixth review fix (PR #15): an early start is checked against revoked permits still holding their slot', () => {
  it('ES: hot work cannot start early on top of an entry revoked by an Emergency Stop while in progress', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-62',
        zoneId: 'DC_HALL_B',
        hazards: ['CONFINED_SPACE'],
        status: 'PENDING',
        issuedBy: undefined,
        startTime: '2026-12-10T13:30:00.000Z',
        endTime: '2026-12-10T14:25:00.000Z',
        workStartedAt: '2026-12-10T13:30:00.000Z',
        revokedAt: '2026-12-10T13:50:00.000Z',
      }),
      h.storage,
    );
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-60',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T14:56:00.000Z',
        endTime: '2026-12-10T17:00:00.000Z',
      }),
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-60' } }, h.deps);
    expect(res.result).toBe(false);
    expect(res.errorMessage).toMatch(/ROB-62/);
    expect((await stored(h.storage, 'ROB-60')).workStartedAt).toBeUndefined();
  });
});

describe('Seventh review notes (PR #15)', () => {
  it('MEDIUM-1: an early start fails closed when the slice cannot be checked (bad neighbor data)', async () => {
    const h = harness();
    await upsertProjectPermit(
      P,
      permit({
        issueKey: 'ROB-62',
        zoneId: 'DC_HALL_B',
        hazards: ['CONFINED_SPACE'],
        status: 'PENDING',
        issuedBy: undefined,
        startTime: '2026-12-10T13:30:00.000Z',
        endTime: '2026-12-10T14:25:00.000Z',
        workStartedAt: '2026-12-10T13:30:00.000Z',
        revokedAt: '2026-12-10T13:50:00.000Z',
      }),
      h.storage,
    );
    await upsertProjectPermit(P, permit({ issueKey: 'ROB-69', status: 'PENDING', zoneId: 'NO_SUCH_ZONE' }), h.storage);
    await upsertProjectPermit(
      P,
      permit({ issueKey: 'ROB-60', zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], startTime: '2026-12-10T14:56:00.000Z', endTime: '2026-12-10T17:00:00.000Z' }),
      h.storage,
    );
    const res = await evaluateWorkflowTransition({ issue: { key: 'ROB-60' } }, h.deps);
    expect(res.result).toBe(false);
  });

  it('the server refuses a permit with no hazard class', async () => {
    const h = harness();
    await expect(
      savePermitParameters(
        {
          issueKey: 'ROB-70',
          projectKey: P,
          zoneId: 'DC_HALL_B',
          hazards: [],
          startTime: '2026-12-10T15:00:00.000Z',
          endTime: '2026-12-10T16:00:00.000Z',
          actorAccountId: 'u-req',
        },
        h.deps,
      ),
    ).rejects.toThrow(/at least one hazard/);
  });
});
