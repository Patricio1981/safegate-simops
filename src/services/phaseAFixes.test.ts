import { describe, expect, it } from 'vitest';
import { evaluatePermit, getFacilityPreset, getRequiredChecklist, PermitRecord } from '../core';
import { cleanBridgeErrorMessage, formatLocalWindowPreview } from '../frontend/timeUtils';
import {
  acknowledgeEmergencyStop,
  approveAndIssuePermit,
  classifyGovernanceWarning,
  computeGovernanceWarning,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  getProjectSettings,
  inferDraftFromIssueTitle,
  JiraSyncAdapter,
  JiraSyncOptions,
  saveChecklistProgress,
  savePermitParameters,
  saveProjectSettings,
  triggerEmergencyStop,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import { evaluateWorkflowTransition } from './workflowValidator';

const NOW = new Date('2026-12-04T08:00:00.000Z');
const FUTURE_START = '2026-12-04T12:00:00.000Z';
const FUTURE_END = '2026-12-04T14:00:00.000Z';

describe('Fase A governance, audit, start-window policy, and UX invariants', () => {
  it('defaults unconfigured projects to DATA_CENTER preset with FLEXIBLE start-window policy', async () => {
    const storage = createMemoryStorageAdapter();
    const settings = await getProjectSettings('NEWPROJ', storage);
    expect(settings.presetId).toBe('DATA_CENTER');
    expect(settings.startWindowPolicy).toBe('FLEXIBLE');
    expect(settings.allowSingleUserAdminOverride).toBe(false);
  });

  it('logs REVOKED audit comment when editing scope of an ISSUED permit and never invents Operations Crew', async () => {
    const storage = createMemoryStorageAdapter();
    const auditEvents: Array<{ event?: JiraSyncOptions['auditEvent']; zoneName?: string; note?: string }> = [];
    const baseJira = createNoopJiraSyncAdapter();
    const jira: JiraSyncAdapter = {
      ...baseJira,
      async fetchIssue(issueKey) {
        return {
          issueKey,
          projectKey: 'BIO',
          summary: 'Crane Lift',
          statusName: 'In Progress',
          statusCategoryKey: 'indeterminate',
          labels: [],
          assigneeDisplayName: 'Supervisor',
        };
      },
      async syncPermitState(issueKey, permit, evaluation, options) {
        if (options?.auditEvent) {
          auditEvents.push({
            event: options.auditEvent,
            zoneName: options.zoneName,
            note: options.note,
          });
        }
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };
    const deps = { storage, jira, now: () => NOW };
    const craneChecklist = getRequiredChecklist(['OVERHEAD_CRANE']).map((c) => c.id);

    const saved = await savePermitParameters(
      {
        issueKey: 'BIO-1',
        projectKey: 'BIO',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['OVERHEAD_CRANE'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        team: '',
        completedChecklistIds: craneChecklist,
        actorAccountId: 'req-1',
      },
      deps,
    );
    expect(saved.permit?.team).toBe('');

    const issued = await approveAndIssuePermit(
      {
        issueKey: 'BIO-1',
        projectKey: 'BIO',
        completedChecklistIds: craneChecklist,
        actorAccountId: 'sup-2',
      },
      deps,
    );
    expect(issued.approved).toBe(true);
    expect(auditEvents.at(-1)?.zoneName).toContain('Rooftop');

    // Scope edit while ISSUED and In Progress must revoke AND post REVOKED audit event
    const edited = await savePermitParameters(
      {
        issueKey: 'BIO-1',
        projectKey: 'BIO',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['OVERHEAD_CRANE', 'HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        team: '',
        completedChecklistIds: craneChecklist,
        actorAccountId: 'req-1',
      },
      deps,
    );
    expect(edited.permit?.status).toBe('PENDING');
    expect(auditEvents.at(-1)?.event).toBe('REVOKED');
    expect(auditEvents.at(-1)?.note).toContain('Permit REVOKED from ISSUED to PENDING');
  });

  it('enforces Start-Window Policy in workflow validator and always surfaces early-start governance warnings', async () => {
    const storage = createMemoryStorageAdapter();
    const ndtChecklist = getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id);
    const permit: PermitRecord = {
      id: 'DC-10',
      issueKey: 'DC-10',
      title: 'Pressure Test',
      zoneId: 'DC_GEN_YARD',
      hazards: ['PRESSURE_NDT'],
      startTime: FUTURE_START, // 12:00 UTC (4h after NOW 08:00 UTC)
      endTime: FUTURE_END,
      status: 'ISSUED',
      completedChecklistIds: ndtChecklist,
    };
    await upsertProjectPermit('DC', permit, storage);

    // Default FLEXIBLE: validator passes, governance alert warns early start
    const flexResult = await evaluateWorkflowTransition(
      { issue: { key: 'DC-10' } },
      { storage, now: () => NOW },
    );
    expect(flexResult.result).toBe(true);

    const evalRes = evaluatePermit(permit, [permit], getFacilityPreset('DATA_CENTER'));
    const earlyWarning = computeGovernanceWarning(
      permit,
      evalRes,
      {
        issueKey: 'DC-10',
        projectKey: 'DC',
        summary: 'Pressure Test',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: [],
        assigneeDisplayName: null,
      },
      NOW,
      { startWindowPolicy: 'FLEXIBLE', zoneName: 'Standby Generator Yard' },
    );
    expect(earlyWarning).toContain('before the authorized permit window opens');
    expect(earlyWarning).toContain('Standby Generator Yard');

    // STRICT_15M: blocks 4h early, allows 10m early
    await saveProjectSettings('DC', 'DATA_CENTER', 30, storage, {
      startWindowPolicy: 'STRICT_15M',
    });
    const strictBlocked = await evaluateWorkflowTransition(
      { issue: { key: 'DC-10' } },
      { storage, now: () => NOW },
    );
    expect(strictBlocked.result).toBe(false);
    expect(strictBlocked.errorMessage).toContain('opens at');
    expect((strictBlocked.errorMessage ?? '').length).toBeLessThanOrEqual(165);

    const strictAllowedWithinGrace = await evaluateWorkflowTransition(
      { issue: { key: 'DC-10' } },
      { storage, now: () => new Date('2026-12-04T11:50:00.000Z') },
    );
    expect(strictAllowedWithinGrace.result).toBe(true);
  });

  it('requires justification reason for Single-User Admin Override, exposes sanitized configAudit, and clears PROHIBITED from expired governance alerts', async () => {
    const storage = createMemoryStorageAdapter();
    const baseJira = createNoopJiraSyncAdapter();
    const jira: JiraSyncAdapter = {
      ...baseJira,
      async fetchCurrentUserDisplayName() {
        return 'Elena Director';
      },
      async fetchIssuesStatusMap(keys) {
        const map: Record<string, { statusName: string; statusCategoryKey: string }> = {};
        for (const k of keys) {
          map[k] = { statusName: 'In Progress', statusCategoryKey: 'indeterminate' };
        }
        return map;
      },
    };
    const deps = { storage, jira, now: () => NOW };

    // Enabling override without reason fails closed
    await expect(
      updateFacilityConfig(
        {
          projectKey: 'AUD',
          presetId: 'DATA_CENTER',
          allowSingleUserAdminOverride: true,
          actorAccountId: 'acct-elena-secret',
        },
        deps,
      ),
    ).rejects.toThrow(/justification reason/i);

    const updated = await updateFacilityConfig(
      {
        projectKey: 'AUD',
        presetId: 'DATA_CENTER',
        bufferMinutes: 60,
        startWindowPolicy: 'STRICT_30M',
        allowSingleUserAdminOverride: true,
        overrideReason: 'Weekend maintenance single-supervisor coverage',
        actorAccountId: 'acct-elena-secret',
      },
      deps,
    );
    expect(updated.configAudit).toHaveLength(1);
    expect(updated.configAudit?.[0]).toMatchObject({
      actorDisplayName: 'Elena Director',
      nextStartWindowPolicy: 'STRICT_30M',
      nextAllowSingleUserAdminOverride: true,
      overrideReason: 'Weekend maintenance single-supervisor coverage',
    });
    expect(JSON.stringify(updated.configAudit)).not.toContain('acct-elena-secret');

    // Expired colliding PENDING permit in In Progress reports simopsStatus INVALID (not PROHIBITED)
    await upsertProjectPermit(
      'AUD',
      {
        id: 'AUD-1',
        issueKey: 'AUD-1',
        title: 'Expired crane',
        zoneId: 'DC_ROOF_CHILLER',
        hazards: ['OVERHEAD_CRANE'],
        startTime: '2026-12-03T10:00:00.000Z',
        endTime: '2026-12-03T12:00:00.000Z',
        status: 'ISSUED',
        completedChecklistIds: getRequiredChecklist(['OVERHEAD_CRANE']).map((c) => c.id),
      },
      storage,
    );
    await upsertProjectPermit(
      'AUD',
      {
        id: 'AUD-2',
        issueKey: 'AUD-2',
        title: 'Expired LOTO under crane',
        zoneId: 'DC_HALL_A',
        hazards: ['ELECTRICAL_LOTO'],
        startTime: '2026-12-03T10:30:00.000Z',
        endTime: '2026-12-03T12:30:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );
    const room = await getControlRoomState({ projectKey: 'AUD' }, deps);
    const alert2 = room.governanceAlerts.find((a) => a.issueKey === 'AUD-2');
    expect(alert2).toBeDefined();
    expect(alert2?.simopsStatus).toBe('INVALID');
    expect(alert2?.message).toContain('window expired');
  });

  it('uses human-readable checklist labels in blockReasons, suppresses redundant safeWindows for pure intrinsic restrictions, and strips Forge error prefixes', async () => {
    const storage = createMemoryStorageAdapter();
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: () => NOW };

    // DC_UPS_ROOM HOT_WORK is intrinsically RESTRICTED with zero neighbor permits
    const state = await savePermitParameters(
      {
        issueKey: 'DC-99',
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        actorAccountId: 'u-1',
      },
      deps,
    );
    expect(state.evaluation?.simopsStatus).toBe('RESTRICTED');
    expect(state.evaluation?.conflicts[0]?.source).toBe('INTRINSIC_ZONE');
    expect(state.safeWindows).toEqual([]);
    expect(state.evaluation?.blockReasons.join(' ')).not.toContain('hw_gas_test');
    expect(state.evaluation?.blockReasons.join(' ')).toContain('0% LEL');

    const reloaded = await getIssuePermitState(
      { issueKey: 'DC-99', projectKey: 'DC', actorAccountId: 'u-1' },
      deps,
    );
    expect(reloaded.safeWindows).toEqual([]);

    expect(
      cleanBridgeErrorMessage(
        new Error('There was an error invoking the function - Access denied.'),
      ),
    ).toBe('Access denied.');
    const localPreview = formatLocalWindowPreview(FUTURE_START, FUTURE_END);
    expect(localPreview).toMatch(/^\d{4}-\d{2}-\d{2} /);
  });

  it('A13 & A14: reports truthful Strict-without-validator message and separates 3 governance alert categories', () => {
    const dc = getFacilityPreset('DATA_CENTER');
    const permit: PermitRecord = {
      id: 'EVSG-1',
      issueKey: 'EVSG-1',
      title: 'Early start work',
      zoneId: 'DC_GEN_YARD',
      hazards: ['PRESSURE_NDT'],
      startTime: FUTURE_START,
      endTime: FUTURE_END,
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id),
    };
    const evalRes = evaluatePermit(permit, [permit], dc);

    // A13: Strict policy on while Jira is In Progress early -> truthful message explaining missing validator
    const strictEarly = classifyGovernanceWarning(
      permit,
      evalRes,
      {
        issueKey: 'EVSG-1',
        projectKey: 'EVSG',
        summary: 'Early start work',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: [],
        assigneeDisplayName: null,
      },
      NOW,
      { startWindowPolicy: 'STRICT_15M', zoneName: 'Standby Generator Yard' },
    );
    expect(strictEarly?.category).toBe('EARLY_START');
    expect(strictEarly?.message).toContain(
      'Strict policy is on, but this workflow transition has no SafeGate validator',
    );

    // A14: Revoked while in progress (permit carries revokedAt) -> REVOKED_IN_PROGRESS
    const revokedWarning = classifyGovernanceWarning(
      { ...permit, status: 'PENDING', revokedAt: '2026-12-03T07:00:00.000Z' },
      evalRes,
      {
        issueKey: 'EVSG-1',
        projectKey: 'EVSG',
        summary: 'Early start work',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: ['simops-invalidated'],
        assigneeDisplayName: null,
      },
      NOW,
    );
    expect(revokedWarning?.category).toBe('REVOKED_IN_PROGRESS');

    // A14: Pending without issued permit -> NO_ISSUED_PERMIT
    const unissuedWarning = classifyGovernanceWarning(
      { ...permit, status: 'PENDING' },
      evalRes,
      {
        issueKey: 'EVSG-1',
        projectKey: 'EVSG',
        summary: 'Early start work',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: [],
        assigneeDisplayName: null,
      },
      NOW,
    );
    expect(unissuedWarning?.category).toBe('NO_ISSUED_PERMIT');
  });

  it('A15: persists checklist progress in KVS across reload and returns reset notice on scope change', async () => {
    const storage = createMemoryStorageAdapter();
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: () => NOW };
    const hotItems = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

    await savePermitParameters(
      {
        issueKey: 'CHK-1',
        projectKey: 'CHK',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        actorAccountId: 'u-1',
      },
      deps,
    );

    await saveChecklistProgress(
      {
        issueKey: 'CHK-1',
        projectKey: 'CHK',
        // Items 2 and 3: since v3.8.3 (E13) the gas-test item needs a recorded test first.
        completedChecklistIds: [hotItems[1], hotItems[2]],
        actorAccountId: 'u-1',
        baseScope: { zoneId: 'DC_HALL_B', hazards: ['HOT_WORK'], startTime: FUTURE_START, endTime: FUTURE_END },
      },
      deps,
    );

    const reloaded = await getIssuePermitState(
      { issueKey: 'CHK-1', projectKey: 'CHK', actorAccountId: 'u-1' },
      deps,
    );
    expect(reloaded.permit?.completedChecklistIds).toEqual([hotItems[1], hotItems[2]]);

    // Scope change resets checklist and returns checklistResetNotice
    const resaved = await savePermitParameters(
      {
        issueKey: 'CHK-1',
        projectKey: 'CHK',
        zoneId: 'DC_HALL_A',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: [hotItems[0], hotItems[1]],
        actorAccountId: 'u-1',
      },
      deps,
    );
    expect(resaved.permit?.completedChecklistIds).toEqual([]);
    expect(resaved.checklistResetNotice).toBe('Checklist reset because the permit scope changed.');
  });

  it('A18: detects Spanish hazard keywords with diacritics normalized', () => {
    const dc = getFacilityPreset('DATA_CENTER');
    expect(inferDraftFromIssueTitle('Soldadura reparación línea FCC', dc, [], NOW).hazards).toContain(
      'HOT_WORK',
    );
    expect(inferDraftFromIssueTitle('Purga de línea de hidrocarburo en brida', dc, [], NOW).hazards).toContain(
      'FLAMMABLE_LINE',
    );
    expect(inferDraftFromIssueTitle('Ingreso a espacio confinado en tanque', dc, [], NOW).hazards).toContain(
      'CONFINED_SPACE',
    );
    expect(inferDraftFromIssueTitle('Bloqueo eléctrico en tablero de subestación', dc, [], NOW).hazards).toContain(
      'ELECTRICAL_LOTO',
    );
    expect(inferDraftFromIssueTitle('Izaje con puente grúa y eslinga', dc, [], NOW).hazards).toContain(
      'OVERHEAD_CRANE',
    );
    expect(inferDraftFromIssueTitle('Prueba hidráulica y radiografía industrial', dc, [], NOW).hazards).toContain(
      'PRESSURE_NDT',
    );
  });

  it('A20: Emergency Stop rejects non-admin, revokes all ISSUED permits idempotently, audits, and requires admin acknowledge', async () => {
    const storage = createMemoryStorageAdapter();
    const syncCalls: Array<{ issueKey: string; options?: JiraSyncOptions }> = [];
    const baseJira = createNoopJiraSyncAdapter();
    let isAdmin = false;
    const jira: JiraSyncAdapter = {
      ...baseJira,
      checkProjectPermission: async (_projectKey, perm) =>
        perm === 'ADMINISTER_PROJECTS' ? isAdmin : true,
      fetchCurrentUserDisplayName: async () => 'Safety Officer',
      syncPermitState: async (issueKey, _permit, _evaluation, options) => {
        syncCalls.push({ issueKey, options });
        return { synced: true, labelsApplied: ['simops-invalidated'], propertySynced: true, commentPosted: true };
      },
    };
    const deps = { storage, jira, now: () => NOW };

    const checklistIds = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);
    await upsertProjectPermit(
      'ESTOP',
      {
        id: 'ESTOP-1',
        issueKey: 'ESTOP-1',
        title: 'Issued hot work',
        zoneId: 'DC_HALL_B',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        status: 'ISSUED',
        completedChecklistIds: checklistIds,
        supervisorSignOff: true,
        issuedBy: 'Approver B',
      },
      storage,
    );
    await upsertProjectPermit(
      'ESTOP',
      {
        id: 'ESTOP-2',
        issueKey: 'ESTOP-2',
        title: 'Pending permit untouched',
        zoneId: 'DC_HALL_A',
        hazards: ['ELECTRICAL_LOTO'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );

    // Non-admin must be rejected
    await expect(
      triggerEmergencyStop(
        { projectKey: 'ESTOP', reason: 'Gas leak alarm', actorAccountId: 'u-nonadmin' },
        deps,
      ),
    ).rejects.toThrow(/ADMINISTER_PROJECTS|permission/i);

    // Admin with empty reason must be rejected
    isAdmin = true;
    await expect(
      triggerEmergencyStop({ projectKey: 'ESTOP', reason: '   ', actorAccountId: 'u-admin' }, deps),
    ).rejects.toThrow(/reason is required/i);

    // Admin triggers Emergency Stop
    const first = await triggerEmergencyStop(
      { projectKey: 'ESTOP', reason: 'Site gas alarm in Hall B', actorAccountId: 'u-admin' },
      deps,
    );
    expect(first.revokedIssueKeys).toEqual(['ESTOP-1']);
    expect(first.emergencyStop.active).toBe(true);
    expect(first.controlRoom.emergencyStop?.active).toBe(true);
    const revokedPermit = first.controlRoom.permits.find((p) => p.issueKey === 'ESTOP-1');
    expect(revokedPermit?.status).toBe('PENDING');
    expect(revokedPermit?.completedChecklistIds).toEqual([]);
    expect(revokedPermit?.issuedBy).toBeUndefined();
    expect(syncCalls).toHaveLength(1);
    expect(syncCalls[0].options?.auditEvent).toBe('REVOKED');
    expect(syncCalls[0].options?.note).toContain('Permit REVOKED — Emergency Stop: Site gas alarm in Hall B');
    expect(first.controlRoom.configAudit?.[0]?.eventType).toBe('EMERGENCY_STOP');
    expect(first.controlRoom.configAudit?.[0]?.revokedIssueKeys).toEqual(['ESTOP-1']);

    // Idempotent second call: 0 additional revocations
    const second = await triggerEmergencyStop(
      { projectKey: 'ESTOP', reason: 'Repeated alarm check', actorAccountId: 'u-admin' },
      deps,
    );
    expect(second.revokedIssueKeys).toEqual([]);

    // Acknowledge / resume clears banner without re-issuing permits
    const ack = await acknowledgeEmergencyStop(
      { projectKey: 'ESTOP', actorAccountId: 'u-admin' },
      deps,
    );
    expect(ack.controlRoom.emergencyStop).toBeNull();
    expect(ack.controlRoom.permits.find((p) => p.issueKey === 'ESTOP-1')?.status).toBe('PENDING');
    expect(ack.controlRoom.configAudit?.[0]?.eventType).toBe('EMERGENCY_STOP_ACKNOWLEDGED');
  });

  it('A21: classifies expired ISSUED permit still In Progress as WINDOW_ENDED_IN_PROGRESS', () => {
    const dc = getFacilityPreset('DATA_CENTER');
    const expiredIssued: PermitRecord = {
      id: 'END-1',
      issueKey: 'END-1',
      title: 'Overrun shift permit',
      zoneId: 'DC_HALL_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-04T04:00:00.000Z',
      endTime: '2026-12-04T07:30:00.000Z',
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
    };
    const evalRes = evaluatePermit(expiredIssued, [expiredIssued], dc, { bufferMinutes: 30 });
    const warning = classifyGovernanceWarning(
      expiredIssued,
      evalRes,
      {
        issueKey: 'END-1',
        projectKey: 'END',
        summary: 'Overrun shift permit',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: [],
        assigneeDisplayName: null,
      },
      NOW,
      { zoneName: 'Server Hall B' },
    );
    expect(warning?.category).toBe('WINDOW_ENDED_IN_PROGRESS');
    expect(warning?.message).toContain('Permit window ended at 07:30 UTC');
    expect(warning?.message).toContain('revalidate');
  });
});
