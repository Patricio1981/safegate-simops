import { describe, expect, it } from 'vitest';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  seedDemoFacility,
} from '../services';
import {
  checkPermitSafetyAction,
  findSafeWindowAction,
  getSiteSafetyBriefingAction,
  reschedulePermitWindowAction,
} from './actions';

const FIXED_NOW = () => new Date('2026-12-10T09:15:00Z');

describe('Rovo & MCP shared actions (deterministic & read-only MCP invariants)', () => {
  it('checks existing and hypothetical permits, finds safe windows, and generates site briefing', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();
    const deps = { storage, jira, now: FIXED_NOW };

    const seeded = await seedDemoFacility({ projectKey: 'PLAT', presetId: 'ENERGY_PLANT' }, deps);
    const weldingKey = seeded.createdIssueKeys[1]; // PROHIBITED HOT_WORK in ZONE_B

    // 1. Check existing PROHIBITED permit
    const check = await checkPermitSafetyAction({ issueKey: weldingKey }, deps);
    expect(check.ok).toBe(true);
    expect(check.verdict).toBe('PROHIBITED');
    expect(check.canApprove).toBe(false);
    expect(check.suggestedSafeWindows?.length).toBeGreaterThanOrEqual(1);

    // 2. Pre-flight hypothetical check (vertical drop collision under ZONE_D crane)
    const preflight = await checkPermitSafetyAction(
      {
        projectKey: 'PLAT',
        zoneId: 'ZONE_A',
        hazards: 'CONFINED_SPACE',
        startTime: '2026-12-10T13:30:00.000Z',
        endTime: '2026-12-10T15:00:00.000Z',
      },
      deps,
    );
    expect(preflight.ok).toBe(true);
    expect(preflight.verdict).toBe('PROHIBITED');

    // 3. Find deterministic safe windows for weldingKey
    const windowsRes = await findSafeWindowAction({ issueKey: weldingKey }, deps);
    expect(windowsRes.ok).toBe(true);
    expect(windowsRes.windows.length).toBeGreaterThanOrEqual(1);

    // 4. Get site safety briefing
    const briefing = await getSiteSafetyBriefingAction({ projectKey: 'PLAT' }, deps);
    expect(briefing.ok).toBe(true);
    expect(briefing.kpis?.prohibitedCollisions).toBe(2);
    expect(briefing.redZones).toContain('ZONE_B');

    // 5. Reschedule WITHOUT confirmed=true MUST be rejected
    const unconfirmed = await reschedulePermitWindowAction(
      {
        issueKey: weldingKey,
        startTime: windowsRes.windows[0].startTime,
        endTime: windowsRes.windows[0].endTime,
      },
      deps,
    );
    expect(unconfirmed.rescheduled).toBe(false);
    expect(unconfirmed.requiresConfirmation).toBe(true);

    // 6. Reschedule INTO a still-PROHIBITED slot MUST be rejected even with confirmed=true
    const unsafeSlot = await reschedulePermitWindowAction(
      {
        issueKey: weldingKey,
        startTime: '2026-12-10T10:30:00.000Z',
        endTime: '2026-12-10T12:00:00.000Z',
        confirmed: true,
      },
      deps,
    );
    expect(unsafeSlot.rescheduled).toBe(false);

    // 7. Reschedule INTO verified safe slot with confirmed=true succeeds and stays PENDING (never auto-ISSUED)
    const safeReschedule = await reschedulePermitWindowAction(
      {
        issueKey: weldingKey,
        startTime: windowsRes.windows[0].startTime,
        endTime: windowsRes.windows[0].endTime,
        confirmed: true,
      },
      deps,
    );
    expect(safeReschedule.rescheduled).toBe(true);
    expect(safeReschedule.simopsStatus).toBe('CLEAR');
    expect(safeReschedule.permitStatus).toBe('PENDING');

    // 8. Fail-closed rejection when unknown hazard codes are passed in CSV (AUD-13)
    const badCheck = await checkPermitSafetyAction(
      {
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: 'HOT_WORK, HYDROCARBON_LINE',
        startTime: '2026-12-10T14:00:00.000Z',
        endTime: '2026-12-10T15:00:00.000Z',
      },
      deps,
    );
    expect(badCheck.ok).toBe(false);
    expect(badCheck.simopsStatus).toBe('INVALID');

    const badWindow = await findSafeWindowAction(
      {
        projectKey: 'PLAT',
        zoneId: 'ZONE_E',
        hazards: 'UNKNOWN_HAZARD_CODE',
        durationMinutes: 60,
      },
      deps,
    );
    expect(badWindow.ok).toBe(false);

    // 9. v2.6.0: getSiteSafetyBriefingAction exposes facility zones & validHazardClasses for MCP discovery
    const discoveryBriefing = await getSiteSafetyBriefingAction({ projectKey: 'PLAT' }, deps);
    expect(discoveryBriefing.ok).toBe(true);
    expect(discoveryBriefing.zones?.map((z) => z.id)).toContain('ZONE_B');
    expect(discoveryBriefing.validHazardClasses).toContain('HOT_WORK');

    // 10. v2.6.0: Actions catch permission/missing-issue errors gracefully instead of throwing
    const denyingJira = {
      ...createNoopJiraSyncAdapter(),
      async checkProjectPermission() {
        return false;
      },
      async fetchIssue() {
        return null;
      },
    };
    const deniedDeps = { storage, jira: denyingJira, now: FIXED_NOW };
    const deniedBriefing = await getSiteSafetyBriefingAction({ projectKey: 'PLAT' }, deniedDeps);
    expect(deniedBriefing.ok).toBe(false);
    expect(deniedBriefing.error).toContain('Access denied');

    const deniedIssueCheck = await checkPermitSafetyAction({ issueKey: 'PLAT-101' }, deniedDeps);
    expect(deniedIssueCheck.ok).toBe(false);
    expect(deniedIssueCheck.error).toContain('Access denied');
  });
});
