import { describe, expect, it } from 'vitest';
import { getFacilityPreset } from '../core';
import {
  applySafeWindow,
  approveAndIssuePermit,
  cancelPermit,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  inferDraftFromIssueTitle,
  savePermitParameters,
  seedDemoFacility,
} from './index';

const FIXED_NOW = () => new Date('2026-12-10T09:15:00Z');

describe('permitService — storage, deterministic gate & demo seeders', () => {
  it('enforces PROHIBITED block, computes Safe Window, and issues only after checklist', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };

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
    const storage = createMemoryStorageAdapter();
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
    const storageA = createMemoryStorageAdapter();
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

    const storageB = createMemoryStorageAdapter();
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

    const room = await getControlRoomState({ projectKey: 'DCX' }, { storage: storageB, now: FIXED_NOW });
    expect(room.permits).toHaveLength(6);
  });
});
