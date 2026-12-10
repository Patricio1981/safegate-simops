import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, PermitRecord } from '../core';
import { buildSavePermitInput } from '../resolvers';
import {
  checkPermitSafetyAction,
  findSafeWindowAction,
  getSiteSafetyBriefingAction,
} from '../rovo/actions';
import {
  applySafeWindow,
  approveAndIssuePermit,
  computeDesiredLabels,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  DEMO_REQUESTER_SENTINEL,
  fetchIssuesVisibilityWithRequester,
  getIssuePermitState,
  JiraSyncAdapter,
  JiraSyncOptions,
  savePermitParameters,
  saveProjectSettings,
  seedDemoFacility,
  selectDefaultIssueTypeId,
  signOffAsSupervisor,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import { evaluateWorkflowTransition } from './workflowValidator';

const FIXED_NOW = () => new Date('2026-12-10T08:00:00Z');
const FUTURE_START = '2026-12-10T10:00:00Z';
const FUTURE_END = '2026-12-10T12:00:00Z';
const RESCHED_START = '2026-12-10T14:00:00Z';
const RESCHED_END = '2026-12-10T16:00:00Z';

describe('Four-Eyes separation of duties, visibility guards, and live KPI expiry', () => {
  it('enforces full Four-Eyes (requester + scope editor + admin toggle + demo sentinel + readable audit)', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const auditLogs: Array<{
      event?: JiraSyncOptions['auditEvent'];
      actor?: string;
      note?: string;
      requesterLabel?: string;
    }> = [];

    let currentUserDisplay = 'Alice Requester';
    let isAdminUser = false;

    const baseJira = createNoopJiraSyncAdapter();
    const jira: JiraSyncAdapter = {
      ...baseJira,
      async checkProjectPermission(_projectKey, permission) {
        if (permission === 'ADMINISTER_PROJECTS') return isAdminUser;
        return true;
      },
      async fetchCurrentUserDisplayName() {
        return currentUserDisplay;
      },
      async syncPermitState(issueKey, permit, evaluation, options) {
        if (options?.auditEvent) {
          auditLogs.push({
            event: options.auditEvent,
            actor: options.actorName,
            note: options.note,
            requesterLabel: permit.requestedByDisplayName,
          });
        }
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };
    await saveProjectSettings('OPS', 'ENERGY_PLANT', 30, storage);
    const ndtChecklist = getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id);

    // (f) Demo sentinel sent in resolver payload is ignored; actorAccountId comes strictly from context
    const resolverInput = buildSavePermitInput({
      payload: {
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: ndtChecklist,
        requestedBy: DEMO_REQUESTER_SENTINEL,
        requestedByAccountId: DEMO_REQUESTER_SENTINEL,
        actorAccountId: DEMO_REQUESTER_SENTINEL,
      },
      context: {
        accountId: 'user-a',
        extension: { issue: { key: 'OPS-100' }, project: { key: 'OPS' } },
      },
    });
    expect(resolverInput.actorAccountId).toBe('user-a');
    expect((resolverInput as Record<string, unknown>).requestedBy).toBeUndefined();

    // User A creates permit
    currentUserDisplay = 'Alice Requester';
    const createdByA = await savePermitParameters(resolverInput, deps);
    expect(createdByA.permit?.requestedByAccountId).toBe('user-a');
    expect(createdByA.permit?.requestedByDisplayName).toBe('Alice Requester');

    // (a) Auto-approval by A blocked (even if A is Project Admin, because project toggle is OFF by default)
    isAdminUser = true;
    const selfBlocked = await approveAndIssuePermit(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-a',
        allowSelfApprovalOverride: true,
      },
      deps,
    );
    expect(selfBlocked.approved).toBe(false);
    expect(selfBlocked.permit?.status).toBe('PENDING');

    // (b) User B edits scope -> B cannot approve, AND original requester A still cannot approve
    isAdminUser = false;
    currentUserDisplay = 'Bob ScopeEditor';
    const editedByB = await savePermitParameters(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: RESCHED_START,
        endTime: RESCHED_END,
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-b',
      },
      deps,
    );
    expect(editedByB.permit?.requestedByAccountId).toBe('user-a');
    expect(editedByB.permit?.lastScopeEditedByAccountId).toBe('user-b');

    const bApproveBlocked = await approveAndIssuePermit(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-b',
      },
      deps,
    );
    expect(bApproveBlocked.approved).toBe(false);

    // Also verify applySafeWindow records scope editor for Four-Eyes
    currentUserDisplay = 'Dan Rescheduler';
    const rescheduledByD = await applySafeWindow(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        startTime: '2026-12-10T17:00:00Z',
        endTime: '2026-12-10T19:00:00Z',
        actorAccountId: 'user-d',
      },
      deps,
    );
    expect(rescheduledByD.rescheduled).toBe(true);
    expect(rescheduledByD.permit?.lastScopeEditedByAccountId).toBe('user-d');
    const dApproveBlocked = await approveAndIssuePermit(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-d',
      },
      deps,
    );
    expect(dApproveBlocked.approved).toBe(false);

    // (c) Independent user C approves -> OK + audit carries readable C and A names
    currentUserDisplay = 'Carol SafetyOfficer';
    const cApproved = await approveAndIssuePermit(
      {
        issueKey: 'OPS-100',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-c',
      },
      deps,
    );
    expect(cApproved.approved).toBe(true);
    expect(cApproved.permit?.status).toBe('ISSUED');
    expect(cApproved.permit?.issuedBy).toBe('Carol SafetyOfficer');
    expect(auditLogs.at(-1)).toMatchObject({
      event: 'ISSUED',
      actor: 'Carol SafetyOfficer',
      requesterLabel: 'Alice Requester',
    });

    // Non-admin cannot enable the project-level single-user admin override toggle
    isAdminUser = false;
    await expect(
      updateFacilityConfig(
        {
          projectKey: 'OPS',
          presetId: 'ENERGY_PLANT',
          allowSingleUserAdminOverride: true,
          actorAccountId: 'user-b',
        },
        deps,
      ),
    ).rejects.toThrow(/ADMINISTER_PROJECTS/);

    // Admin enables the toggle
    isAdminUser = true;
    await updateFacilityConfig(
      {
        projectKey: 'OPS',
        presetId: 'ENERGY_PLANT',
        allowSingleUserAdminOverride: true,
        overrideReason: 'Emergency night shift coverage',
        actorAccountId: 'admin-e',
      },
      deps,
    );

    // Create fresh permit for (d) and (e)
    currentUserDisplay = 'NonAdmin Requester';
    isAdminUser = false;
    await savePermitParameters(
      {
        issueKey: 'OPS-101',
        projectKey: 'OPS',
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-nonadmin',
      },
      deps,
    );

    // (d) Non-admin with toggle ON -> STILL BLOCKED
    const nonAdminBlocked = await approveAndIssuePermit(
      {
        issueKey: 'OPS-101',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'user-nonadmin',
        allowSelfApprovalOverride: true,
      },
      deps,
    );
    expect(nonAdminBlocked.approved).toBe(false);

    // (e) Admin requester with toggle ON -> OK & audited with ADMIN_SELF_APPROVAL_OVERRIDE
    isAdminUser = true;
    currentUserDisplay = 'Admin SoloIssuer';
    await savePermitParameters(
      {
        issueKey: 'OPS-102',
        projectKey: 'OPS',
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: '2026-12-10T20:00:00Z',
        endTime: '2026-12-10T22:00:00Z',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'admin-e',
      },
      deps,
    );
    const adminApproved = await approveAndIssuePermit(
      {
        issueKey: 'OPS-102',
        projectKey: 'OPS',
        completedChecklistIds: ndtChecklist,
        actorAccountId: 'admin-e',
        allowSelfApprovalOverride: true,
      },
      deps,
    );
    expect(adminApproved.approved).toBe(true);
    expect(adminApproved.permit?.status).toBe('ISSUED');
    expect(auditLogs.at(-1)?.note).toContain('ADMIN_SELF_APPROVAL_OVERRIDE');
  });

  it('findSafeWindowAction and checkPermitSafetyAction Mode 2 fail closed on tickets hidden by Issue Security Level', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira: JiraSyncAdapter = {
      ...createNoopJiraSyncAdapter(),
      async fetchIssue(issueKey) {
        if (issueKey.toUpperCase() === 'SEC-999') return null;
        return {
          issueKey,
          projectKey: 'SEC',
          summary: 'Public ticket',
          statusName: 'To Do',
          statusCategoryKey: 'new',
          labels: [],
          assigneeDisplayName: 'Operator',
        };
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };

    const secretPermit: PermitRecord = {
      id: 'SEC-999',
      issueKey: 'SEC-999',
      title: 'TOP SECRET Battery Room Work',
      zoneId: 'ZONE_B',
      hazards: ['FLAMMABLE_LINE'],
      startTime: FUTURE_START,
      endTime: FUTURE_END,
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['FLAMMABLE_LINE']).map((c) => c.id),
    };
    await upsertProjectPermit('SEC', secretPermit, storage);

    const winRes = await findSafeWindowAction({ issueKey: 'SEC-999' }, deps);
    expect(winRes.ok).toBe(false);
    expect(winRes.windows).toEqual([]);
    expect(JSON.stringify(winRes)).not.toContain('ZONE_B');
    expect(JSON.stringify(winRes)).not.toContain('FLAMMABLE_LINE');

    const checkRes = await checkPermitSafetyAction(
      { issueKey: 'SEC-999', startTime: RESCHED_START, endTime: RESCHED_END },
      deps,
    );
    expect(checkRes.ok).toBe(false);
    expect(JSON.stringify(checkRes)).not.toContain('ZONE_B');
    expect(JSON.stringify(checkRes)).not.toContain('FLAMMABLE_LINE');
  });

  it('removing supervisorSignOff or supervisorName from ISSUED RESTRICTED permit downgrades to PENDING and blocks workflow transition', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const baseJira = createNoopJiraSyncAdapter();
    const auditEvents: Array<JiraSyncOptions['auditEvent']> = [];
    const jira: JiraSyncAdapter = {
      ...baseJira,
      async syncPermitState(issueKey, permit, evaluation, options) {
        if (options?.auditEvent) auditEvents.push(options.auditEvent);
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };

    await updateFacilityConfig(
      { projectKey: 'DC', presetId: 'DATA_CENTER', bufferMinutes: 30, actorAccountId: 'admin' },
      deps,
    );

    const hotChecklist = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);
    // DC_UPS_ROOM + HOT_WORK is intrinsically RESTRICTED
    await savePermitParameters(
      {
        issueKey: 'DC-10',
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: hotChecklist,
        supervisorSignOff: true,
        supervisorName: 'M. Alvarez',
        mitigationNotes: 'H2 detector + fire blanket',
        actorAccountId: 'req-1',
      },
      deps,
    );
    // v3.9.0 (F-08): the supervisor signs off in their own session (a typed name is ignored).
    await signOffAsSupervisor({ issueKey: 'DC-10', projectKey: 'DC', actorAccountId: 'sup-4' }, deps);
    const issued = await approveAndIssuePermit(
      {
        issueKey: 'DC-10',
        projectKey: 'DC',
        completedChecklistIds: hotChecklist,
        supervisorSignOff: true,
        supervisorName: 'M. Alvarez',
        mitigationNotes: 'H2 detector + fire blanket',
        actorAccountId: 'iss-2',
      },
      deps,
    );
    expect(issued.approved).toBe(true);
    expect(issued.permit?.status).toBe('ISSUED');

    // Workflow validator passes when valid
    const passRes = await evaluateWorkflowTransition({ issue: { key: 'DC-10' } }, deps);
    expect(passRes.result).toBe(true);

    // Changing the mitigation the supervisor signed voids the sign-off: ISSUED -> PENDING, REVOKED
    const downgraded = await savePermitParameters(
      {
        issueKey: 'DC-10',
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: hotChecklist,
        supervisorSignOff: false,
        supervisorName: 'M. Alvarez',
        mitigationNotes: 'Fire blanket only',
        actorAccountId: 'editor-3',
      },
      deps,
    );
    expect(downgraded.permit?.status).toBe('PENDING');
    expect(auditEvents).toContain('REVOKED');

    // Even if KVS had an ISSUED RESTRICTED record with no authenticated supervisor, workflowValidator blocks it
    await upsertProjectPermit(
      'DC',
      {
        ...issued.permit!,
        status: 'ISSUED',
        supervisorAccountId: undefined,
      },
      storage,
    );
    const missingSupRes = await evaluateWorkflowTransition({ issue: { key: 'DC-10' } }, deps);
    expect(missingSupRes.result).toBe(false);
    expect(missingSupRes.errorMessage).toContain('Shift Supervisor');
  });

  it('seeder never emits PROHIBITED/INCOMPLETE as ISSUED across both presets & 180m buffer, and enforces server-side confirmReplace', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };

    // Initial seed on empty project succeeds without confirmReplace
    const energySeed = await seedDemoFacility(
      { projectKey: 'ENE', presetId: 'ENERGY_PLANT' },
      deps,
    );
    for (const p of energySeed.controlRoom.permits.filter((x) => x.status === 'ISSUED')) {
      const ev = energySeed.controlRoom.evaluations[p.issueKey];
      expect(ev.simopsStatus).not.toBe('PROHIBITED');
      expect(ev.canApprove).toBe(true);
    }

    // Re-seeding over existing demo permits WITHOUT confirmReplace=true is blocked server-side
    await expect(
      seedDemoFacility({ projectKey: 'ENE', presetId: 'DATA_CENTER' }, deps),
    ).rejects.toThrow(/confirmReplace=true/);

    // Configure 180-minute buffer and re-seed DATA_CENTER WITH confirmReplace=true
    await updateFacilityConfig(
      { projectKey: 'ENE', presetId: 'ENERGY_PLANT', bufferMinutes: 180, actorAccountId: 'admin' },
      deps,
    );
    const dcSeed180 = await seedDemoFacility(
      { projectKey: 'ENE', presetId: 'DATA_CENTER', confirmReplace: true },
      deps,
    );
    for (const p of dcSeed180.controlRoom.permits.filter((x) => x.status === 'ISSUED')) {
      const ev = dcSeed180.controlRoom.evaluations[p.issueKey];
      expect(ev.simopsStatus).not.toBe('PROHIBITED');
      expect(ev.canApprove).toBe(true);
    }
  });

  it('fetchIssuesVisibilityWithRequester chunks >100 issue keys into batches of 100 and merges results', async () => {
    const keys = Array.from({ length: 235 }, (_, i) => `PLAT-${i + 1}`);
    const chunkSizes: number[] = [];

    const { statusMap, visibleKeys } = await fetchIssuesVisibilityWithRequester(
      keys,
      async (chunk) => {
        chunkSizes.push(chunk.length);
        return chunk.map((k) => ({
          key: k,
          fields: { status: { name: 'To Do', statusCategory: { key: 'new' } } },
        }));
      },
    );

    expect(chunkSizes).toEqual([100, 100, 35]);
    expect(visibleKeys.size).toBe(235);
    expect(statusMap['PLAT-235']?.statusName).toBe('To Do');
  });

  it('selectDefaultIssueTypeId prefers hierarchyLevel === 0 non-subtask over Epic on localized Jira sites', () => {
    const spanishSiteTypes = [
      { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
      { id: '10001', name: 'Subtarea', subtask: true, hierarchyLevel: -1 },
      { id: '10002', name: 'Historia', subtask: false, hierarchyLevel: 0 },
      { id: '10003', name: 'Tarea', subtask: false, hierarchyLevel: 0 },
    ];
    expect(selectDefaultIssueTypeId(spanishSiteTypes)).toBe('10003');

    const localizedNoTaskName = [
      { id: '20000', name: 'Épica', subtask: false, hierarchyLevel: 1 },
      { id: '20001', name: 'Subtarea', subtask: true, hierarchyLevel: -1 },
      { id: '20002', name: 'Elemento de trabajo', subtask: false, hierarchyLevel: 0 },
    ];
    expect(selectDefaultIssueTypeId(localizedNoTaskName)).toBe('20002');
  });

  it('adds simops-invalidated label when In Progress + non-ISSUED, re-syncs property on panel load, and enriches MCP payloads', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    let syncCallsOnLoad = 0;
    let lastLabels: string[] = [];
    const baseJira = createNoopJiraSyncAdapter();
    const jira: JiraSyncAdapter = {
      ...baseJira,
      async fetchIssue(issueKey) {
        return {
          issueKey,
          projectKey: 'DC',
          summary: 'In Progress Welding in UPS Room',
          statusName: 'In Progress',
          statusCategoryKey: 'indeterminate',
          labels: [],
          assigneeDisplayName: 'Operator',
        };
      },
      async syncPermitState(issueKey, permit, evaluation, options) {
        syncCallsOnLoad += 1;
        lastLabels = computeDesiredLabels(permit, evaluation, FIXED_NOW().getTime(), {
          isInProgressInJira: options?.isInProgressInJira,
        });
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };

    await updateFacilityConfig(
      { projectKey: 'DC', presetId: 'DATA_CENTER', bufferMinutes: 30, actorAccountId: 'admin' },
      deps,
    );
    await savePermitParameters(
      {
        issueKey: 'DC-55',
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        actorAccountId: 'req-alice',
      },
      deps,
    );

    const beforeLoadCalls = syncCallsOnLoad;
    const panelState = await getIssuePermitState(
      { issueKey: 'DC-55', projectKey: 'DC', actorAccountId: 'req-alice' },
      deps,
    );
    expect(syncCallsOnLoad).toBe(beforeLoadCalls + 1);
    expect(lastLabels).toContain('simops-invalidated');
    expect(panelState.governanceWarning).toContain('In Progress');

    // Enriched MCP pre-flight check returns requiredChecklist, signOffPolicy, and intrinsicRestrictions
    const mcpCheck = await checkPermitSafetyAction(
      {
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: 'HOT_WORK',
        startTime: FUTURE_START,
        endTime: FUTURE_END,
      },
      deps,
    );
    expect(mcpCheck.ok).toBe(true);
    expect(mcpCheck.requiredChecklist?.length).toBeGreaterThan(0);
    expect(mcpCheck.signOffPolicy?.fourEyesRequired).toBe(true);
    expect(mcpCheck.signOffPolicy?.mcpReadOnly).toBe(true);
    expect(mcpCheck.intrinsicRestrictions?.length).toBeGreaterThan(0);

    const mcpWin = await findSafeWindowAction(
      {
        projectKey: 'DC',
        zoneId: 'DC_UPS_ROOM',
        hazards: 'HOT_WORK',
        durationMinutes: 120,
        earliestStart: FUTURE_START,
      },
      deps,
    );
    expect(mcpWin.ok).toBe(true);
    expect(mcpWin.requiredChecklist?.length).toBeGreaterThan(0);
    expect(mcpWin.signOffPolicy?.fourEyesRequired).toBe(true);
    expect(mcpWin.intrinsicRestrictions?.length).toBeGreaterThan(0);
  });

  it('Four-Eyes editor rotation: A creates -> B edits scope -> A edits scope -> B remains blocked from approving', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };
    await saveProjectSettings('ROT', 'ENERGY_PLANT', 30, storage);
    const checklist = getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id);

    // A creates
    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_A',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: checklist,
        actorAccountId: 'user-a',
      },
      deps,
    );

    // B edits scope
    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_A',
        hazards: ['PRESSURE_NDT'],
        startTime: RESCHED_START,
        endTime: RESCHED_END,
        completedChecklistIds: checklist,
        actorAccountId: 'user-b',
      },
      deps,
    );

    // A edits scope again (attempting to overwrite lastScopeEditedByAccountId)
    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_A',
        hazards: ['PRESSURE_NDT'],
        startTime: '2026-12-10T16:00:00Z',
        endTime: '2026-12-10T18:00:00Z',
        completedChecklistIds: checklist,
        actorAccountId: 'user-a',
      },
      deps,
    );

    // B must still be blocked from approving
    const bAttempt = await approveAndIssuePermit(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        completedChecklistIds: checklist,
        actorAccountId: 'user-b',
      },
      deps,
    );
    expect(bAttempt.approved).toBe(false);
    expect(bAttempt.fourEyes?.isFourEyesBlocked).toBe(true);

    // Independent C can approve
    const cAttempt = await approveAndIssuePermit(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        completedChecklistIds: checklist,
        actorAccountId: 'user-c',
      },
      deps,
    );
    expect(cAttempt.approved).toBe(true);
    expect(cAttempt.permit?.status).toBe('ISSUED');
  });

  it('MCP signOffPolicy exposes display names only and never raw accountIds', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    let currentDisplay = 'Alice Requester';
    const jira: JiraSyncAdapter = {
      ...createNoopJiraSyncAdapter(),
      async fetchCurrentUserDisplayName() {
        return currentDisplay;
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };

    await savePermitParameters(
      {
        issueKey: 'MCP-1',
        projectKey: 'MCP',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        actorAccountId: 'acct-secret-111',
      },
      deps,
    );
    currentDisplay = 'Bob Editor';
    await savePermitParameters(
      {
        issueKey: 'MCP-1',
        projectKey: 'MCP',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: RESCHED_START,
        endTime: RESCHED_END,
        actorAccountId: 'acct-secret-222',
      },
      deps,
    );

    const mcpCheck = await checkPermitSafetyAction({ issueKey: 'MCP-1' }, deps);
    expect(mcpCheck.ok).toBe(true);
    const serialized = JSON.stringify(mcpCheck.signOffPolicy);
    expect(serialized).not.toContain('acct-secret-111');
    expect(serialized).not.toContain('acct-secret-222');
    expect(mcpCheck.signOffPolicy?.requestedByDisplayName).toBe('Alice Requester');
    expect(mcpCheck.signOffPolicy?.lastScopeEditedByDisplayName).toBe('Bob Editor');
  });

  it('getSiteSafetyBriefingAction excludes live-expired ISSUED permits from issuedPermits and activePermits KPIs', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };

    const expiredIssued: PermitRecord = {
      id: 'KPI-1',
      issueKey: 'KPI-1',
      title: 'Expired Hot Work',
      zoneId: 'ZONE_A',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-09T08:00:00Z',
      endTime: '2026-12-09T12:00:00Z',
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
    };
    const liveIssued: PermitRecord = {
      id: 'KPI-2',
      issueKey: 'KPI-2',
      title: 'Active Hot Work',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      startTime: FUTURE_START,
      endTime: FUTURE_END,
      status: 'ISSUED',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
    };
    await upsertProjectPermit('KPI', expiredIssued, storage);
    await upsertProjectPermit('KPI', liveIssued, storage);

    const briefing = await getSiteSafetyBriefingAction({ projectKey: 'KPI' }, deps);
    expect(briefing.ok).toBe(true);
    expect(briefing.overduePermits?.map((p) => p.issueKey)).toContain('KPI-1');
    expect(briefing.kpis?.issuedPermits).toBe(1);
    expect(briefing.kpis?.activePermits).toBe(1);
  });

  it('excludes expired colliding PENDING permits from activePermits, prohibitedCollisions, and redZones while reporting them in overduePermits', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };

    const expiredPendingHotWork: PermitRecord = {
      id: 'EXP-1',
      issueKey: 'EXP-1',
      title: 'Expired Pending Hot Work',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-09T10:00:00Z',
      endTime: '2026-12-09T12:00:00Z',
      status: 'PENDING',
      completedChecklistIds: [],
    };
    const expiredPendingFlammable: PermitRecord = {
      id: 'EXP-2',
      issueKey: 'EXP-2',
      title: 'Expired Pending Fuel Purge',
      zoneId: 'ZONE_B',
      hazards: ['FLAMMABLE_LINE'],
      startTime: '2026-12-09T10:30:00Z',
      endTime: '2026-12-09T12:30:00Z',
      status: 'PENDING',
      completedChecklistIds: [],
    };
    await upsertProjectPermit('EXP', expiredPendingHotWork, storage);
    await upsertProjectPermit('EXP', expiredPendingFlammable, storage);

    const briefing = await getSiteSafetyBriefingAction({ projectKey: 'EXP' }, deps);
    expect(briefing.ok).toBe(true);
    expect(briefing.kpis?.activePermits).toBe(0);
    expect(briefing.kpis?.prohibitedCollisions).toBe(0);
    expect(briefing.activeConflicts).toEqual([]);
    expect(briefing.redZones).toEqual([]);
    expect(briefing.overduePermits?.map((p) => p.issueKey).sort()).toEqual(['EXP-1', 'EXP-2']);
  });

  it('flags prior scope editor as isScopeEditor (not requester) after editor rotation A -> B -> A', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };
    const hotChecklist = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: hotChecklist,
        actorAccountId: 'user-a',
      },
      deps,
    );

    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T11:00:00Z',
        endTime: '2026-12-10T13:00:00Z',
        completedChecklistIds: hotChecklist,
        actorAccountId: 'user-b',
      },
      deps,
    );

    await savePermitParameters(
      {
        issueKey: 'ROT-1',
        projectKey: 'ROT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T12:00:00Z',
        endTime: '2026-12-10T14:00:00Z',
        completedChecklistIds: hotChecklist,
        actorAccountId: 'user-a',
      },
      deps,
    );

    const stateAsB = await getIssuePermitState(
      { issueKey: 'ROT-1', projectKey: 'ROT', actorAccountId: 'user-b' },
      deps,
    );
    expect(stateAsB.fourEyes?.isFourEyesBlocked).toBe(true);
    expect(stateAsB.fourEyes?.isScopeEditor).toBe(true);
    expect(stateAsB.fourEyes?.isSelfRequester).toBe(false);
  });
});
