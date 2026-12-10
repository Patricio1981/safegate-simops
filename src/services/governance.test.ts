import { evidenceReadyStorage } from './testSupport/evidenceReady';
import { describe, expect, it } from 'vitest';
import {
  DATA_CENTER_FACILITY,
  ENERGY_PLANT_FACILITY,
  evaluatePermit,
  findNextSafeWindow,
  getRequiredChecklist,
  PermitRecord,
} from '../core';
import { updateFacilityConfig } from './controlRoomService';
import { seedDemoFacility } from './demoBlueprints';
import { createNoopJiraSyncAdapter, JiraSyncOptions } from './jiraSync';
import { approveAndIssuePermit, savePermitParameters } from './permitService';
import {
  createMemoryStorageAdapter,
  listConfigAuditEntries,
  saveProjectSettings,
  upsertProjectPermit,
} from './storage';
import { evaluateWorkflowTransition } from './workflowValidator';

const NOW = new Date('2026-12-03T08:00:00.000Z');
const FUTURE_START = '2026-12-03T10:00:00.000Z';
const FUTURE_END = '2026-12-03T12:00:00.000Z';

describe('PTW governance, auto-revocation, admin permissions, and input resilience', () => {
  it('live KVS workflow validator blocks pending, blocked, and expired ISSUED permits while passing unconfigured and valid ISSUED issues', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    await saveProjectSettings('OPS', 'ENERGY_PLANT', 30, storage);
    const hotChecklist = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

    // 1. v3.9.0 (F-04): an unconfigured issue is blocked unless the project opted out
    const unconfigured = await evaluateWorkflowTransition(
      { issue: { key: 'OPS-999' } },
      { storage, now: () => NOW },
    );
    expect(unconfigured.result).toBe(false);
    await saveProjectSettings('OPS', 'ENERGY_PLANT', 30, storage, { permitRequired: false });
    const optedOut = await evaluateWorkflowTransition(
      { issue: { key: 'OPS-999' } },
      { storage, now: () => NOW },
    );
    expect(optedOut.result).toBe(true);

    // 2. PENDING permit is blocked
    await upsertProjectPermit(
      'OPS',
      {
        id: 'OPS-1',
        issueKey: 'OPS-1',
        title: 'Pending welding',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        status: 'PENDING',
        completedChecklistIds: hotChecklist,
      },
      storage,
    );
    const pendingRes = await evaluateWorkflowTransition(
      { issue: { key: 'OPS-1' } },
      { storage, now: () => NOW },
    );
    expect(pendingRes.result).toBe(false);
    expect(pendingRes.errorMessage).toContain('PENDING');

    // 3. Valid active ISSUED permit passes
    await upsertProjectPermit(
      'OPS',
      {
        id: 'OPS-2',
        issueKey: 'OPS-2',
        title: 'Issued welding',
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        status: 'ISSUED',
        completedChecklistIds: getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id),
      },
      storage,
    );
    const validIssued = await evaluateWorkflowTransition(
      { issue: { key: 'OPS-2' } },
      { storage, now: () => NOW },
    );
    expect(validIssued.result).toBe(true);

    // 4. Same ISSUED permit becomes BLOCKED once live clock passes endTime (no Jira re-sync needed)
    const afterExpiry = await evaluateWorkflowTransition(
      { issue: { key: 'OPS-2' } },
      { storage, now: () => new Date('2026-12-03T12:01:00.000Z') },
    );
    expect(afterExpiry.result).toBe(false);
    expect(afterExpiry.errorMessage).toContain('expired');
  });

  it('unchecking mandatory checklist items on an ISSUED permit auto-downgrades it to PENDING and logs REVOKED audit', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const baseJira = createNoopJiraSyncAdapter();
    const auditEvents: Array<JiraSyncOptions['auditEvent']> = [];
    const jira = {
      ...baseJira,
      async syncPermitState(
        issueKey: string,
        permit: PermitRecord,
        evaluation: ReturnType<typeof evaluatePermit>,
        options?: JiraSyncOptions,
      ) {
        if (options?.auditEvent) auditEvents.push(options.auditEvent);
        return baseJira.syncPermitState(issueKey, permit, evaluation, options);
      },
    };
    const deps = { storage, jira, now: () => NOW };
    await saveProjectSettings('OPS', 'ENERGY_PLANT', 30, storage);
    const hotChecklist = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);

    await savePermitParameters(
      {
        issueKey: 'OPS-10',
        projectKey: 'OPS',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: hotChecklist,
        actorAccountId: 'user-requester',
      },
      deps,
    );

    const issued = await approveAndIssuePermit(
      {
        issueKey: 'OPS-10',
        projectKey: 'OPS',
        completedChecklistIds: hotChecklist,
        actorAccountId: 'user-issuer',
        actorName: 'Jira Account user-issuer',
      },
      deps,
    );
    expect(issued.approved).toBe(true);
    expect(issued.permit?.status).toBe('ISSUED');

    // Now clear checklist while keeping exact same scope -> must auto-downgrade to PENDING
    const downgraded = await savePermitParameters(
      {
        issueKey: 'OPS-10',
        projectKey: 'OPS',
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: [],
        actorAccountId: 'user-editor',
      },
      deps,
    );
    expect(downgraded.permit?.status).toBe('PENDING');
    expect(downgraded.permit?.issuedBy).toBeUndefined();
    expect(auditEvents).toContain('REVOKED');
  });

  it('config updates and demo seeding require ADMINISTER_PROJECTS, log config audit, and protect non-demo permits', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const baseJira = createNoopJiraSyncAdapter();
    const editorOnlyJira = {
      ...baseJira,
      async checkProjectPermission(_projectKey: string, permission: string) {
        return permission !== 'ADMINISTER_PROJECTS';
      },
    };

    await expect(
      updateFacilityConfig(
        { projectKey: 'OPS', presetId: 'DATA_CENTER', bufferMinutes: 60, actorAccountId: 'u1' },
        { storage, jira: editorOnlyJira, now: () => NOW },
      ),
    ).rejects.toThrow(/ADMINISTER_PROJECTS/);

    await expect(
      seedDemoFacility(
        { projectKey: 'OPS', presetId: 'DATA_CENTER' },
        { storage, jira: editorOnlyJira, now: () => NOW },
      ),
    ).rejects.toThrow(/ADMINISTER_PROJECTS/);

    // Admin config update succeeds and writes KVS config audit entry (default preset is DATA_CENTER)
    await updateFacilityConfig(
      { projectKey: 'OPS', presetId: 'ENERGY_PLANT', bufferMinutes: 60, actorAccountId: 'admin-1' },
      { storage, jira: baseJira, now: () => NOW },
    );
    const auditLog = await listConfigAuditEntries('OPS', storage);
    expect(auditLog).toHaveLength(1);
    expect(auditLog[0]).toMatchObject({
      actorAccountId: 'admin-1',
      previousPresetId: 'DATA_CENTER',
      nextPresetId: 'ENERGY_PLANT',
      previousBufferMinutes: 30,
      nextBufferMinutes: 60,
    });
    await updateFacilityConfig(
      { projectKey: 'OPS', presetId: 'DATA_CENTER', bufferMinutes: 60, actorAccountId: 'admin-1' },
      { storage, jira: baseJira, now: () => NOW },
    );

    // Real non-demo permit blocks destructive demo seeding server-side
    await savePermitParameters(
      {
        issueKey: 'OPS-77',
        projectKey: 'OPS',
        zoneId: 'DC_GEN_YARD',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        actorAccountId: 'user-requester',
      },
      { storage, jira: baseJira, now: () => NOW },
    );
    await expect(
      seedDemoFacility(
        { projectKey: 'OPS', presetId: 'DATA_CENTER' },
        { storage, jira: baseJira, now: () => NOW },
      ),
    ).rejects.toThrow(/non-demo active permit/);
  });

  it('enforces Four-Eyes separation of duties with optional Project Admin single-user override', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const baseJira = createNoopJiraSyncAdapter();
    const deps = { storage, jira: baseJira, now: () => NOW };
    await saveProjectSettings('OPS', 'ENERGY_PLANT', 30, storage);
    const checklist = getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id);

    await savePermitParameters(
      {
        issueKey: 'OPS-40',
        projectKey: 'OPS',
        zoneId: 'ZONE_E',
        hazards: ['PRESSURE_NDT'],
        startTime: FUTURE_START,
        endTime: FUTURE_END,
        completedChecklistIds: checklist,
        actorAccountId: 'same-user',
      },
      deps,
    );

    // Self-approval without override is blocked
    const blocked = await approveAndIssuePermit(
      {
        issueKey: 'OPS-40',
        projectKey: 'OPS',
        completedChecklistIds: checklist,
        actorAccountId: 'same-user',
        actorName: 'Jira Account same-user',
      },
      deps,
    );
    expect(blocked.approved).toBe(false);
    expect(blocked.permit?.status).toBe('PENDING');

    // Different user succeeds (Four-Eyes satisfied)
    const approved = await approveAndIssuePermit(
      {
        issueKey: 'OPS-40',
        projectKey: 'OPS',
        completedChecklistIds: checklist,
        actorAccountId: 'second-user',
        actorName: 'Jira Account second-user',
      },
      deps,
    );
    expect(approved.approved).toBe(true);
    expect(approved.permit?.status).toBe('ISSUED');
  });

  it('PENDING drafts never downgrade an active ISSUED permit, and demo seeder never emits ISSUED + PROHIBITED', async () => {
    const storage = evidenceReadyStorage(createMemoryStorageAdapter());
    const jira = createNoopJiraSyncAdapter();
    const seeded = await seedDemoFacility(
      { projectKey: 'PLAT', presetId: 'DATA_CENTER' },
      { storage, jira, now: () => NOW },
    );

    const issuedPermits = seeded.controlRoom.permits.filter((p) => p.status === 'ISSUED');
    expect(issuedPermits.length).toBeGreaterThan(0);
    for (const p of issuedPermits) {
      const ev = seeded.controlRoom.evaluations[p.issueKey];
      expect(ev.simopsStatus).not.toBe('PROHIBITED');
      expect(ev.canApprove).toBe(true);
    }

    // Conflicting PENDING permits are still PROHIBITED against the ISSUED permits
    const pendingBlocked = seeded.controlRoom.permits.filter(
      (p) => p.status === 'PENDING' && seeded.controlRoom.evaluations[p.issueKey].simopsStatus === 'PROHIBITED',
    );
    expect(pendingBlocked.length).toBeGreaterThanOrEqual(2);
  });

  it('accepts ISO timestamps without seconds and fails closed on corrupt active neighbor permits', () => {
    const validNoSeconds: PermitRecord = {
      id: 'OPS-50',
      issueKey: 'OPS-50',
      title: 'No-seconds timestamp check',
      zoneId: 'DC_GEN_YARD',
      hazards: ['PRESSURE_NDT'],
      startTime: '2026-12-03T10:30Z',
      endTime: '2026-12-03T12:30Z',
      status: 'PENDING',
      completedChecklistIds: getRequiredChecklist(['PRESSURE_NDT']).map((c) => c.id),
    };
    const okEval = evaluatePermit(validNoSeconds, [], DATA_CENTER_FACILITY);
    expect(okEval.simopsStatus).toBe('CLEAR');
    expect(okEval.canApprove).toBe(true);

    const corruptNeighbor: PermitRecord = {
      id: 'OPS-BAD',
      issueKey: 'OPS-BAD',
      title: 'Corrupt neighbor',
      zoneId: 'ZONE_A',
      hazards: ['HOT_WORK'],
      startTime: 'not-a-date',
      endTime: 'also-bad',
      status: 'ISSUED',
      completedChecklistIds: [],
    };
    const candidate: PermitRecord = {
      id: 'OPS-51',
      issueKey: 'OPS-51',
      title: 'Candidate',
      zoneId: 'ZONE_A',
      hazards: ['FLAMMABLE_LINE'],
      startTime: FUTURE_START,
      endTime: FUTURE_END,
      status: 'PENDING',
      completedChecklistIds: getRequiredChecklist(['FLAMMABLE_LINE']).map((c) => c.id),
    };
    const corruptEval = evaluatePermit(candidate, [corruptNeighbor], ENERGY_PLANT_FACILITY);
    expect(corruptEval.simopsStatus).toBe('INVALID');
    expect(corruptEval.canApprove).toBe(false);
    expect(corruptEval.validationErrors.some((e) => e.code === 'CORRUPT_NEIGHBOR_PERMIT')).toBe(
      true,
    );

    const windows = findNextSafeWindow(
      {
        zoneId: 'ZONE_A',
        hazards: ['FLAMMABLE_LINE'],
        durationMinutes: 120,
        earliestStart: FUTURE_START,
      },
      [corruptNeighbor],
      ENERGY_PLANT_FACILITY,
    );
    expect(windows).toEqual([]);
  });
});
