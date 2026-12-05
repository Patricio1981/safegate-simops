import { describe, expect, it } from 'vitest';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  saveProjectSettings,
  seedDemoFacility,
  upsertProjectPermit,
} from '../services';
import { ISOLATION_REFERENCE_BLOCK_REASON } from '../services/issueState';
import {
  checkPermitSafetyAction,
  findSafeWindowAction,
  getSiteSafetyBriefingAction,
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

    // 5. Fail-closed rejection when unknown hazard codes are passed in CSV (AUD-13)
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

  it('inherits omitted fields for partial hypothetical overrides', async () => {
    const storage = createMemoryStorageAdapter();
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };
    const seeded = await seedDemoFacility({ projectKey: 'PLAT', presetId: 'ENERGY_PLANT' }, deps);
    const weldingKey = seeded.createdIssueKeys[1];

    const partial = await checkPermitSafetyAction(
      {
        issueKey: weldingKey,
        startTime: '2026-12-10T13:00:00.000Z',
        endTime: '2026-12-10T14:00:00.000Z',
      },
      deps,
    );

    expect(partial.ok).toBe(true);
    expect(partial.simopsStatus).not.toBe('INVALID');
    const validationErrors =
      'validationErrors' in partial && Array.isArray(partial.validationErrors)
        ? partial.validationErrors
        : [];
    expect(validationErrors.some((error) => error.code === 'INVALID_ZONE')).toBe(false);
    expect(validationErrors.some((error) => error.code === 'MISSING_HAZARDS')).toBe(false);
  });

  it('MCP check-permit-safety applies the v3.7.0 evidence gates like the issue path (AUD-14)', async () => {
    const storage = createMemoryStorageAdapter();
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);
    const base = {
      startTime: '2026-12-10T20:00:00.000Z',
      endTime: '2026-12-10T22:00:00.000Z',
      status: 'PENDING' as const,
      completedChecklistIds: [],
    };
    await upsertProjectPermit(
      'PLAT',
      { ...base, id: 'PLAT-80', issueKey: 'PLAT-80', title: 'Hot work, no gas test', zoneId: 'ZONE_A', hazards: ['HOT_WORK'] },
      storage,
    );
    await upsertProjectPermit(
      'PLAT',
      { ...base, id: 'PLAT-81', issueKey: 'PLAT-81', title: 'LOTO, no isolation ref', zoneId: 'ZONE_E', hazards: ['ELECTRICAL_LOTO'] },
      storage,
    );

    const gas = await checkPermitSafetyAction({ issueKey: 'PLAT-80' }, deps);
    expect(gas.ok).toBe(true);
    expect(gas.canApprove).toBe(false);
    expect(gas.blockReasons?.some((r) => r.includes('atmospheric test'))).toBe(true);

    const loto = await checkPermitSafetyAction({ issueKey: 'PLAT-81' }, deps);
    expect(loto.ok).toBe(true);
    expect(loto.canApprove).toBe(false);
    expect(loto.blockReasons).toContain(ISOLATION_REFERENCE_BLOCK_REASON);

    await upsertProjectPermit(
      'PLAT',
      { ...base, id: 'PLAT-81', issueKey: 'PLAT-81', title: 'LOTO, no isolation ref', zoneId: 'ZONE_E', hazards: ['ELECTRICAL_LOTO'], isolationReference: 'Lockbox LB-14' },
      storage,
    );
    const lotoRef = await checkPermitSafetyAction({ issueKey: 'PLAT-81' }, deps);
    expect(lotoRef.blockReasons ?? []).not.toContain(ISOLATION_REFERENCE_BLOCK_REASON);
  });

  it('clamps Rovo safe-window searches away from expired permit windows', async () => {
    const storage = createMemoryStorageAdapter();
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);

    await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-70',
        issueKey: 'PLAT-70',
        title: 'Expired hot work',
        zoneId: 'ZONE_B',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T07:00:00.000Z',
        endTime: '2026-12-10T09:00:00.000Z',
        status: 'PENDING',
        completedChecklistIds: [],
      },
      storage,
    );
    await upsertProjectPermit(
      'PLAT',
      {
        id: 'PLAT-71',
        issueKey: 'PLAT-71',
        title: 'Active fuel purge',
        zoneId: 'ZONE_B',
        hazards: ['FLAMMABLE_LINE'],
        startTime: '2026-12-10T08:00:00.000Z',
        endTime: '2026-12-10T10:00:00.000Z',
        status: 'ISSUED',
        completedChecklistIds: [],
      },
      storage,
    );

    const result = await findSafeWindowAction({ issueKey: 'PLAT-70' }, deps);
    expect(result.ok).toBe(true);
    expect(result.windows.length).toBeGreaterThan(0);
    for (const slot of result.windows) {
      expect(Date.parse(slot.startTime)).toBeGreaterThanOrEqual(
        Date.parse('2026-12-10T09:30:00.000Z'),
      );
    }
  });
});
