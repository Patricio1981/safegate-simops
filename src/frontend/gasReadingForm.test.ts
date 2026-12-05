import { describe, expect, it } from 'vitest';
import { buildGasReadingTakenAt } from './gasReadingForm';

describe('gas reading test-time field (UTC HH:MM, today)', () => {
  const now = new Date('2026-12-05T08:00:00.000Z');
  it('blank means now (server stamps it)', () => {
    expect(buildGasReadingTakenAt('  ', now)).toBeUndefined();
  });
  it('earlier time today', () => {
    expect(buildGasReadingTakenAt('07:40', now)).toBe('2026-12-05T07:40:00.000Z');
  });
  it('a later clock time is read as yesterday, never the future', () => {
    expect(buildGasReadingTakenAt('23:30', now)).toBe('2026-12-04T23:30:00.000Z');
  });
  it('unreadable text is passed through for the server to reject', () => {
    expect(buildGasReadingTakenAt('7.40am', now)).toBe('7.40am');
  });
});
