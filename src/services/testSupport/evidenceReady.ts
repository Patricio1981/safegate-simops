import type { PermitRecord } from '../../core';
import type { StorageAdapter } from '../storage';

/**
 * Test support for suites written before v3.7.0 added evidence gates to issuance.
 *
 * Permits read through this adapter carry a passing atmospheric test and an isolation
 * reference when they have none, so those suites keep testing what they were written for
 * (Four-Eyes, Emergency Stop, SIMOPS, revocation). The evidence gates themselves are tested
 * against plain storage in evidenceV370.test.ts. The reading is dated far in the future so it
 * is never "too old" for any clock a suite uses.
 */
const READY_READING = {
  id: 'test-ready',
  takenAt: '2100-01-01T00:00:00.000Z',
  o2Pct: 20.9,
  lelPct: 0,
  h2sPpm: 0,
  coPpm: 0,
  detectorId: 'TEST-DETECTOR',
  testerName: 'Test Tester',
  recordedAt: '2100-01-01T00:00:00.000Z',
};

function withEvidence<T>(key: string, value: T): T {
  if (!key.includes(':permit:') || !value || typeof value !== 'object') return value;
  const permit = value as unknown as PermitRecord;
  if (!Array.isArray(permit.hazards)) return value;
  return {
    ...permit,
    gasReadings: permit.gasReadings && permit.gasReadings.length > 0 ? permit.gasReadings : [READY_READING],
    isolationReference: permit.isolationReference ?? 'LB-TEST-01',
  } as unknown as T;
}

export function evidenceReadyStorage(inner: StorageAdapter): StorageAdapter {
  return {
    ...inner,
    async get<T>(key: string) {
      const v = await inner.get<T>(key);
      return v === undefined ? v : withEvidence(key, v);
    },
    async listByPrefix<T>(prefix: string) {
      const rows = await inner.listByPrefix<T>(prefix);
      return rows.map((r) => ({ key: r.key, value: withEvidence(r.key, r.value) }));
    },
  };
}
