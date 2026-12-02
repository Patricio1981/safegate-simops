import { describe, expect, it } from 'vitest';
import { getEngineHealth } from './health';

describe('getEngineHealth', () => {
  it('returns deterministic READY engine metadata', () => {
    const health = getEngineHealth();
    expect(health.deterministic).toBe(true);
    expect(health.status).toBe('READY');
    expect(health.engine).toContain('SafeGate SIMOPS');
  });
});
