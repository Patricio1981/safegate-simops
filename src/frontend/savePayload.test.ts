import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(),
  router: { open: vi.fn() },
}));

import { buildPermitScopePayload, formatSuggestedScope } from './savePayload';
import type { PermitFormValues } from './PermitScopeEditor';

const form: PermitFormValues = {
  zoneId: 'ZONE_A',
  hazards: ['HOT_WORK'],
  workDate: '2026-12-10',
  startHHMM: '10:00',
  endHHMM: '12:00',
  team: '',
  allowSameTimeAsFullDay: false,
};

const draft = {
  zoneId: 'ZONE_B',
  hazards: ['CONFINED_SPACE' as const],
  startTime: '2026-12-11T08:00:00.000Z',
  endTime: '2026-12-11T10:00:00.000Z',
  team: 'Draft crew',
};

describe('Permit scope save payload (Crew saved without blur)', () => {
  it('uses the typed Crew value passed at click time even if form state is stale', () => {
    const payload = buildPermitScopePayload(form, draft, false, { team: 'Mechanical Maintenance' });
    expect(payload.team).toBe('Mechanical Maintenance');
    expect(payload.zoneId).toBe('ZONE_A');
    expect(payload.startTime).toBe('2026-12-10T10:00:00.000Z');
    expect(payload.endTime).toBe('2026-12-10T12:00:00.000Z');
  });

  it('falls back to form state when no override is given', () => {
    const payload = buildPermitScopePayload({ ...form, team: 'Electrical' }, draft, false);
    expect(payload.team).toBe('Electrical');
  });

  it('applies the suggested draft unchanged when requested', () => {
    const payload = buildPermitScopePayload(form, draft, true, { team: 'ignored' });
    expect(payload).toEqual({
      zoneId: 'ZONE_B',
      hazards: ['CONFINED_SPACE'],
      startTime: draft.startTime,
      endTime: draft.endTime,
      team: 'Draft crew',
    });
  });
});

describe('Suggested draft summary line', () => {
  const zones = [
    { id: 'ZONE_A', name: 'UPS & Battery Room', level: 'L1' },
    { id: 'ZONE_B', name: 'Data Hall 1', level: 'L1' },
  ];

  it('shows the zone name and level, never the raw zone id', () => {
    const text = formatSuggestedScope({ ...draft, zoneId: 'ZONE_A', hazards: ['HOT_WORK'] }, zones);
    expect(text).toContain('UPS & Battery Room [L1]');
    expect(text).not.toContain('ZONE_A');
    expect(text).toContain('Hot Work');
    expect(text).not.toContain('HOT_WORK');
  });

  it('falls back to the zone id when the zone is not in the facility model', () => {
    const text = formatSuggestedScope({ ...draft, zoneId: 'ZONE_X' }, zones);
    expect(text).toContain('ZONE_X');
  });
});

import { buildSaveFeedback } from './savePayload';

describe('Save feedback text', () => {
  const baseState = (simopsStatus: string, decision = 'X') =>
    ({
      evaluation: { simopsStatus, decision, conflicts: [], blockReasons: [] },
      checklistResetNotice: undefined,
    }) as never;

  it('is an error for PROHIBITED and a warning for RESTRICTED', () => {
    expect(buildSaveFeedback(baseState('PROHIBITED')).appearance).toBe('error');
    expect(buildSaveFeedback(baseState('RESTRICTED')).appearance).toBe('warning');
    expect(buildSaveFeedback(baseState('CLEAR')).appearance).toBe('success');
  });

  it('puts the checklist reset notice first, also when rebuilt from reloaded state', () => {
    const state = {
      ...(baseState('CLEAR') as object),
      checklistResetNotice: undefined,
      recentSave: { savedAt: 'x', checklistResetNotice: 'Checklist reset because the permit scope changed.' },
    } as never;
    expect(buildSaveFeedback(state).body.startsWith('Checklist reset')).toBe(true);
  });
});
