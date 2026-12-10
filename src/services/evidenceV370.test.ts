import { describe, expect, it } from 'vitest';
import {
  buildCsv,
  defaultProfile,
  evaluateGasReadings,
  findNextSafeWindow,
  getFacilityPreset,
  getRequiredChecklist,
  PermitRecord,
  resolveProfile,
  sanitizeCsvCell,
  US_REFERENCE_PARAMETERS,
  validateParameterValue,
} from '../core';
import {
  appendConfigAuditEntry,
  approveAndIssuePermit,
  cancelPermit,
  closePermit,
  CONFIG_AUDIT_RETENTION,
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  getConfigAuditExport,
  getProjectSettings,
  JiraSyncAdapter,
  JiraSyncOptions,
  listConfigAuditEntries,
  recordGasReading,
  resolveActorDisplayLabel,
  savePermitParameters,
  StorageAdapter,
  updateParameterProfile,
  upsertProjectPermit,
} from './index';
import { saveEmergencyStopState } from './storage';

const NOW = new Date('2026-12-05T08:00:00.000Z');
const HOT = getRequiredChecklist(['HOT_WORK']).map((c) => c.id);
const LOTO = getRequiredChecklist(['ELECTRICAL_LOTO']).map((c) => c.id);

function jiraWith(overrides: Partial<JiraSyncAdapter> = {}): JiraSyncAdapter {
  return {
    ...createNoopJiraSyncAdapter(),
    fetchCurrentUserDisplayName: async () => 'Current User',
    fetchUserDisplayName: async (id: string) => (id === 'issuer-1' ? 'Iris Issuer' : `Name of ${id}`),
    ...overrides,
  };
}

function deps(storage: StorageAdapter = createMemoryStorageAdapter(), jira = jiraWith()) {
  return { storage, jira, now: () => NOW };
}

async function seedPending(
    d: ReturnType<typeof deps>,
    hazards: PermitRecord['hazards'] = ['HOT_WORK'],
    key = 'EV-1',
) {
  await savePermitParameters(
    {
      issueKey: key,
      projectKey: 'EV',
      zoneId: 'DC_ROOF_CHILLER',
      hazards,
      startTime: '2026-12-05T09:00:00.000Z',
      endTime: '2026-12-05T11:00:00.000Z',
      team: 'Crew',
      completedChecklistIds: getRequiredChecklist(hazards).map((c) => c.id),
      actorAccountId: 'req-1',
    },
    d,
  );
}

const goodReading = {
  takenAt: '2026-12-05T07:40:00.000Z',
  o2Pct: 20.9,
  lelPct: 0,
  h2sPpm: 0,
  coPpm: 2,
  detectorId: 'MX4-0193',
  testerName: 'J. Ortega',
};

describe('v3.7.0 US reference parameter profile (R-53)', () => {
  it('defaults equal the R-53 table', () => {
    expect(defaultProfile()).toEqual({
      o2MinPct: 19.5,
      o2MaxPct: 23.5,
      lelConfinedPct: 10,
      lelHotWorkPct: 0,
      h2sMaxPpm: 10,
      coMaxPpm: 35,
      readingValidityMinutes: 60,
    });
  });

  it('every parameter shows a source (extract text or "SafeGate default")', () => {
    for (const def of US_REFERENCE_PARAMETERS) {
      expect(def.source.length).toBeGreaterThan(5);
    }
    // v3.9.0 (F-06): hot-work LEL is a fixed SafeGate rule.
    expect(US_REFERENCE_PARAMETERS.find((d) => d.id === 'lelHotWorkPct')?.source).toBe(
      'SafeGate rule',
    );
  });

  it('rejects values looser than the floor and accepts stricter ones', () => {
    expect(validateParameterValue('h2sMaxPpm', 25)).toMatch(/range|looser/);
    expect(validateParameterValue('h2sMaxPpm', 20)).toBeNull();
    expect(validateParameterValue('coMaxPpm', 60)).not.toBeNull();
    expect(validateParameterValue('lelHotWorkPct', 10)).not.toBeNull();
    expect(validateParameterValue('lelHotWorkPct', 5)).not.toBeNull(); // v3.9.0: fixed at 0
    expect(validateParameterValue('lelHotWorkPct', 0)).toBeNull();
    expect(validateParameterValue('lelConfinedPct', 12)).not.toBeNull();
    expect(validateParameterValue('o2MinPct', 19)).not.toBeNull();
    expect(validateParameterValue('o2MinPct', 20)).toBeNull();
    expect(validateParameterValue('o2MaxPct', 24)).not.toBeNull();
    expect(validateParameterValue('readingValidityMinutes', 300)).not.toBeNull();
    expect(validateParameterValue('readingValidityMinutes', 30)).toBeNull();
  });

  it('ignores a corrupt or looser stored override (fails closed to the default)', () => {
    const p = resolveProfile({ h2sMaxPpm: 50, coMaxPpm: 25 } as never);
    expect(p.h2sMaxPpm).toBe(10);
    expect(p.coMaxPpm).toBe(25);
  });

  it('server rejects a looser value, persists a stricter one and audits old/new/actor/time', async () => {
    const d = deps(createMemoryStorageAdapter(), jiraWith({ checkProjectPermission: async () => true }));
    await expect(
      updateParameterProfile(
        { projectKey: 'EV', parameterId: 'h2sMaxPpm', value: 25, actorAccountId: 'admin-1' },
        d,
      ),
    ).rejects.toThrow(/H2S|Hydrogen sulfide/i);

    await updateParameterProfile(
      { projectKey: 'EV', parameterId: 'h2sMaxPpm', value: 5, actorAccountId: 'admin-1' },
      d,
    );
    const settings = await getProjectSettings('EV', d.storage);
    expect(resolveProfile(settings.parameterOverrides).h2sMaxPpm).toBe(5);
    const audit = await listConfigAuditEntries('EV', d.storage);
    expect(audit[0]).toMatchObject({
      eventType: 'PARAMETER_CHANGE',
      parameterId: 'h2sMaxPpm',
      previousValue: 10,
      nextValue: 5,
      actorDisplayName: 'Name of admin-1',
      timestamp: NOW.toISOString(),
    });
  });

  it('only a Project Admin can change the profile', async () => {
    const d = deps(
      createMemoryStorageAdapter(),
      jiraWith({ checkProjectPermission: async (_k, perm) => perm !== 'ADMINISTER_PROJECTS' }),
    );
    await expect(
      updateParameterProfile(
        { projectKey: 'EV', parameterId: 'coMaxPpm', value: 20, actorAccountId: 'user-2' },
        d,
      ),
    ).rejects.toThrow();
  });
});

describe('v3.7.0 gas readings gate issuance (R-40, R-41)', () => {
  it('blocks a hot work permit with no recorded atmospheric test', async () => {
    const d = deps();
    await seedPending(d);
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/atmospheric test/i);
  });

  it('issues with a fresh in-limit reading and keeps tester/time per reading', async () => {
    const d = deps();
    await seedPending(d);
    const after = await recordGasReading(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'tester-9', reading: goodReading },
      d,
    );
    expect(after.permit?.gasReadings?.[0]).toMatchObject({
      testerName: 'J. Ortega',
      detectorId: 'MX4-0193',
      takenAt: '2026-12-05T07:40:00.000Z',
      recordedByDisplayName: 'Name of tester-9',
    });
    expect(after.gasEvaluation?.ok).toBe(true);
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(res.approved).toBe(true);
  });

  it('blocks when LEL is above the hot-work default (0 %)', async () => {
    const d = deps();
    await seedPending(d);
    await recordGasReading(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 't', reading: { ...goodReading, lelPct: 2 } },
      d,
    );
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/LEL 2/);
  });

  it('blocks when the latest test is older than the validity window', async () => {
    const d = deps();
    await seedPending(d);
    await recordGasReading(
      {
        issueKey: 'EV-1',
        projectKey: 'EV',
        actorAccountId: 't',
        reading: { ...goodReading, takenAt: '2026-12-05T06:30:00.000Z' },
      },
      d,
    );
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(res.approved).toBe(false);
    expect(res.evaluation?.blockReasons.join(' ')).toMatch(/90 min old/);
  });

  it('rejects a reading without tester or with a future time', async () => {
    const d = deps();
    await seedPending(d);
    await expect(
      recordGasReading(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 't', reading: { ...goodReading, testerName: '' } },
        d,
      ),
    ).rejects.toThrow(/Tester/);
    await expect(
      recordGasReading(
        {
          issueKey: 'EV-1',
          projectKey: 'EV',
          actorAccountId: 't',
          reading: { ...goodReading, takenAt: '2026-12-05T09:00:00.000Z' },
        },
        d,
      ),
    ).rejects.toThrow(/future/);
  });

  it('a stricter project H2S limit blocks a reading the default would accept', () => {
    const permit = { hazards: ['CONFINED_SPACE'] as PermitRecord['hazards'], gasReadings: [
      { ...goodReading, h2sPpm: 8, lelPct: 0, id: 'r', recordedAt: goodReading.takenAt },
    ] };
    expect(evaluateGasReadings(permit, defaultProfile(), NOW.getTime()).ok).toBe(true);
    expect(evaluateGasReadings(permit, resolveProfile({ h2sMaxPpm: 5 }), NOW.getTime()).ok).toBe(false);
  });

  it('clears recorded readings when the permit scope changes', async () => {
    const d = deps();
    await seedPending(d);
    await recordGasReading(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 't', reading: goodReading },
      d,
    );
    const moved = await savePermitParameters(
      {
        issueKey: 'EV-1',
        projectKey: 'EV',
        zoneId: 'DC_HALL_A',
        hazards: ['HOT_WORK'],
        startTime: '2026-12-05T09:00:00.000Z',
        endTime: '2026-12-05T11:00:00.000Z',
        actorAccountId: 'req-1',
      },
      d,
    );
    expect(moved.permit?.gasReadings ?? []).toHaveLength(0);
  });
});

describe('v3.7.0 isolation / LOTO reference (T11)', () => {
  it('blocks a LOTO permit without an isolation reference, issues with one', async () => {
    const d = deps();
    await seedPending(d, ['ELECTRICAL_LOTO'], 'EV-2');
    const blocked = await approveAndIssuePermit(
      { issueKey: 'EV-2', projectKey: 'EV', completedChecklistIds: LOTO, actorAccountId: 'issuer-1' },
      d,
    );
    expect(blocked.approved).toBe(false);
    expect(blocked.evaluation?.blockReasons.join(' ')).toMatch(/isolation/i);
    const ok = await approveAndIssuePermit(
      {
        issueKey: 'EV-2',
        projectKey: 'EV',
        completedChecklistIds: LOTO,
        isolationReference: 'Lockbox LB-14, isolation cert IC-2231',
        actorAccountId: 'issuer-1',
      },
      d,
    );
    expect(ok.approved).toBe(true);
    expect(ok.permit?.isolationReference).toBe('Lockbox LB-14, isolation cert IC-2231');
  });
});

describe('v3.7.0 permit close-out (T14)', () => {
  async function issuedPermit(d: ReturnType<typeof deps>) {
    await seedPending(d);
    await recordGasReading({ issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 't', reading: goodReading }, d);
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(res.approved).toBe(true);
  }

  it('closes an ISSUED permit as COMPLETED with an audit comment', async () => {
    const events: JiraSyncOptions[] = [];
    const base = jiraWith();
    const d = deps(createMemoryStorageAdapter(), {
      ...base,
      syncPermitState: async (k, p, e, o) => {
        if (o) events.push(o);
        return base.syncPermitState(k, p, e, o);
      },
    });
    await issuedPermit(d);
    const closed = await closePermit(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'issuer-1', note: 'Area inspected, returned to ops' },
      d,
    );
    expect(closed.permit).toMatchObject({
      status: 'CANCELLED',
      closeReason: 'COMPLETED',
      closedAt: NOW.toISOString(),
      closedByDisplayName: 'Iris Issuer',
    });
    expect(events.at(-1)?.auditEvent).toBe('CLOSED');
  });

  it('refuses to close a permit that is not ISSUED', async () => {
    const d = deps();
    await seedPending(d);
    await expect(
      closePermit({ issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'issuer-1' }, d),
    ).rejects.toThrow(/ISSUED/);
  });

  it('cancel records closeReason REVOKED', async () => {
    const d = deps();
    await seedPending(d);
    const res = await cancelPermit(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'issuer-1', reason: 'Weather hold' },
      d,
    );
    expect(res.permit).toMatchObject({ closeReason: 'REVOKED', closeNote: 'Weather hold' });
  });
});

describe('v3.7.0 audit retention and export (T12, T13)', () => {
  it('keeps far more than 50 configuration events', async () => {
    const storage = createMemoryStorageAdapter();
    for (let i = 0; i < 120; i += 1) {
      await appendConfigAuditEntry(
        'EV',
        {
          timestamp: new Date(NOW.getTime() + i * 1000).toISOString(),
          actorAccountId: 'a',
          previousPresetId: 'DATA_CENTER',
          nextPresetId: 'DATA_CENTER',
          previousBufferMinutes: 30,
          nextBufferMinutes: 30,
        },
        storage,
      );
    }
    expect(CONFIG_AUDIT_RETENTION).toBeGreaterThanOrEqual(500);
    expect(await listConfigAuditEntries('EV', storage)).toHaveLength(120);
  });

  it('export returns every retained event without account IDs and states the retention limit', async () => {
    const d = deps();
    for (let i = 0; i < 30; i += 1) {
      await appendConfigAuditEntry(
        'EV',
        {
          timestamp: new Date(NOW.getTime() + i * 1000).toISOString(),
          actorAccountId: 'acc-secret',
          actorDisplayName: 'Admin',
          previousPresetId: 'DATA_CENTER',
          nextPresetId: 'DATA_CENTER',
          previousBufferMinutes: 30,
          nextBufferMinutes: 30,
        },
        d.storage,
      );
    }
    const out = await getConfigAuditExport({ projectKey: 'EV' }, d);
    expect(out.entries).toHaveLength(30);
    expect(out.retentionLimit).toBe(CONFIG_AUDIT_RETENTION);
    expect(JSON.stringify(out)).not.toContain('acc-secret');
  });

  it('CSV cells cannot start a formula and are quoted', () => {
    expect(sanitizeCsvCell('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(sanitizeCsvCell('+1')).toBe(`'+1`);
    expect(sanitizeCsvCell('-1')).toBe(`'-1`);
    expect(sanitizeCsvCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(sanitizeCsvCell('\tx')).toBe(`'\tx`);
    expect(sanitizeCsvCell('line1\nline2')).toBe('line1 line2');
    const csv = buildCsv(['a', 'b'], [['say "hi"', 3]]);
    expect(csv.startsWith('﻿"a","b"\r\n')).toBe(true);
    expect(csv).toContain('"say ""hi""","3"');
  });
});

describe('v3.7.0 actor label never exposes an accountId (T18 / point 8)', () => {
  it('uses the named user lookup, not /myself', async () => {
    const label = await resolveActorDisplayLabel({
      actorAccountId: 'issuer-1',
      jira: jiraWith({ fetchCurrentUserDisplayName: async () => 'Someone Else' }),
    });
    expect(label).toBe('Iris Issuer');
  });

  it('falls back to a neutral label without the id', async () => {
    const label = await resolveActorDisplayLabel({
      actorAccountId: '712020:abc-secret',
      jira: { ...createNoopJiraSyncAdapter(), fetchUserDisplayName: async () => null },
    });
    expect(label).not.toContain('712020');
    expect(label).not.toMatch(/Jira Account/);
  });
});

describe('v3.7.0 Emergency Stop race at issue time (T07)', () => {
  it('reverts to PENDING when the stop is triggered between the first read and the write', async () => {
    const mem = createMemoryStorageAdapter();
    let permitWrites = 0;
    const storage: StorageAdapter = {
      ...mem,
      async set(key, value) {
        await mem.set(key, value);
        if (key.includes(':permit:EV-1') && (value as PermitRecord).status === 'ISSUED') {
          permitWrites += 1;
          await saveEmergencyStopState(
            'EV',
            { active: true, reason: 'Gas alarm', triggeredAt: NOW.toISOString(), triggeredByDisplayName: 'Ops', revokedIssueKeys: [] },
            mem,
          );
        }
      },
    };
    const d = deps(storage);
    await seedPending(d);
    await recordGasReading({ issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 't', reading: goodReading }, d);
    const res = await approveAndIssuePermit(
      { issueKey: 'EV-1', projectKey: 'EV', completedChecklistIds: HOT, actorAccountId: 'issuer-1' },
      d,
    );
    expect(permitWrites).toBe(1);
    expect(res.approved).toBe(false);
    expect(res.permit?.status).toBe('PENDING');
  });
});

describe('v3.7.0 engine (T28, T29)', () => {
  it('safe-window search looks 72 h ahead by default', () => {
    const facility = getFacilityPreset('ENERGY_PLANT');
    const blocker: PermitRecord = {
      id: 'B-1',
      issueKey: 'B-1',
      title: 'Line break',
      zoneId: 'ZONE_A',
      hazards: ['FLAMMABLE_LINE'],
      startTime: '2026-12-05T08:00:00.000Z',
      endTime: '2026-12-06T20:00:00.000Z',
      status: 'ISSUED',
      completedChecklistIds: [],
    };
    const slots = findNextSafeWindow(
      {
        zoneId: 'ZONE_A',
        hazards: ['HOT_WORK'],
        durationMinutes: 120,
        earliestStart: '2026-12-05T08:00:00.000Z',
      },
      [blocker],
      facility,
    );
    expect(slots.length).toBeGreaterThan(0);
    expect(Date.parse(slots[0].startTime)).toBeGreaterThanOrEqual(Date.parse('2026-12-06T20:00:00.000Z'));
  });

  it('ZONE_E tank farm restricts hot work intrinsically', () => {
    const zoneE = getFacilityPreset('ENERGY_PLANT').zones.find((z) => z.id === 'ZONE_E');
    expect(zoneE?.intrinsicRestrictions).toEqual(
      expect.arrayContaining([expect.objectContaining({ hazard: 'HOT_WORK', severity: 'RESTRICTED' })]),
    );
  });

  it('upsert keeps the record shape used by the tests', async () => {
    const storage = createMemoryStorageAdapter();
    const list = await upsertProjectPermit(
      'EV',
      { id: 'EV-9', issueKey: 'EV-9', title: 't', zoneId: 'Z', hazards: ['HOT_WORK'], startTime: 'a', endTime: 'b', status: 'PENDING', completedChecklistIds: [] },
      storage,
    );
    expect(list).toHaveLength(1);
  });
});
