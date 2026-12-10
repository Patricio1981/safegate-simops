import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import { evaluatePermit, getFacilityPreset, getRequiredChecklist } from '../core';
import {
  applySafeWindow,
  approveAndIssuePermit,
  cancelPermit,
  clampEarliestStartToNow,
  computeDesiredLabels,
  computeGovernanceWarning,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  inferDraftFromIssueTitle,
  isPermitEffectivelyExpired,
  listProjectPermits,
  savePermitParameters,
  saveProjectSettings,
  seedDemoFacility,
  signOffAsSupervisor,
  StorageAdapter,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';

const FIXED_NOW = () => new Date('2026-12-10T09:15:00Z');

describe('permitService — storage, deterministic gate & demo seeders', () => {
  it('enforces PROHIBITED block, computes Safe Window, and issues only after checklist', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter(FIXED_NOW);
    const deps = { storage, jira, now: FIXED_NOW };
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);

    // 1. Save & issue an existing fuel purge in ZONE_B (10:00–12:00 UTC)
    await savePermitParameters(
      {
        issueKey: 'PLAT-1',
        projectKey: 'PLAT',
        title: 'Fuel Line Purge',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    const issuedA = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-1',
        projectKey: 'PLAT',
        completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
        actorName: 'Shift Lead',
      },
      deps,
    );
    expect(issuedA.approved).toBe(true);
    expect(issuedA.permit?.status).toBe('ISSUED');
    expect(issuedA.lastSync?.labelsApplied).toContain('ptw-issued');

    // 2. Save overlapping welding in ZONE_B (10:30–12:30 UTC) -> PROHIBITED
    const stateB = await savePermitParameters(
      {
        issueKey: 'PLAT-2',
        projectKey: 'PLAT',
        title: 'Manifold Flange Welding',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T12:30:00.000Z',
      },
      deps,
    );
    expect(stateB.evaluation?.decision).toBe('PROHIBITED');
    expect(stateB.evaluation?.canApprove).toBe(false);
    expect(stateB.safeWindows.length).toBeGreaterThanOrEqual(1);
    expect(stateB.safeWindows[0].startTime).toBe('2026-12-10T12:30:00.000Z');
    expect(stateB.lastSync?.labelsApplied).toContain('simops-blocked');

    // 3. Attempting to force-approve PROHIBITED permit even with full checklist MUST fail
    const blockedAttempt = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-2',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
        supervisorSignOff: true,
        mitigationNotes: 'Trying to override PROHIBITED',
      },
      deps,
    );
    expect(blockedAttempt.approved).toBe(false);
    expect(blockedAttempt.permit?.status).toBe('PENDING');

    // 4. Apply deterministic Safe Window -> becomes CLEAR (still PENDING until human issues)
    const moved = await applySafeWindow(
      {
        issueKey: 'PLAT-2',
        projectKey: 'PLAT',
        startTime: stateB.safeWindows[0].startTime,
        endTime: stateB.safeWindows[0].endTime,
      },
      deps,
    );
    expect(moved.rescheduled).toBe(true);
    expect(moved.evaluation?.simopsStatus).toBe('CLEAR');
    expect(moved.permit?.status).toBe('PENDING');

    // 5. Issue PLAT-2 after checklist completion -> ISSUED
    const issuedB = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-2',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
      deps,
    );
    expect(issuedB.approved).toBe(true);
    expect(issuedB.permit?.status).toBe('ISSUED');

    // 6. Safety invariant: mutating time window on an ISSUED permit reverts status to PENDING
    const edited = await savePermitParameters(
      {
        issueKey: 'PLAT-2',
        projectKey: 'PLAT',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:45:00.000Z',
        endTime: '2026-12-10T12:45:00.000Z',
      },
      deps,
    );
    expect(edited.permit?.status).toBe('PENDING');
    expect(edited.evaluation?.decision).toBe('PROHIBITED');

    // 7. Cancelling PLAT-1 clears PLAT-2 conflict
    await cancelPermit({ issueKey: 'PLAT-1', projectKey: 'PLAT' }, deps);
    const refreshedB = await getIssuePermitState({ issueKey: 'PLAT-2', projectKey: 'PLAT' }, deps);
    expect(refreshedB.evaluation?.simopsStatus).toBe('CLEAR');
  });

  it('infers quick-fill draft from Jira ticket summary and fails closed on unmatched titles', () => {
    const dc = getFacilityPreset('DATA_CENTER');
    const draft = inferDraftFromIssueTitle(
      'Rooftop Chiller Crane Lift above Hall A',
      dc,
      [],
      FIXED_NOW(),
    );
    expect(draft.hazards).toContain('OVERHEAD_CRANE');
    expect(draft.zoneId).toBe('DC_ROOF_CHILLER');

    const unmatched = inferDraftFromIssueTitle('General office badge renewal', dc, [], FIXED_NOW());
    expect(unmatched.hazards).toEqual([]);
  });

  it('flags governance drift in both Issue Panel and Control Room KPI when Jira issue is In Progress without ISSUED permit', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const baseJira = createNoopJiraSyncAdapter();
    const activeJira = {
      ...baseJira,
      async fetchIssue(issueKey: string) {
        return {
          issueKey,
          projectKey: 'PLAT',
          summary: 'Welding near manifold',
          statusName: 'In Progress',
          statusCategoryKey: 'indeterminate',
          labels: [],
          assigneeDisplayName: 'Alex',
        };
      },
      async fetchIssuesStatusMap() {
        return {
          'PLAT-9': { statusName: 'In Progress', statusCategoryKey: 'indeterminate' },
        };
      },
    };
    const deps = { storage, jira: activeJira, now: FIXED_NOW };

    const state = await savePermitParameters(
      {
        issueKey: 'PLAT-9',
        projectKey: 'PLAT',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    expect(state.governanceWarning).toContain('In Progress');

    const room = await getControlRoomState({ projectKey: 'PLAT' }, deps);
    expect(room.kpis.governanceAlerts).toBe(1);
    expect(room.governanceAlerts[0].issueKey).toBe('PLAT-9');
  });

  it('seeds both ENERGY_PLANT and DATA_CENTER demo facilities with verified same-zone + vertical collisions', async () => {
    const storageA = evidenceReadyStorage(createMemoryStorageAdapter());
    const jiraA = createNoopJiraSyncAdapter();
    const energy = await seedDemoFacility(
      { projectKey: 'ENG', presetId: 'ENERGY_PLANT' },
      { storage: storageA, jira: jiraA, now: FIXED_NOW },
    );
    expect(energy.createdIssueKeys).toHaveLength(6);
    expect(energy.controlRoom.kpis.prohibitedCollisions).toBe(2);
    expect(energy.controlRoom.kpis.restrictedGates).toBe(1);
    expect(
      energy.controlRoom.briefing.activeConflicts.some((c) => c.relation === 'VERTICAL_ABOVE' || c.relation === 'VERTICAL_BELOW'),
    ).toBe(true);

    const storageB = evidenceReadyStorage(createMemoryStorageAdapter());
    const jiraB = createNoopJiraSyncAdapter();
    const dc = await seedDemoFacility(
      { projectKey: 'DCX', presetId: 'DATA_CENTER' },
      { storage: storageB, jira: jiraB, now: FIXED_NOW },
    );
    expect(dc.createdIssueKeys).toHaveLength(6);
    expect(dc.controlRoom.kpis.prohibitedCollisions).toBe(2);
    expect(dc.controlRoom.kpis.restrictedGates).toBe(1);
    expect(
      dc.controlRoom.briefing.activeConflicts.some((c) => c.relation === 'VERTICAL_ABOVE' || c.relation === 'VERTICAL_BELOW'),
    ).toBe(true);

    const room = await getControlRoomState(
      { projectKey: 'DCX' },
      { storage: storageB, jira: jiraB, now: FIXED_NOW },
    );
    expect(room.permits).toHaveLength(6);
    expect(
      room.briefing.activeConflicts.some((c) => c.relation === 'ADJACENT_ZONE'),
    ).toBe(true);
    expect(
      Object.values(room.evaluations).some((ev) => ev.decision === 'CLEAR' && ev.canApprove),
    ).toBe(true);
  });

  it('enforces HSG250 PTW governance: checklist reset on scope change, expired block, named supervisor, cancelled alert & 30m buffer floor', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);
    const baseJira = createNoopJiraSyncAdapter();
    let liveStatusCategory = 'new';
    let liveStatusName = 'To Do';
    const customJira = {
      ...baseJira,
      async fetchIssue(issueKey: string) {
        return {
          issueKey,
          projectKey: 'PLAT',
          summary: `Permit ${issueKey}`,
          statusName: liveStatusName,
          statusCategoryKey: liveStatusCategory,
          labels: [],
          assigneeDisplayName: 'Coordinator',
        };
      },
      async fetchIssuesStatusMap(keys: string[]) {
        const out: Record<string, { statusName: string; statusCategoryKey: string }> = {};
        for (const k of keys) {
          out[k] = { statusName: liveStatusName, statusCategoryKey: liveStatusCategory };
        }
        return out;
      },
    };
    const deps = { storage, jira: customJira, now: FIXED_NOW };

    // AUD-09: Expired window cannot be issued. Since F-19 (v3.9.0) such a window can no longer be
    // saved, so the stored PENDING record is seeded directly (a permit whose window ran out).
    await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-50',
        issueKey: 'PLAT-50',
        title: 'Expired hot work',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T07:00:00.000Z',
        endTime: '2026-12-10T09:00:00.000Z', // <= FIXED_NOW (09:15Z)
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );
    const expiredAttempt = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-50',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
      deps,
    );
    expect(expiredAttempt.approved).toBe(false);
    expect(expiredAttempt.evaluation?.blockReasons.join(' ')).toContain('shift window ended');

    // AUD-14: RESTRICTED permit requires named supervisor
    await savePermitParameters(
      {
        issueKey: 'PLAT-51',
        projectKey: 'PLAT',
        zoneId: 'ZONE_C',
        hazards: ['ELECTRICAL_LOTO'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    await approveAndIssuePermit(
      {
        issueKey: 'PLAT-51',
        projectKey: 'PLAT',
        completedChecklistIds: ['el_loto_applied', 'el_stored_energy_ppe', 'el_zero_energy'],
        actorName: 'Account-1',
      },
      deps,
    );
    await savePermitParameters(
      {
        issueKey: 'PLAT-52',
        projectKey: 'PLAT',
        zoneId: 'ZONE_C',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T11:30:00.000Z',
      },
      deps,
    );
    const unnamedSup = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-52',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
        supervisorSignOff: true,
        mitigationNotes: 'Spark barrier installed',
      },
      deps,
    );
    expect(unnamedSup.approved).toBe(false);

    // v3.9.0 (F-08): a typed name is not enough; the supervisor signs off in their own session.
    await signOffAsSupervisor({ issueKey: 'PLAT-52', projectKey: 'PLAT', actorAccountId: 'sup-9' }, deps).catch(
      () => undefined,
    );
    await savePermitParameters(
      {
        issueKey: 'PLAT-52',
        projectKey: 'PLAT',
        zoneId: 'ZONE_C',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T11:30:00.000Z',
        mitigationNotes: 'Spark barrier installed',
      },
      deps,
    );
    await signOffAsSupervisor({ issueKey: 'PLAT-52', projectKey: 'PLAT', actorAccountId: 'sup-9' }, deps);
    const namedSup = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-52',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
        supervisorSignOff: true,
        supervisorName: 'M. Alvarez (Shift Superintendent)',
        mitigationNotes: 'Spark barrier installed',
        actorName: 'Account-2',
      },
      deps,
    );
    expect(namedSup.approved).toBe(true);
    expect(namedSup.permit?.supervisorAccountId).toBe('sup-9');

    // AUD-08: Rescheduling resets checklist & sign-off
    const moved = await applySafeWindow(
      {
        issueKey: 'PLAT-52',
        projectKey: 'PLAT',
        startTime: '2026-12-10T13:00:00.000Z',
        endTime: '2026-12-10T14:00:00.000Z',
      },
      deps,
    );
    expect(moved.permit?.completedChecklistIds).toEqual([]);
    expect(moved.permit?.supervisorSignOff).toBe(false);
    expect(moved.permit?.mitigationNotes).toBe('');

    // AUD-05: Cancelled permit in Jira "In Progress" raises Governance Alert
    liveStatusCategory = 'indeterminate';
    liveStatusName = 'In Progress';
    const cancelledState = await cancelPermit({ issueKey: 'PLAT-52', projectKey: 'PLAT' }, deps);
    expect(cancelledState.governanceWarning).toContain('CANCELLED');
  });

  it('fails closed on missing Jira project permissions and rejects expired reschedule windows', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const denyingJira = {
      ...createNoopJiraSyncAdapter(),
      async checkProjectPermission() {
        return false;
      },
    };
    const deniedDeps = { storage, jira: denyingJira, now: FIXED_NOW };

    await expect(
      getControlRoomState({ projectKey: 'SECRET' }, deniedDeps),
    ).rejects.toThrow(/Access denied/);

    await expect(
      savePermitParameters(
        {
          issueKey: 'SECRET-1',
          projectKey: 'SECRET',
          zoneId: 'ZONE_E',
          hazards: ['HOT_WORK'],
          startTime: '2026-12-10T10:00:00.000Z',
          endTime: '2026-12-10T12:00:00.000Z',
        },
        deniedDeps,
      ),
    ).rejects.toThrow(/Access denied/);

    await expect(
      seedDemoFacility({ projectKey: 'SECRET', presetId: 'ENERGY_PLANT' }, deniedDeps),
    ).rejects.toThrow(/Access denied/);

    // Verify applySafeWindow rejects past windows (endTime <= now)
    const okDeps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };
    await savePermitParameters(
      {
        issueKey: 'PLAT-99',
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      okDeps,
    );
    const pastMove = await applySafeWindow(
      {
        issueKey: 'PLAT-99',
        projectKey: 'PLAT',
        startTime: '2026-12-10T06:00:00.000Z',
        endTime: '2026-12-10T08:00:00.000Z', // <= FIXED_NOW (09:15Z)
      },
      okDeps,
    );
    expect(pastMove.rescheduled).toBe(false);
    expect(pastMove.rejectionReason).toContain('EXPIRED');
  });

  it('re-syncs colliding neighbors, detects live EXPIRED alerts, flags unmapped permits on preset switch, and enforces issue-level EDIT_ISSUES', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const syncedEvents: Array<{ issueKey: string; simopsStatus: string }> = [];
    let allowIssueEdit = true;
    const trackingJira = {
      ...createNoopJiraSyncAdapter(),
      async checkIssuePermission() {
        return allowIssueEdit;
      },
      async fetchIssuesStatusMap(keys: string[]) {
        const out: Record<string, { statusName: string; statusCategoryKey: string }> = {};
        for (const k of keys) {
          out[k] = { statusName: 'In Progress', statusCategoryKey: 'indeterminate' };
        }
        return out;
      },
      async syncPermitState(
        issueKey: string,
        permit: Parameters<ReturnType<typeof createNoopJiraSyncAdapter>['syncPermitState']>[1],
        evaluation: Parameters<ReturnType<typeof createNoopJiraSyncAdapter>['syncPermitState']>[2],
      ) {
        syncedEvents.push({ issueKey, simopsStatus: evaluation.simopsStatus });
        return {
          synced: true,
          labelsApplied: [],
          propertySynced: true,
          commentPosted: false,
        };
      },
    };
    const deps = { storage, jira: trackingJira, now: FIXED_NOW };
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);

    // 1. An ISSUED purge in ZONE_B, then a colliding welding request: the request is PROHIBITED.
    //    v3.9.0 (F-13): only an ISSUED permit blocks; two PENDING requests only see an advisory.
    await savePermitParameters(
      {
        issueKey: 'PLAT-201',
        projectKey: 'PLAT',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    const issuedRes = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-201',
        projectKey: 'PLAT',
        completedChecklistIds: getRequiredChecklist(['FLAMMABLE_LINE']).map((c) => c.id),
      },
      deps,
    );
    expect(issuedRes.approved).toBe(true);
    syncedEvents.length = 0;

    await savePermitParameters(
      {
        issueKey: 'PLAT-202',
        projectKey: 'PLAT',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T11:30:00.000Z',
      },
      deps,
    );
    expect(syncedEvents).toEqual(
      expect.arrayContaining([{ issueKey: 'PLAT-202', simopsStatus: 'PROHIBITED' }]),
    );

    // Cancelling PLAT-202 leaves the ISSUED purge CLEAR
    syncedEvents.length = 0;
    await cancelPermit({ issueKey: 'PLAT-202', projectKey: 'PLAT' }, deps);
    expect(syncedEvents.filter((e) => e.issueKey === 'PLAT-201' && e.simopsStatus !== 'CLEAR')).toEqual([]);

    // 2. Live EXPIRED alert when an ISSUED permit's endTime <= now and Jira status is In Progress
    const afterExpiryRoom = await getControlRoomState(
      { projectKey: 'PLAT' },
      { storage, jira: trackingJira, now: () => new Date('2026-12-10T12:30:00.000Z') },
    );
    const expiredAlert = afterExpiryRoom.governanceAlerts.find((a) => a.issueKey === 'PLAT-201');
    expect(expiredAlert?.permitStatus).toBe('EXPIRED');
    expect(expiredAlert?.category).toBe('WINDOW_ENDED_IN_PROGRESS');
    expect(expiredAlert?.message).toContain('Permit window ended at 12:00 UTC');

    // 3. Switching preset to DATA_CENTER while active permits reference ENERGY_PLANT zones is blocked,
    //    and legacy/external unmapped permits still surface in unmappedPermits defense-in-depth
    await expect(
      updateFacilityConfig(
        { projectKey: 'PLAT', presetId: 'DATA_CENTER', bufferMinutes: 30 },
        deps,
      ),
    ).rejects.toThrow(/ZONE_B.*PLAT-201/);
    await saveProjectSettings('PLAT', 'DATA_CENTER', 30, storage);
    const switchedRoom = await getControlRoomState({ projectKey: 'PLAT' }, deps);
    expect(switchedRoom.unmappedPermits.map((p) => p.issueKey)).toContain('PLAT-201');

    // 4. Issue-level EDIT_ISSUES denial blocks mutation even if project-level allows
    allowIssueEdit = false;
    await expect(
      cancelPermit({ issueKey: 'PLAT-201', projectKey: 'PLAT' }, deps),
    ).rejects.toThrow(/Access denied/);
  });

  it('blocks direct re-issuance of CANCELLED permits, invalidates checklists on reopen, and prevents KVS concurrent lost updates', async () => {
    const base = evidenceReadyStorage(createMemoryStorageAdapter());
    const yielding: StorageAdapter = {
      async get<T>(key: string) {
        await new Promise((r) => setTimeout(r, 5));
        return base.get<T>(key);
      },
      async set<T>(key: string, value: T) {
        await new Promise((r) => setTimeout(r, 5));
        return base.set<T>(key, value);
      },
      async delete(key: string) {
        await new Promise((r) => setTimeout(r, 5));
        return base.delete(key);
      },
      async listByPrefix<T>(prefix: string) {
        await new Promise((r) => setTimeout(r, 5));
        return base.listByPrefix!<T>(prefix);
      },
    };
    const deps = { storage: yielding, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };

    await savePermitParameters(
      {
        issueKey: 'PLAT-901',
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
      deps,
    );
    await approveAndIssuePermit(
      {
        issueKey: 'PLAT-901',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
      },
      deps,
    );

    // Concurrent cancel of PLAT-901 + save of PLAT-902 must NOT resurrect PLAT-901 as ISSUED
    await Promise.all([
      cancelPermit({ issueKey: 'PLAT-901', projectKey: 'PLAT' }, deps),
      upsertProjectPermit(
        'PLAT',
        {
          id: 'PLAT-902',
          issueKey: 'PLAT-902',
          title: 'Concurrent Tank NDT',
          zoneId: 'ZONE_E',
          hazards: ['PRESSURE_NDT'],
          startTime: '2026-12-10T14:00:00.000Z',
          endTime: '2026-12-10T15:00:00.000Z',
          status: 'PENDING',
          completedChecklistIds: [],
        },
        yielding,
      ),
    ]);

    const afterRace = await listProjectPermits('PLAT', base);
    expect(afterRace.find((p) => p.issueKey === 'PLAT-901')?.status).toBe('CANCELLED');
    expect(afterRace.find((p) => p.issueKey === 'PLAT-902')?.status).toBe('PENDING');

    // Direct re-issuance of CANCELLED permit must throw
    await expect(
      approveAndIssuePermit(
        {
          issueKey: 'PLAT-901',
          projectKey: 'PLAT',
          completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
        },
        deps,
      ),
    ).rejects.toThrow(/cannot be issued directly/);

    // Reopening via savePermitParameters must invalidate prior physical verifications
    const reopened = await savePermitParameters(
      {
        issueKey: 'PLAT-901',
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    expect(reopened.permit?.status).toBe('PENDING');
    expect(reopened.permit?.completedChecklistIds).toEqual([]);
  });

  it('preserves unmigrated legacy KVS permits when a single permit is updated to per-permit storage', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    // Simulate v2.6.0 legacy single-key blob with 2 permits
    await storage.set('project:PLAT:permits', {
      'PLAT-1': {
        id: 'PLAT-1',
        issueKey: 'PLAT-1',
        title: 'Legacy Hot Work',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      'PLAT-2': {
        id: 'PLAT-2',
        issueKey: 'PLAT-2',
        title: 'Legacy Flammable Line',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T12:30:00.000Z',
        status: 'ISSUED',
        completedChecklistIds: ['fl_isolation', 'fl_depressurize', 'fl_gas_monitor'],
      },
    });

    // Update only PLAT-1 (writes per-permit key project:PLAT:permit:PLAT-1)
    await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-1',
        issueKey: 'PLAT-1',
        title: 'Legacy Hot Work',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T14:00:00.000Z',
        endTime: '2026-12-10T16:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );

    const all = await listProjectPermits('PLAT', storage);
    expect(all.map((p) => p.issueKey).sort()).toEqual(['PLAT-1', 'PLAT-2']);
    expect(all.find((p) => p.issueKey === 'PLAT-1')?.startTime).toBe('2026-12-10T14:00:00.000Z');
    expect(all.find((p) => p.issueKey === 'PLAT-2')?.status).toBe('ISSUED');
  });

  it('clamps live reschedule suggestions to future windows', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };

    // A PENDING permit whose window already ran out (F-19: no longer savable, so seeded directly).
    await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-70',
        issueKey: 'PLAT-70',
        title: 'Overrun hot work',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T07:00:00.000Z',
        endTime: '2026-12-10T09:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );
    await savePermitParameters(
      {
        issueKey: 'PLAT-71',
        projectKey: 'PLAT',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T08:00:00.000Z',
        endTime: '2026-12-10T10:00:00.000Z',
      },
      deps,
    );
    // v3.9.0 (F-13): only an ISSUED neighbor blocks, so the purge is issued for this check.
    const purge = (await listProjectPermits('PLAT', storage)).find((p) => p.issueKey === 'PLAT-71')!;
    await upsertProjectPermit('PLAT', { ...purge, status: 'ISSUED' }, storage);

    const state = await getIssuePermitState({ issueKey: 'PLAT-70', projectKey: 'PLAT' }, deps);
    expect(state.safeWindows.length).toBeGreaterThan(0);
    for (const slot of state.safeWindows) {
      expect(Date.parse(slot.startTime)).toBeGreaterThanOrEqual(
        Date.parse('2026-12-10T09:30:00.000Z'),
      );
      expect(Date.parse(slot.endTime)).toBeGreaterThan(FIXED_NOW().getTime());
    }

    expect(clampEarliestStartToNow('2026-12-10T08:00:00.000Z', FIXED_NOW())).toBe(
      '2026-12-10T09:30:00.000Z',
    );
    expect(clampEarliestStartToNow('2026-12-10T11:00:00.000Z', FIXED_NOW())).toBe(
      '2026-12-10T11:00:00.000Z',
    );
  });

  it('refuses to resurrect CANCELLED permits through applySafeWindow', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };

    await savePermitParameters(
      {
        issueKey: 'PLAT-80',
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
      },
      deps,
    );
    await cancelPermit({ issueKey: 'PLAT-80', projectKey: 'PLAT' }, deps);

    const moved = await applySafeWindow(
      {
        issueKey: 'PLAT-80',
        projectKey: 'PLAT',
        startTime: '2026-12-10T13:00:00.000Z',
        endTime: '2026-12-10T15:00:00.000Z',
      },
      deps,
    );

    expect(moved.rescheduled).toBe(false);
    expect(moved.rejectionReason).toContain('Cancelled permits cannot be rescheduled');
    expect(moved.permit?.status).toBe('CANCELLED');
    const stored = await listProjectPermits('PLAT', storage);
    expect(stored.find((permit) => permit.issueKey === 'PLAT-80')?.status).toBe('CANCELLED');
  });

  it('overlays read-your-own-writes when KVS prefix indexes lag', async () => {
    const base = evidenceReadyStorage(createMemoryStorageAdapter());
    let hiddenKey: string | null = null;
    const eventuallyConsistent: StorageAdapter = {
      get: base.get,
      async set<T>(key: string, value: T) {
        await base.set(key, value);
        if (key.endsWith(':permit:PLAT-500')) {
          hiddenKey = key;
        }
      },
      delete: base.delete,
      async listByPrefix<T>(prefix: string) {
        const entries = await base.listByPrefix!<T>(prefix);
        return hiddenKey ? entries.filter((entry) => entry.key !== hiddenKey) : entries;
      },
    };

    const permits = await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-500',
        issueKey: 'PLAT-500',
        title: 'Read-your-own-writes permit',
        zoneId: 'ZONE_E',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      eventuallyConsistent,
    );

    expect(permits.find((permit) => permit.issueKey === 'PLAT-500')?.title).toBe(
      'Read-your-own-writes permit',
    );
  });

  it('preserves configured safety buffer across config updates and reseeding', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };

    await updateFacilityConfig(
      { projectKey: 'BUF', presetId: 'ENERGY_PLANT', bufferMinutes: 60 },
      deps,
    );
    const updated = await updateFacilityConfig(
      { projectKey: 'BUF', presetId: 'DATA_CENTER' },
      deps,
    );
    expect(updated.settings.bufferMinutes).toBe(60);

    const seeded = await seedDemoFacility(
      { projectKey: 'BUF', presetId: 'DATA_CENTER' },
      deps,
    );
    expect(seeded.controlRoom.settings.bufferMinutes).toBe(60);
  });

  it('ignores expired permits when inferring a zero-config draft window', () => {
    const facility = getFacilityPreset('ENERGY_PLANT');
    const expiredPermit = {
      id: 'OLD-1',
      issueKey: 'OLD-1',
      title: 'Old hot work',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK' as const],
      startTime: '2026-12-01T08:00:00.000Z',
      endTime: '2026-12-01T10:00:00.000Z',
      status: 'ISSUED' as const,
      completedChecklistIds: [],
    };

    const draft = inferDraftFromIssueTitle(
      'Welding repair',
      facility,
      [expiredPermit],
      FIXED_NOW(),
    );

    expect(Date.parse(draft.startTime)).toBeGreaterThanOrEqual(
      Date.parse('2026-12-10T10:00:00.000Z'),
    );
    expect(Date.parse(draft.endTime)).toBeGreaterThan(FIXED_NOW().getTime());
  });

  it('rejects a Jira issue whose real project differs from the requested project', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const mismatchedJira = {
      ...createNoopJiraSyncAdapter(),
      async fetchIssue(issueKey: string) {
        return {
          issueKey,
          projectKey: 'OTHER',
          summary: 'Cross-project permit',
          statusName: 'To Do',
          statusCategoryKey: 'new',
          labels: [],
          assigneeDisplayName: null,
        };
      },
    };

    await expect(
      getIssuePermitState(
        { issueKey: 'PLAT-1', projectKey: 'PLAT' },
        { storage, jira: mismatchedJira, now: FIXED_NOW },
      ),
    ).rejects.toThrow(/Cross-project issue access denied/);
  });

  it('treats live-expired ISSUED permits as expired during Jira sync', () => {
    const permit = {
      id: 'EXP-1',
      issueKey: 'EXP-1',
      title: 'Expired hot work',
      zoneId: 'ZONE_E',
      hazards: ['HOT_WORK' as const],
      startTime: '2026-12-10T07:00:00.000Z',
      endTime: '2026-12-10T09:00:00.000Z',
      status: 'ISSUED' as const,
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((item) => item.id),
    };
    const evaluation = evaluatePermit(permit, [], getFacilityPreset('ENERGY_PLANT'));

    expect(isPermitEffectivelyExpired(permit, FIXED_NOW().getTime())).toBe(true);
    expect(computeDesiredLabels(permit, evaluation, FIXED_NOW().getTime())).toEqual([
      'ptw-expired',
    ]);
  });

  it('infers Hall A zone accurately and picks a conflict-free future window over existing PENDING permits', () => {
    const dc = getFacilityPreset('DATA_CENTER');
    const existingPending = {
      id: 'DC-30',
      issueKey: 'DC-30',
      title: 'Hot Work Welding in Hall A',
      zoneId: 'DC_HALL_A',
      hazards: ['HOT_WORK' as const],
      startTime: '2026-12-10T10:00:00.000Z',
      endTime: '2026-12-10T12:00:00.000Z',
      status: 'PENDING' as const,
      completedChecklistIds: [],
    };

    const draft = inferDraftFromIssueTitle(
      'Confined space plenum inspection in Hall A',
      dc,
      [existingPending],
      FIXED_NOW(),
    );

    expect(draft.zoneId).toBe('DC_HALL_A');
    expect(draft.hazards).toContain('CONFINED_SPACE');
    // Must not overlap existingPending (10:00-12:00Z + 30m buffer -> earliest conflict-free is 12:30Z)
    expect(Date.parse(draft.startTime)).toBeGreaterThanOrEqual(
      Date.parse('2026-12-10T12:30:00.000Z'),
    );

    const roofDraft = inferDraftFromIssueTitle(
      'Rooftop Chiller Crane Lift above Hall A',
      dc,
      [existingPending],
      FIXED_NOW(),
    );
    expect(roofDraft.zoneId).toBe('DC_ROOF_CHILLER');
  });

  it('does not report an active PROHIBITED collision governance alert for an expired PENDING permit', () => {
    const expiredPending = {
      id: 'EXP-28',
      issueKey: 'EXP-28',
      title: 'Expired welding',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK' as const],
      startTime: '2026-12-09T08:00:00.000Z',
      endTime: '2026-12-09T10:00:00.000Z',
      status: 'PENDING' as const,
      completedChecklistIds: [],
    };
    const expiredPeer = {
      id: 'EXP-29',
      issueKey: 'EXP-29',
      title: 'Expired fuel purge',
      zoneId: 'ZONE_B',
      hazards: ['FLAMMABLE_LINE' as const],
      startTime: '2026-12-09T08:30:00.000Z',
      endTime: '2026-12-09T10:30:00.000Z',
      status: 'ISSUED' as const,
      completedChecklistIds: [],
    };
    const evaluation = evaluatePermit(
      expiredPending,
      [expiredPending, expiredPeer],
      getFacilityPreset('ENERGY_PLANT'),
    );
    expect(evaluation.simopsStatus).toBe('PROHIBITED');

    const warning = computeGovernanceWarning(
      expiredPending,
      evaluation,
      {
        issueKey: 'EXP-28',
        projectKey: 'EXP',
        summary: 'Expired welding',
        statusName: 'In Progress',
        statusCategoryKey: 'indeterminate',
        labels: [],
        assigneeDisplayName: null,
      },
      FIXED_NOW(),
    );
    expect(warning).toContain('window expired');
    expect(warning).not.toContain('PROHIBITED SIMOPS collision is active');
  });
});
