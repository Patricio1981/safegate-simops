import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ invoke: vi.fn(), router: { open: vi.fn() } }));

import { savedTextFieldKey } from './fieldKeys';

describe('uncontrolled text field remount key', () => {
  const base = { issueKey: 'EVSG-8', status: 'PENDING' as const, mitigationNotes: '', supervisorName: '' };

  it('stays stable while the user types (draft state is not part of the key)', () => {
    expect(savedTextFieldKey('mit', base)).toBe(savedTextFieldKey('mit', { ...base }));
  });

  it('changes when the saved value changes, so the field re-reads it after a save/reload', () => {
    expect(savedTextFieldKey('mit', { ...base, mitigationNotes: 'barricade' })).not.toBe(
      savedTextFieldKey('mit', base),
    );
    expect(savedTextFieldKey('sup', { ...base, supervisorName: 'A. Ruiz' })).not.toBe(
      savedTextFieldKey('sup', base),
    );
  });

  it('changes when the permit changes (checklist reset after a scope edit clears the notes)', () => {
    expect(savedTextFieldKey('mit', { ...base, issueKey: 'EVSG-9' })).not.toBe(
      savedTextFieldKey('mit', base),
    );
  });
});
