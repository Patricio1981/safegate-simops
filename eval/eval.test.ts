import { describe, expect, it } from 'vitest';
import devSuite from './dev-scenarios.json';
import datacenterSuite from './datacenter-scenarios.json';
import heldoutSuite from './heldout-scenarios.json';
import {
  BuiltInFacilityPresetId,
  evaluatePermit,
  findNextSafeWindow,
  getFacilityPreset,
  PermitDecision,
  PermitRecord,
  SimopsStatus,
  ValidationErrorCode,
  ZoneRelation,
} from '../src/core';

interface EvalScenario {
  id: string;
  category: 'complete' | 'incomplete' | 'adversarial';
  description: string;
  bufferMinutes?: number;
  existingPermits: PermitRecord[];
  candidate: PermitRecord;
  expected: {
    decision: PermitDecision;
    simopsStatus: SimopsStatus;
    canApprove: boolean;
    conflictCount?: number;
    minConflictCount?: number;
    conflictRelations?: Array<Exclude<ZoneRelation, 'NONE'>>;
    validationErrorCodes?: ValidationErrorCode[];
    missingChecklistIds?: string[];
  };
  expectedSafeWindow?: {
    durationMinutes: number;
    earliestStart: string;
    firstWindowStart: string;
    firstWindowEnd: string;
  };
}

interface EvalSuiteFile {
  suite: string;
  version: string;
  facilityPreset: BuiltInFacilityPresetId;
  scenarios: EvalScenario[];
}

function runSuite(suiteData: EvalSuiteFile) {
  const facility = getFacilityPreset(suiteData.facilityPreset);

  for (const scenario of suiteData.scenarios) {
    it(`[${scenario.id}] (${scenario.category}) ${scenario.description}`, () => {
      const result = evaluatePermit(scenario.candidate, scenario.existingPermits, facility, {
        bufferMinutes: scenario.bufferMinutes,
      });

      expect(result.decision).toBe(scenario.expected.decision);
      expect(result.simopsStatus).toBe(scenario.expected.simopsStatus);
      expect(result.canApprove).toBe(scenario.expected.canApprove);

      if (scenario.expected.conflictCount !== undefined) {
        expect(result.conflicts).toHaveLength(scenario.expected.conflictCount);
      }

      if (scenario.expected.minConflictCount !== undefined) {
        expect(result.conflicts.length).toBeGreaterThanOrEqual(scenario.expected.minConflictCount);
      }

      if (scenario.expected.conflictRelations) {
        const relations = result.conflicts.map((c) => c.relation);
        for (const rel of scenario.expected.conflictRelations) {
          expect(relations).toContain(rel);
        }
      }

      if (scenario.expected.validationErrorCodes) {
        const codes = result.validationErrors.map((e) => e.code);
        for (const code of scenario.expected.validationErrorCodes) {
          expect(codes).toContain(code);
        }
      }

      if (scenario.expected.missingChecklistIds) {
        for (const id of scenario.expected.missingChecklistIds) {
          expect(result.missingChecklistIds).toContain(id);
        }
      }

      if (scenario.expectedSafeWindow) {
        const slots = findNextSafeWindow(
          {
            zoneId: scenario.candidate.zoneId,
            hazards: scenario.candidate.hazards,
            durationMinutes: scenario.expectedSafeWindow.durationMinutes,
            earliestStart: scenario.expectedSafeWindow.earliestStart,
            bufferMinutes: scenario.bufferMinutes,
            excludePermitId: scenario.candidate.id,
          },
          scenario.existingPermits,
          facility,
        );

        expect(slots.length).toBeGreaterThan(0);
        expect(Date.parse(slots[0].startTime)).toBe(
          Date.parse(scenario.expectedSafeWindow.firstWindowStart),
        );
        expect(Date.parse(slots[0].endTime)).toBe(
          Date.parse(scenario.expectedSafeWindow.firstWindowEnd),
        );
      }
    });
  }
}

describe('SafeGate SIMOPS Eval — Dev Suite (20 scenarios)', () => {
  const suite = devSuite as unknown as EvalSuiteFile;
  it('contains exactly 20 scenarios', () => {
    expect(suite.scenarios).toHaveLength(20);
  });
  runSuite(suite);
});

describe('SafeGate SIMOPS Eval — Data Center Suite (10 scenarios)', () => {
  const suite = datacenterSuite as unknown as EvalSuiteFile;
  it('contains exactly 10 scenarios', () => {
    expect(suite.scenarios).toHaveLength(10);
  });
  runSuite(suite);
});

const runHeldout = process.env.RUN_HELDOUT === '1';

describe.runIf(runHeldout)('SafeGate SIMOPS Eval — Locked Held-Out Suite (10 scenarios)', () => {
  const suite = heldoutSuite as unknown as EvalSuiteFile;
  it('contains exactly 10 scenarios', () => {
    expect(suite.scenarios).toHaveLength(10);
  });
  runSuite(suite);
});
