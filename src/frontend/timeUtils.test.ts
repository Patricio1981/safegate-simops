import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(),
  router: { open: vi.fn() },
}));

import { buildUtcWindow, getTimeSlots } from './timeUtils';

describe('Issue Panel UTC time handling', () => {
  it('hydrates a valid 24-hour permit without treating it as zero-length', () => {
    const window = buildUtcWindow('2026-12-03', '10:00', '10:00', true);

    expect(window.sameStartAndEnd).toBe(false);
    expect(window.isFullDay).toBe(true);
    expect(window.startTime).toBe('2026-12-03T10:00:00.000Z');
    expect(window.endTime).toBe('2026-12-04T10:00:00.000Z');
    expect(window.durationMinutes).toBe(24 * 60);
  });

  it('still rejects an intentional zero-length window', () => {
    const window = buildUtcWindow('2026-12-03', '10:00', '10:00', false);
    expect(window.sameStartAndEnd).toBe(true);
    expect(window.durationMinutes).toBe(0);
  });

  it('keeps non-30-minute hydrated values in TimePicker options', () => {
    const slots = getTimeSlots('10:15', '12:45');
    expect(slots).toContain('10:15');
    expect(slots).toContain('12:45');
    expect(slots).toContain('10:00');
    expect(slots).toContain('12:30');
  });
});