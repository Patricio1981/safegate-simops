import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import {
  evaluatePermit,
  findNextSafeWindow,
  getFacilityPreset,
  PermitRecord,
} from '../core';
import {
  approveAndIssuePermit,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getControlRoomState,
  getIssuePermitState,
  JiraSyncAdapter,
  savePermitParameters,
  saveProjectSettings,
  updateFacilityConfig,
  upsertProjectPermit,
} from './index';
import { checkPermitSafetyAction, getSiteSafetyBriefingAction } from '../rovo/actions';
import { RESTRICTED_ISSUE_KEY, RESTRICTED_ISSUE_TITLE } from './visibility';

const FIXED_NOW = () => new Date('2026-12-10T09:00:00Z');

describe('Issue Security Level visibility, intrinsic zone restrictions, and buffer persistence', () => {
  it('enforces Jira Issue Security Level visibility in Control Room, Issue Panel, and MCP without weakening SIMOPS safety', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const visibleSet = new Set(['SEC-101']);
    const jira: JiraSyncAdapter = {
      ...createNoopJiraSyncAdapter(),
      async fetchIssue(issueKey: string) {
        if (!visibleSet.has(issueKey.toUpperCase())) return null;
        return {
          issueKey,
          projectKey: 'SEC',
          summary: 'Visible Hot Work in Zone B',
          statusName: 'To Do',
          statusCategoryKey: 'new',
          labels: [],
          assigneeDisplayName: 'Operator A',
        };
      },
      async fetchIssuesVisibilityAndStatus(issueKeys: string[]) {
        const statusMap: Record<string, { statusName: string; statusCategoryKey: string }> = {};
        const visibleKeys = new Set<string>();
        for (const k of issueKeys) {
          const upper = k.toUpperCase();
          if (visibleSet.has(upper)) {
            visibleKeys.add(upper);
            statusMap[upper] = { statusName: 'To Do', statusCategoryKey: 'new' };
          }
        }
        return { statusMap, visibleKeys };
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };
    await saveProjectSettings('SEC', 'ENERGY_PLANT', 30, storage);

    // Secret permit (restricted by Issue Security Level) holds FLAMMABLE_LINE in ZONE_B
    const secretPermit: PermitRecord = {
      id: 'SEC-999',
      issueKey: 'SEC-999',
      title: 'CONFIDENTIAL Hydrocarbon Reactor Blowdown',
      zoneId: 'ZONE_B',
      hazards: ['FLAMMABLE_LINE'],
      startTime: '2026-12-10T10:00:00Z',
      endTime: '2026-12-10T12:00:00Z',
      status: 'ISSUED',
      completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
    };
    const visiblePermit: PermitRecord = {
      id: 'SEC-101',
      issueKey: 'SEC-101',
      title: 'Visible Hot Work in Zone B',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-10T10:30:00Z',
      endTime: '2026-12-10T12:00:00Z',
      status: 'PENDING',
      completedChecklistIds: [],
    };
    await upsertProjectPermit('SEC', secretPermit, storage);
    await upsertProjectPermit('SEC', visiblePermit, storage);

    // 1. Control Room hides SEC-999 from visible list, but STILL marks SEC-101 PROHIBITED with redacted conflict
    const room = await getControlRoomState({ projectKey: 'SEC' }, deps);
    expect(room.permits.map((p) => p.issueKey)).toEqual(['SEC-101']);
    expect(room.evaluations['SEC-999']).toBeUndefined();
    expect(room.evaluations['SEC-101']?.simopsStatus).toBe('PROHIBITED');
    expect(room.evaluations['SEC-101']?.conflicts[0]?.conflictingIssueKey).toBe(
      RESTRICTED_ISSUE_KEY,
    );
    expect(room.evaluations['SEC-101']?.conflicts[0]?.conflictingTitle).toBe(
      RESTRICTED_ISSUE_TITLE,
    );
    expect(JSON.stringify(room)).not.toContain('SEC-999');
    expect(JSON.stringify(room)).not.toContain('CONFIDENTIAL Hydrocarbon Reactor Blowdown');

    // 2. Issue Panel on SEC-101 preserves PROHIBITED block while redacting SEC-999
    const issueState = await getIssuePermitState(
      { issueKey: 'SEC-101', projectKey: 'SEC', actorAccountId: 'acct-1' },
      deps,
    );
    expect(issueState.evaluation?.simopsStatus).toBe('PROHIBITED');
    expect(issueState.evaluation?.conflicts[0]?.conflictingIssueKey).toBe(RESTRICTED_ISSUE_KEY);
    expect(JSON.stringify(issueState.evaluation)).not.toContain('SEC-999');

    // 3. MCP Briefing & Pre-flight check never leak SEC-999 while keeping PROHIBITED block
    const mcpBriefing = await getSiteSafetyBriefingAction({ projectKey: 'SEC' }, deps);
    expect(mcpBriefing.ok).toBe(true);
    expect(JSON.stringify(mcpBriefing)).not.toContain('SEC-999');
    expect(mcpBriefing.kpis?.prohibitedCollisions).toBe(1);

    const mcpPreflight = await checkPermitSafetyAction(
      {
        projectKey: 'SEC',
        zoneId: 'ZONE_B',
        hazards: 'HOT_WORK',
        startTime: '2026-12-10T10:30:00Z',
        endTime: '2026-12-10T12:00:00Z',
      },
      deps,
    );
    expect(mcpPreflight.ok).toBe(true);
    expect(mcpPreflight.simopsStatus).toBe('PROHIBITED');
    expect(JSON.stringify(mcpPreflight)).not.toContain('SEC-999');
  });

  it('enforces intrinsic zone hazard restrictions in evaluatePermit and findNextSafeWindow', () => {
    const energy = getFacilityPreset('ENERGY_PLANT');
    const substationFlammable: PermitRecord = {
      id: 'E-1',
      issueKey: 'E-1',
      title: 'Fuel line opening in Main Substation',
      zoneId: 'ZONE_C',
      hazards: ['FLAMMABLE_LINE'],
      startTime: '2026-12-10T10:00:00Z',
      endTime: '2026-12-10T12:00:00Z',
      status: 'PENDING',
      completedChecklistIds: ['fl_isolation_blind', 'fl_purge_inert', 'fl_vapor_barrier'],
    };
    const evalSub = evaluatePermit(substationFlammable, [], energy);
    expect(evalSub.simopsStatus).toBe('PROHIBITED');
    expect(evalSub.canApprove).toBe(false);

    // No future window can clear an intrinsically prohibited zone+hazard
    const slots = findNextSafeWindow(
      {
        zoneId: 'ZONE_C',
        hazards: ['FLAMMABLE_LINE'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T10:00:00Z',
        allowRestricted: true,
      },
      [],
      energy,
    );
    expect(slots).toHaveLength(0);

    // DATA_CENTER DC_UPS_ROOM HOT_WORK is intrinsically RESTRICTED (no CLEAR slot, RESTRICTED when allowed)
    const dc = getFacilityPreset('DATA_CENTER');
    const clearOnlySlots = findNextSafeWindow(
      {
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T10:00:00Z',
        allowRestricted: false,
      },
      [],
      dc,
    );
    expect(clearOnlySlots).toHaveLength(0);

    const restrictedSlots = findNextSafeWindow(
      {
        zoneId: 'DC_UPS_ROOM',
        hazards: ['HOT_WORK'],
        durationMinutes: 60,
        earliestStart: '2026-12-10T10:00:00Z',
        allowRestricted: true,
      },
      [],
      dc,
    );
    expect(restrictedSlots.length).toBeGreaterThan(0);
    expect(restrictedSlots[0].simopsStatus).toBe('RESTRICTED');
  });

  it('resolves human-readable display names without raw accountIds in audit trail and exposes fourEyes UI state', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const auditActors: string[] = [];
    const jira: JiraSyncAdapter = {
      ...createNoopJiraSyncAdapter(),
      async fetchCurrentUserDisplayName() {
        return 'Patricio Martinez';
      },
      async syncPermitState(_issueKey, permit, evaluation, options) {
        if (options?.actorName) {
          auditActors.push(options.actorName);
        }
        return {
          synced: true,
          labelsApplied: [],
          propertySynced: true,
          commentPosted: Boolean(options?.auditEvent),
        };
      },
    };
    const deps = { storage, jira, now: FIXED_NOW };
    await saveProjectSettings('PLAT', 'ENERGY_PLANT', 30, storage);

    const saved = await savePermitParameters(
      {
        issueKey: 'PLAT-501',
        projectKey: 'PLAT',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-10T10:00:00Z',
        endTime: '2026-12-10T12:00:00Z',
        actorAccountId: 'acct-patricio',
      },
      deps,
    );

    // Default project policy keeps allowSingleUserAdminOverride OFF -> canAdminSelfApprove is false
    expect(saved.fourEyes).toMatchObject({
      isSelfRequester: true,
      isFourEyesBlocked: true,
      projectAdminOverrideEnabled: false,
      canAdminSelfApprove: false,
      requestedBy: 'acct-patricio',
      requestedByDisplayName: 'Patricio Martinez',
    });

    // Enable project-level admin override toggle via ADMINISTER_PROJECTS
    await updateFacilityConfig(
      {
        projectKey: 'PLAT',
        presetId: 'ENERGY_PLANT',
        bufferMinutes: 30,
        allowSingleUserAdminOverride: true,
        overrideReason: 'Single-user evaluation audit test',
        actorAccountId: 'acct-patricio',
      },
      deps,
    );

    // Approving with admin override enabled records display name only (no accountId) in issuedBy and audit comment
    const issued = await approveAndIssuePermit(
      {
        issueKey: 'PLAT-501',
        projectKey: 'PLAT',
        completedChecklistIds: ['hw_gas_test', 'hw_fire_watch', 'hw_combustibles_cleared'],
        actorAccountId: 'acct-patricio',
        allowSelfApprovalOverride: true,
      },
      deps,
    );
    expect(issued.approved).toBe(true);
    expect(issued.permit?.issuedBy).toBe('Patricio Martinez');
    expect(auditActors).toContain('Patricio Martinez');
    expect(auditActors.join(' ')).not.toContain('acct-patricio');
  });

  it('persists 180-minute maximum safety buffer via updateFacilityConfig', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const deps = { storage, jira: createNoopJiraSyncAdapter(), now: FIXED_NOW };

    const updated = await updateFacilityConfig(
      { projectKey: 'BUF', presetId: 'DATA_CENTER', bufferMinutes: 180, actorAccountId: 'admin-1' },
      deps,
    );
    expect(updated.settings.bufferMinutes).toBe(180);
    expect(updated.facility.defaultBufferMinutes).toBe(180);
  });
});
