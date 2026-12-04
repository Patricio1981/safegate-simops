import { describe, expect, it } from 'vitest';
import { getRequiredChecklist, type PermitRecord } from '../core';
import {
  checkPermitSafetyAction,
  findSafeWindowAction,
  getSiteSafetyBriefingAction,
} from '../rovo/actions';
import { getControlRoomState, updateCustomFacility, updateFacilityConfig } from './controlRoomService';
import { seedDemoFacility } from './demoBlueprints';
import { getIssuePermitState } from './issueState';
import { createNoopJiraSyncAdapter, type JiraSyncOptions } from './jiraSync';
import {
  createMemoryStorageAdapter,
  getProjectSettings,
  listConfigAuditEntries,
  listProjectPermits,
  saveProjectSettings,
  upsertProjectPermit,
} from './storage';
import { evaluateWorkflowTransition } from './workflowValidator';

const NOW = new Date('2026-12-10T09:00:00.000Z');
const START = '2026-12-10T10:00:00.000Z';
const END = '2026-12-10T12:00:00.000Z';

function makePermit(overrides: Partial<PermitRecord> = {}): PermitRecord {
  const issueKey = overrides.issueKey ?? 'HOSP-1';
  const hazards = overrides.hazards ?? ['HOT_WORK'];
  return {
    id: overrides.id ?? issueKey,
    issueKey,
    title: overrides.title ?? 'Hot work in Hospital Wing',
    zoneId: overrides.zoneId ?? 'WING_A',
    hazards,
    startTime: overrides.startTime ?? START,
    endTime: overrides.endTime ?? END,
    status: overrides.status ?? 'ISSUED',
    completedChecklistIds:
      overrides.completedChecklistIds ?? getRequiredChecklist(hazards).map((c) => c.id),
    supervisorSignOff: overrides.supervisorSignOff ?? false,
    supervisorName: overrides.supervisorName,
    mitigationNotes: overrides.mitigationNotes,
  };
}

describe('CUSTOM Facility Topology — storage, governance, auto-revocation, and all entry points', () => {
  it('preserves CUSTOM in getProjectSettings and fails closed across workflowValidator when custom doc is missing', async () => {
    const storage = createMemoryStorageAdapter();
    await saveProjectSettings('HOSP', 'CUSTOM', 60, storage);

    const settings = await getProjectSettings('HOSP', storage);
    expect(settings.presetId).toBe('CUSTOM');
    expect(settings.bufferMinutes).toBe(60);

    // Without a custom facility document in KVS, workflowValidator MUST fail closed
    await upsertProjectPermit('HOSP', makePermit({ issueKey: 'HOSP-1', status: 'ISSUED' }), storage);
    const gate = await evaluateWorkflowTransition(
      { issue: { key: 'HOSP-1' } },
      { storage, now: () => NOW },
    );
    expect(gate.result).toBe(false);
    expect(gate.errorMessage).toMatch(/fail-closed/i);
  });

  it('requires ADMINISTER_PROJECTS and rejects Demo Seeder in CUSTOM mode', async () => {
    const storage = createMemoryStorageAdapter();
    const nonAdminJira = {
      ...createNoopJiraSyncAdapter(),
      async checkProjectPermission(_projectKey: string, permission: string) {
        return permission !== 'ADMINISTER_PROJECTS';
      },
    };

    await expect(
      updateCustomFacility(
        {
          projectKey: 'HOSP',
          facility: {
            name: 'Hospital Wing Renovation',
            zones: [{ id: 'WING_A', name: 'Wing A', level: 'GROUND' }],
          },
          actorAccountId: 'user-non-admin',
        },
        { storage, jira: nonAdminJira, now: () => NOW },
      ),
    ).rejects.toThrow(/ADMINISTER_PROJECTS/i);

    await expect(
      seedDemoFacility(
        { projectKey: 'HOSP', presetId: 'CUSTOM' },
        { storage, jira: createNoopJiraSyncAdapter(), now: () => NOW },
      ),
    ).rejects.toThrow(/Demo Seeder is disabled for CUSTOM/i);
  });

  it('auto-downgrades ISSUED permits to PENDING (REVOKED) when a topology update creates a PROHIBITED conflict', async () => {
    const storage = createMemoryStorageAdapter();
    const auditEvents: Array<{ issueKey: string; options?: JiraSyncOptions }> = [];
    const jira = {
      ...createNoopJiraSyncAdapter(),
      async syncPermitState(
        issueKey: string,
        permit: PermitRecord,
        evaluation: Parameters<ReturnType<typeof createNoopJiraSyncAdapter>['syncPermitState']>[2],
        options?: JiraSyncOptions,
      ) {
        auditEvents.push({ issueKey, options });
        return createNoopJiraSyncAdapter().syncPermitState(issueKey, permit, evaluation, options);
      },
    };

    // Start with two isolated zones — no conflict
    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            { id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' },
            { id: 'ROOF_HVAC', name: 'Rooftop Chiller Deck', level: 'ROOF' },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    await upsertProjectPermit(
      'HOSP',
      makePermit({
        issueKey: 'HOSP-1',
        zoneId: 'WING_A',
        hazards: ['HOT_WORK'],
        status: 'ISSUED',
      }),
      storage,
    );
    await upsertProjectPermit(
      'HOSP',
      makePermit({
        issueKey: 'HOSP-2',
        zoneId: 'ROOF_HVAC',
        hazards: ['OVERHEAD_CRANE'],
        status: 'ISSUED',
      }),
      storage,
    );

    // Now place ROOF_HVAC directly above WING_A -> OVERHEAD_CRANE above HOT_WORK is PROHIBITED!
    const updated = await updateCustomFacility(
      {
        projectKey: 'HOSP',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            { id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' },
            {
              id: 'ROOF_HVAC',
              name: 'Rooftop Chiller Deck',
              level: 'ROOF',
              zonesBelow: ['WING_A'],
            },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    expect(updated.customFacilityVersion).toBe(2);
    const permits = await listProjectPermits('HOSP', storage);
    const hosp1 = permits.find((p) => p.issueKey === 'HOSP-1')!;
    expect(hosp1.status).toBe('PENDING');
    expect(auditEvents.some((e) => e.issueKey === 'HOSP-1' && e.options?.auditEvent === 'REVOKED')).toBe(
      true,
    );
  });

  it('requires confirmation when removing an inherited restriction and logs version + removedRestrictions in config_audit', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();

    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            {
              id: 'MRI_SUITE',
              name: 'MRI Suite',
              level: 'GROUND',
              intrinsicRestrictions: [
                {
                  hazard: 'HOT_WORK',
                  severity: 'PROHIBITED',
                  reason: 'Magnet quench and cryogen safety.',
                },
              ],
            },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    // Removing the restriction without confirmation must fail
    await expect(
      updateCustomFacility(
        {
          projectKey: 'HOSP',
          facility: {
            name: 'Hospital Wing Renovation',
            zones: [{ id: 'MRI_SUITE', name: 'MRI Suite', level: 'GROUND', intrinsicRestrictions: [] }],
          },
          confirmRemovedRestrictions: false,
          actorAccountId: 'admin-1',
        },
        { storage, jira, now: () => NOW },
      ),
    ).rejects.toThrow(/Explicit confirmation is required/i);

    // With confirmation, it succeeds and records removedRestrictions in config_audit
    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [{ id: 'MRI_SUITE', name: 'MRI Suite', level: 'GROUND', intrinsicRestrictions: [] }],
        },
        confirmRemovedRestrictions: true,
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    const audit = await listConfigAuditEntries('HOSP', storage);
    expect(audit[0].topologyVersion).toBe(2);
    expect(audit[0].removedRestrictions).toContain('MRI_SUITE:HOT_WORK(PROHIBITED)');
  });

  it('allows deleting zones with only CANCELLED/EXPIRED permits and keeps Control Room/briefing healthy', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();

    await upsertProjectPermit(
      'HOSP',
      makePermit({ issueKey: 'HOSP-OLD', zoneId: 'LEGACY_WING', status: 'CANCELLED' }),
      storage,
    );

    const cr = await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [{ id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' }],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    expect(cr.facility.zones.map((z) => z.id)).toEqual(['WING_A']);
    expect(cr.unmappedPermits).toEqual([]);
    expect(cr.briefing.activePermitsCount).toBe(0);
  });

  it('propagates CUSTOM topology to every entry point: workflowValidator, MCP tools, Issue Panel, and Control Room', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();

    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            { id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' },
            {
              id: 'ROOF_HVAC',
              name: 'Rooftop Chiller Deck',
              level: 'ROOF',
              zonesBelow: ['WING_A'],
            },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    await upsertProjectPermit(
      'HOSP',
      makePermit({
        issueKey: 'HOSP-10',
        zoneId: 'ROOF_HVAC',
        hazards: ['OVERHEAD_CRANE'],
        status: 'ISSUED',
      }),
      storage,
    );
    await upsertProjectPermit(
      'HOSP',
      makePermit({
        issueKey: 'HOSP-11',
        zoneId: 'WING_A',
        hazards: ['HOT_WORK'],
        status: 'ISSUED',
      }),
      storage,
    );

    // 1. Workflow Validator blocks vertical PROHIBITED conflict on CUSTOM topology
    const gate = await evaluateWorkflowTransition(
      { issue: { key: 'HOSP-11' } },
      { storage, now: () => NOW },
    );
    expect(gate.result).toBe(false);
    expect(gate.errorMessage).toMatch(/PROHIBITED/i);

    // 2. Issue Panel sees CUSTOM facility and PROHIBITED conflict
    const panel = await getIssuePermitState(
      { issueKey: 'HOSP-11', projectKey: 'HOSP' },
      { storage, jira, now: () => NOW },
    );
    expect(panel.facility.name).toBe('Hospital Wing Renovation');
    expect(panel.evaluation?.simopsStatus).toBe('PROHIBITED');

    // 3. Control Room sees CUSTOM facility and 1 prohibited collision
    const cr = await getControlRoomState({ projectKey: 'HOSP' }, { storage, jira, now: () => NOW });
    expect(cr.facility.name).toBe('Hospital Wing Renovation');
    expect(cr.kpis.prohibitedCollisions).toBeGreaterThanOrEqual(1);

    // 4. MCP check-permit-safety uses CUSTOM topology
    const check = await checkPermitSafetyAction(
      {
        projectKey: 'HOSP',
        zoneId: 'WING_A',
        hazards: 'HOT_WORK',
        startTime: START,
        endTime: END,
      },
      { storage, jira, now: () => NOW },
    );
    expect(check.ok).toBe(true);
    expect(check.verdict).toBe('PROHIBITED');

    // 5. MCP find-safe-window uses CUSTOM topology
    const windows = await findSafeWindowAction(
      {
        projectKey: 'HOSP',
        zoneId: 'WING_A',
        hazards: 'HOT_WORK',
        durationMinutes: 120,
        earliestStart: START,
      },
      { storage, jira, now: () => NOW },
    );
    expect(windows.ok).toBe(true);
    expect(windows.windows.length).toBeGreaterThan(0);

    // 6. MCP get-site-safety-briefing returns CUSTOM facility zones
    const briefing = await getSiteSafetyBriefingAction(
      { projectKey: 'HOSP' },
      { storage, jira, now: () => NOW },
    );
    expect(briefing.ok).toBe(true);
    expect(briefing.facility).toBe('Hospital Wing Renovation');
  });

  it('blocks switching from CUSTOM to a built-in preset while active permits reference custom-only zones', async () => {
    const storage = createMemoryStorageAdapter();
    const jira = createNoopJiraSyncAdapter();

    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [{ id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' }],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira, now: () => NOW },
    );

    await upsertProjectPermit(
      'HOSP',
      makePermit({ issueKey: 'HOSP-50', zoneId: 'WING_A', status: 'ISSUED' }),
      storage,
    );

    await expect(
      updateFacilityConfig(
        { projectKey: 'HOSP', presetId: 'DATA_CENTER', actorAccountId: 'admin-1' },
        { storage, jira, now: () => NOW },
      ),
    ).rejects.toThrow(/WING_A.*HOSP-50/);

    // Once cancelled, switching back to DATA_CENTER succeeds
    await upsertProjectPermit(
      'HOSP',
      makePermit({ issueKey: 'HOSP-50', zoneId: 'WING_A', status: 'CANCELLED' }),
      storage,
    );
    const switched = await updateFacilityConfig(
      { projectKey: 'HOSP', presetId: 'DATA_CENTER', actorAccountId: 'admin-1' },
      { storage, jira, now: () => NOW },
    );
    expect(switched.settings.presetId).toBe('DATA_CENTER');
  });

  it('returns a clear warning if auto-revocation fails mid-loop and reconciles stale ISSUED permits on panel load', async () => {
    const storage = createMemoryStorageAdapter();
    const baseJira = createNoopJiraSyncAdapter();
    let failSyncForHosp1 = false;
    const flakyJira = {
      ...baseJira,
      async syncPermitState(
        issueKey: string,
        permit: PermitRecord,
        evaluation: Parameters<typeof baseJira.syncPermitState>[2],
        options?: JiraSyncOptions,
      ) {
        if (failSyncForHosp1 && issueKey === 'HOSP-1') {
          throw new Error('Simulated Jira API 503 during revocation sync');
        }
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };

    await updateCustomFacility(
      {
        projectKey: 'HOSP',
        clonedFromPresetId: 'DATA_CENTER',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            { id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' },
            { id: 'ROOF_HVAC', name: 'Rooftop Chiller Deck', level: 'ROOF' },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira: flakyJira, now: () => NOW },
    );

    await upsertProjectPermit(
      'HOSP',
      makePermit({ issueKey: 'HOSP-1', zoneId: 'WING_A', hazards: ['HOT_WORK'], status: 'ISSUED' }),
      storage,
    );
    await upsertProjectPermit(
      'HOSP',
      makePermit({
        issueKey: 'HOSP-2',
        zoneId: 'ROOF_HVAC',
        hazards: ['OVERHEAD_CRANE'],
        status: 'ISSUED',
      }),
      storage,
    );

    failSyncForHosp1 = true;
    const updated = await updateCustomFacility(
      {
        projectKey: 'HOSP',
        facility: {
          name: 'Hospital Wing Renovation',
          zones: [
            { id: 'WING_A', name: 'Surgical Wing A', level: 'GROUND' },
            {
              id: 'ROOF_HVAC',
              name: 'Rooftop Chiller Deck',
              level: 'ROOF',
              zonesBelow: ['WING_A'],
            },
          ],
        },
        actorAccountId: 'admin-1',
      },
      { storage, jira: flakyJira, now: () => NOW },
    );

    expect(updated.topologyUpdateWarning).toMatch(/HOSP-1/);
    expect(updated.topologyUpdateWarning).toMatch(/Simulated Jira API 503/);

    // Simulate a permit left stale as ISSUED in KVS (e.g. if KVS write was interrupted)
    await upsertProjectPermit(
      'HOSP',
      makePermit({ issueKey: 'HOSP-1', zoneId: 'WING_A', hazards: ['HOT_WORK'], status: 'ISSUED' }),
      storage,
    );
    failSyncForHosp1 = false;

    const panel = await getIssuePermitState(
      { issueKey: 'HOSP-1', projectKey: 'HOSP' },
      { storage, jira: flakyJira, now: () => NOW },
    );
    expect(panel.permit?.status).toBe('PENDING');
  });
});
