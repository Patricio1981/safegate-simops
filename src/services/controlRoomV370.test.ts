import { describe, expect, it } from 'vitest';
import { getFacilityPreset, getRequiredChecklist, PermitRecord } from '../core';
import { summarizeAuditEntry } from '../../static/control-room/src/auditSummary';
import { buildAuditCsv, buildPermitRegisterCsv, csvFileName } from '../../static/control-room/src/exportCsv';
import { permitJiraActionLabel } from '../../static/control-room/src/permitVisuals';
import { wrapFocusIndex } from '../../static/control-room/src/useModalKeyboard';
import type { ControlRoomState, PublicConfigAuditEntry } from '../../static/control-room/src/types';

const NOW = new Date('2026-12-05T18:30:00.000Z');

function auditEntry(patch: Partial<PublicConfigAuditEntry>): PublicConfigAuditEntry {
  return {
    timestamp: NOW.toISOString(),
    actorDisplayName: 'Ada Admin',
    previousPresetId: 'DATA_CENTER',
    nextPresetId: 'DATA_CENTER',
    previousBufferMinutes: 30,
    nextBufferMinutes: 30,
    ...patch,
  };
}

describe('v3.7.0 Control Room audit and exports', () => {
  it('override event no longer repeats the same text in two columns (T20)', () => {
    const e = auditEntry({
      eventType: 'SELF_APPROVAL_OVERRIDE_USED',
      overrideReason: 'Single-user admin override used to issue EV-3 (issuer is also the requester)',
    });
    expect(summarizeAuditEntry(e)).toBe('Single-user admin override used to issue a permit');
  });

  it('summarizes a parameter change with label and units', () => {
    const e = auditEntry({ eventType: 'PARAMETER_CHANGE', parameterId: 'h2sMaxPpm', previousValue: 10, nextValue: 5 });
    expect(summarizeAuditEntry(e)).toBe(
      'Parameter profile: Hydrogen sulfide, highest acceptable spot reading 10 ppm H2S → 5 ppm H2S',
    );
  });

  it('audit CSV states the retention limit and neutralizes formulas', () => {
    const csv = buildAuditCsv(
      'EV',
      [auditEntry({ eventType: 'EMERGENCY_STOP', emergencyStopReason: '=cmd|calc', revokedIssueKeys: ['EV-1'] })],
      500,
      NOW,
    );
    expect(csv).toContain(`"'=cmd|calc"`);
    expect(csv).toContain('most recent 500 configuration events');
  });

  it('permit register CSV has one row per visible permit with close-out and gas evidence', () => {
    const facility = getFacilityPreset('DATA_CENTER');
    const permit: PermitRecord = {
      id: 'EV-1',
      issueKey: 'EV-1',
      title: '+Weld header',
      zoneId: facility.zones[0].id,
      hazards: ['HOT_WORK'],
      startTime: '2026-12-05T09:00:00.000Z',
      endTime: '2026-12-05T11:00:00.000Z',
      status: 'CANCELLED',
      closeReason: 'COMPLETED',
      closedAt: '2026-12-05T11:05:00.000Z',
      closedByDisplayName: 'Iris Issuer',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
      gasReadings: [
        { id: 'r1', takenAt: '2026-12-05T08:40:00.000Z', o2Pct: 20.9, lelPct: 0, h2sPpm: 0, coPpm: 1, detectorId: 'MX4', testerName: 'JO', recordedAt: '2026-12-05T08:41:00.000Z' },
      ],
    };
    const state = {
      projectKey: 'EV',
      facility,
      permits: [permit],
      evaluations: {},
    } as unknown as ControlRoomState;
    const csv = buildPermitRegisterCsv(state, NOW);
    const lines = csv.split('\r\n');
    expect(lines[1]).toContain(`"'+Weld header"`);
    expect(lines[1]).toContain('"COMPLETED"');
    expect(lines[1]).toContain('"Iris Issuer"');
    expect(lines[1]).toContain('"20.9"');
    expect(csvFileName('permit-register', 'EV', NOW)).toBe('safegate-ev-permit-register-2026-12-05T1830Z.csv');
  });
});

describe('v3.7.0 Control Room small fixes', () => {
  it('drawer never offers "Reschedule / Approve" on an issued permit (T21)', () => {
    expect(permitJiraActionLabel({ issueKey: 'EV-1', status: 'ISSUED' }, false)).toBe(
      'Open EV-1 in Jira to Monitor / Close ↗',
    );
    expect(permitJiraActionLabel({ issueKey: 'EV-1', status: 'PENDING' }, false)).toContain(
      'Reschedule / Approve',
    );
    expect(permitJiraActionLabel({ issueKey: 'EV-1', status: 'ISSUED' }, true)).toBe('Open EV-1 in Jira ↗');
  });

  it('Tab focus wraps inside a dialog (T38)', () => {
    expect(wrapFocusIndex(2, 3, false)).toBe(0);
    expect(wrapFocusIndex(0, 3, true)).toBe(2);
    expect(wrapFocusIndex(1, 3, false)).toBeNull();
    expect(wrapFocusIndex(-1, 3, true)).toBe(2);
    expect(wrapFocusIndex(0, 0, false)).toBeNull();
  });
});
