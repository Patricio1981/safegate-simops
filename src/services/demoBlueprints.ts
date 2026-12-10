import {
  BuiltInFacilityPresetId,
  dropUnbackedGasChecks,
  evaluateGasReadings,
  evaluatePermit,
  FacilityPresetId,
  gasReadingsRequired,
  getRequiredChecklist,
  GasReadingRecord,
  HazardClass,
  isBuiltInPresetId,
  isolationReferenceRequired,
  PermitRecord,
  resolveProfile,
} from '../core';
import { applyEvidenceGates } from './issueState';
import { getControlRoomState } from './controlRoomService';
import { roundToNextHourUtc } from './draftInference';
import { getEffectiveFacility } from './facilityService';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertProjectPermission } from './permissions';
import type { SeedDemoResult, ServiceDeps } from './serviceTypes';
import {
  appendConfigAuditEntry,
  forgeKvsAdapter,
  getProjectSettings,
  getEmergencyStopState,
  listProjectPermits,
  replaceProjectPermits,
  saveProjectSettings,
} from './storage';

export interface DemoPermitBlueprint {
  summary: string;
  description: string;
  zoneId: string;
  hazards: HazardClass[];
  offsetStartHours: number;
  durationHours: number;
  status: 'ISSUED' | 'PENDING';
  team: string;
  completeChecklist: boolean;
  supervisorSignOff?: boolean;
  mitigationNotes?: string;
}

export const DEMO_BLUEPRINTS: Record<BuiltInFacilityPresetId, DemoPermitBlueprint[]> = {
  ENERGY_PLANT: [
    {
      summary: '[PTW] Fuel Manifold Line Purge & Isolation',
      description:
        'Depressurize and nitrogen-purge Zone B main hydrocarbon manifold before valve swap.',
      zoneId: 'ZONE_B',
      hazards: ['FLAMMABLE_LINE'],
      offsetStartHours: 0,
      durationHours: 2,
      status: 'ISSUED',
      team: 'Process Piping Crew',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Emergency Flange Welding — Zone B Manifold',
      description:
        'TIG weld replacement pipe support bracket in Zone B (same-zone PROHIBITED collision with fuel purge).',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      offsetStartHours: 0.5,
      durationHours: 2,
      status: 'PENDING',
      team: 'Mechanical Maintenance',
      completeChecklist: false,
    },
    {
      summary: '[PTW] Switchgear Busbar Torque & Insulation Testing (LOTO)',
      description:
        'De-energized substation busbar torque verification and insulation resistance testing in Zone C adjacent to Zone B purge (RESTRICTED — requires continuous gas monitoring & Shift Supervisor sign-off in Jira).',
      zoneId: 'ZONE_C',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 0.5,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'Medium-Voltage Electrical Crew',
      completeChecklist: true,
      supervisorSignOff: false,
      mitigationNotes: '',
    },
    {
      summary: '[PTW] Overhead Crane Rigging — Upper Pipe Gallery',
      description:
        'Hoist 4-ton heat exchanger bundle across Zone D overhead crane deck (vertical drop hazard over Zone A & B).',
      zoneId: 'ZONE_D',
      hazards: ['OVERHEAD_CRANE'],
      offsetStartHours: 3,
      durationHours: 2,
      status: 'ISSUED',
      team: 'Heavy Lifting Contractors',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Compressor Bay Coupling Inspection & LOTO',
      description:
        'Lockout/tagout compressor drive motor in Zone A directly underneath Zone D crane deck (vertical PROHIBITED collision).',
      zoneId: 'ZONE_A',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 3.5,
      durationHours: 2,
      status: 'PENDING',
      team: 'Electrical Reliability Team',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Tank Farm Vent Valve Hydrostatic NDT',
      description:
        'Isolated storage tank farm pressure test in Zone E (spatially independent — CLEAR).',
      zoneId: 'ZONE_E',
      hazards: ['PRESSURE_NDT'],
      offsetStartHours: 0,
      durationHours: 2,
      status: 'ISSUED',
      team: 'QA / NDT Inspectors',
      completeChecklist: true,
    },
  ],
  DATA_CENTER: [
    {
      summary: '[PTW] Rooftop Chiller #3 Crane Replacement Lift',
      description:
        'Mobile crane hoist of replacement chiller module on Rooftop Crane Deck directly above Server Hall A and Hall B (drop-zone exclusion, OSHA 29 CFR 1926.1425(b)).',
      zoneId: 'DC_ROOF_CHILLER',
      hazards: ['OVERHEAD_CRANE'],
      offsetStartHours: 0,
      durationHours: 2,
      status: 'ISSUED',
      team: 'HVAC Rigging Contractors',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Server Hall A Busway Feeder LOTO Maintenance',
      description:
        'De-energize A-side PDU busway (Train-B stays live, SafeGate data center rule) in Server Hall A directly underneath active rooftop crane lift (vertical PROHIBITED collision).',
      zoneId: 'DC_HALL_A',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 0.5,
      durationHours: 2,
      status: 'PENDING',
      team: 'Critical Power Engineering',
      completeChecklist: true,
    },
    {
      summary: '[PTW] AI Cluster Rear-Door Manifold Support Welding — Hall B',
      description:
        'TIG weld secondary structural cooling header bracket in Server Hall B after rooftop crane demobilization (SafeGate rule: 0% LEL & spark containment).',
      zoneId: 'DC_HALL_B',
      hazards: ['HOT_WORK'],
      offsetStartHours: 3.5,
      durationHours: 2,
      status: 'ISSUED',
      team: 'Critical Facilities Mechanical',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Hall B Underfloor Containment Plenum Entry',
      description:
        'Confined-space underfloor plenum inspection in Server Hall B during active Hall B welding (same-zone PROHIBITED — SafeGate rule, stricter than OSHA 1910.146, which allows hot work in a permit space under an additional permit).',
      zoneId: 'DC_HALL_B',
      hazards: ['CONFINED_SPACE'],
      offsetStartHours: 4,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'Cooling Operations Crew',
      completeChecklist: false,
    },
    {
      summary: '[PTW] UPS & Battery Room Subfloor Cable Vault Entry',
      description:
        'Confined-space MV/DC cable vault inspection in UPS, Battery & Medium-Voltage Switchgear Room adjacent to Hall B hot work (RESTRICTED — requires redundant Train-B check, battery H2 extraction (OSHA 29 CFR 1926.441(a)(2) ventilation) & sealed dampers).',
      zoneId: 'DC_UPS_ROOM',
      hazards: ['CONFINED_SPACE'],
      offsetStartHours: 4,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'Critical Facilities Electrical',
      completeChecklist: true,
      supervisorSignOff: false,
      mitigationNotes: '',
    },
    {
      summary: '[PTW] Standby Diesel Generator Day-Tank Line Purge',
      description:
        'Depressurize and purge diesel fuel supply manifold to 0% LEL in isolated Standby Generator Yard (spatially independent CLEAR permit).',
      zoneId: 'DC_GEN_YARD',
      hazards: ['FLAMMABLE_LINE'],
      offsetStartHours: 0,
      durationHours: 2,
      status: 'ISSUED',
      team: 'Generator Operations',
      completeChecklist: true,
    },
  ],
};

/** Demo identities: clearly synthetic, and never the same person as requester and issuer. */
export const DEMO_ISSUER_LABEL = 'SafeGate Demo Issuing Authority';
export const DEMO_TESTER_LABEL = 'SafeGate Demo Gas Tester';

/**
 * F-10: a seeded permit carries the same evidence a real one needs. Permits whose checklist is
 * complete get a demo atmospheric test (taken at seed time, within every limit) when their
 * hazards need one, and a demo isolation reference when they need one. Without this the seeder
 * created ISSUED hot work with no gas test and a ticked gas item backed by nothing.
 */
function demoEvidence(
  hazards: HazardClass[],
  completeChecklist: boolean,
  index: number,
  takenAt: string,
): Pick<PermitRecord, 'gasReadings' | 'isolationReference'> {
  if (!completeChecklist) return {};
  const evidence: Pick<PermitRecord, 'gasReadings' | 'isolationReference'> = {};
  if (gasReadingsRequired(hazards)) {
    const reading: GasReadingRecord = {
      id: `demo-gas-${index + 1}`,
      takenAt,
      o2Pct: 20.9,
      lelPct: 0,
      h2sPpm: 0,
      coPpm: 0,
      detectorId: 'DEMO-DETECTOR-01',
      testerName: DEMO_TESTER_LABEL,
      recordedAt: takenAt,
      recordedByDisplayName: DEMO_TESTER_LABEL,
    };
    evidence.gasReadings = [reading];
  }
  if (isolationReferenceRequired(hazards)) {
    evidence.isolationReference = `DEMO lockbox LB-${String(index + 1).padStart(2, '0')} (demo data)`;
  }
  return evidence;
}

export async function seedDemoFacility(
  input: {
    projectKey: string;
    presetId: FacilityPresetId;
    confirmReplace?: boolean;
    actorAccountId?: string;
  },
  deps: ServiceDeps = {},
): Promise<SeedDemoResult> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);

  await assertProjectPermission(jira, normalizedProjectKey, 'ADMINISTER_PROJECTS');

  if (!isBuiltInPresetId(input.presetId)) {
    throw new Error(
      'Demo Seeder is disabled for CUSTOM facility topologies. Switch to Data Center or Energy Plant preset to seed sample demo permits.',
    );
  }
  const builtInPresetId: BuiltInFacilityPresetId = input.presetId;

  // Review R2: the seeder creates ISSUED permits; never do that while all work is stopped.
  const emergencyStop = await getEmergencyStopState(normalizedProjectKey, storage);
  if (emergencyStop?.active) {
    throw new Error(
      'Emergency Stop is active. Acknowledge it in the Control Room before loading demo data.',
    );
  }

  // Server-side protection: never wipe real non-demo active permits with the demo seeder
  const existingPermits = await listProjectPermits(normalizedProjectKey, storage);
  const nonDemoActive = existingPermits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED' && !p.isDemo,
  );
  if (nonDemoActive.length > 0) {
    const keys = nonDemoActive
      .slice(0, 5)
      .map((p) => p.issueKey)
      .join(', ');
    throw new Error(
      `Cannot seed demo dataset while ${nonDemoActive.length} non-demo active permit(s) exist in ${normalizedProjectKey} (${keys}). Cancel or archive real permits before replacing the project dataset.`,
    );
  }

  // Server-side replace confirmation (M): never silently wipe existing permits without confirmReplace=true
  if (existingPermits.length > 0 && !input.confirmReplace) {
    throw new Error(
      `Explicit server-side confirmation (confirmReplace=true) is required before replacing ${existingPermits.length} existing permit record(s) in ${normalizedProjectKey}.`,
    );
  }

  // Preserve the project's configured safety buffer and admin override policy when reseeding.
  const [currentSettings, defaultIssueTypeId] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    jira.resolveDefaultIssueTypeId(normalizedProjectKey),
  ]);
  const preservedBufferMinutes = currentSettings.bufferMinutes;
  const preservedAdminOverride = Boolean(currentSettings.allowSingleUserAdminOverride);
  const preservedStartWindowPolicy = currentSettings.startWindowPolicy ?? 'FLEXIBLE';
  const previousFacility = await getEffectiveFacility(currentSettings, storage);

  // Sync any replaced real Jira demo permits as CANCELLED so no orphaned issues keep canTransition:true
  const replacedRealPermits = existingPermits.filter(
    (p) => p.status !== 'CANCELLED' && /^[A-Z][A-Z0-9_]*-\d+$/.test(p.issueKey),
  );
  if (replacedRealPermits.length > 0) {
    await Promise.all(
      replacedRealPermits.map((p) => {
        const cancelled: PermitRecord = { ...p, status: 'CANCELLED', issuedBy: undefined };
        const cancelledEval = evaluatePermit(cancelled, existingPermits, previousFacility, {
          bufferMinutes: preservedBufferMinutes,
        });
        return jira.syncPermitState(p.issueKey, cancelled, cancelledEval, {
          auditEvent: 'CANCELLED',
          note: 'Replaced by new SafeGate demo facility seed.',
        });
      }),
    );
  }
  await saveProjectSettings(
    normalizedProjectKey,
    builtInPresetId,
    preservedBufferMinutes,
    storage,
    {
      allowSingleUserAdminOverride: preservedAdminOverride,
      startWindowPolicy: preservedStartWindowPolicy,
    },
  );
  const facility = await getEffectiveFacility(
    {
      ...currentSettings,
      presetId: builtInPresetId,
      bufferMinutes: preservedBufferMinutes,
    },
    storage,
  );
  const blueprints = DEMO_BLUEPRINTS[builtInPresetId];
  const baseShift = roundToNextHourUtc(now);

  // Create demo Jira issues concurrently using the pre-resolved issueTypeId (avoids 12 sequential round-trips)
  const creationResults = await Promise.all(
    blueprints.map((bp) =>
      jira.createIssue({
        projectKey: normalizedProjectKey,
        summary: bp.summary,
        description: bp.description,
        labels: ['safegate-demo'],
        issueTypeId: defaultIssueTypeId,
      }),
    ),
  );

  let usedRealJiraIssues = true;
  const realCreatedKeys = new Set<string>();
  const createdPermits: PermitRecord[] = blueprints.map((bp, i) => {
    const startMs = baseShift.getTime() + bp.offsetStartHours * 60 * 60 * 1000;
    const endMs = startMs + bp.durationHours * 60 * 60 * 1000;
    const created = creationResults[i];

    let issueKey: string;
    if (created?.issueKey) {
      issueKey = created.issueKey;
      realCreatedKeys.add(issueKey);
    } else {
      usedRealJiraIssues = false;
      issueKey = `${normalizedProjectKey}-DEMO-${i + 1}`;
    }

    const evidence = demoEvidence(bp.hazards, bp.completeChecklist, i, now.toISOString());
    // A gas-record item is ticked only when a demo test backs it.
    const completedChecklistIds = dropUnbackedGasChecks(
      bp.completeChecklist ? getRequiredChecklist(bp.hazards).map((item) => item.id) : [],
      evidence,
    );

    return {
      id: issueKey,
      issueKey,
      title: bp.summary,
      zoneId: bp.zoneId,
      hazards: bp.hazards,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      status: bp.status,
      completedChecklistIds,
      supervisorSignOff: bp.supervisorSignOff ?? false,
      requestedBy: 'safegate-demo-requester',
      requestedByAccountId: 'safegate-demo-requester',
      requestedByDisplayName: 'SafeGate Demo Requester',
      issuedBy: bp.status === 'ISSUED' ? DEMO_ISSUER_LABEL : undefined,
      isDemo: true,
      ...evidence,
      mitigationNotes: bp.mitigationNotes ?? '',
      team: bp.team,
    };
  });

  // Safety invariant: never seed an ISSUED permit that fails deterministic evaluation
  // (for example, if a project has an extended 90-min buffer that causes two ISSUED shifts to
  // overlap), or the evidence gates a real issue must pass (gas test, isolation reference; F-10).
  const profile = resolveProfile(currentSettings.parameterOverrides);
  for (const permit of createdPermits) {
    if (permit.status === 'ISSUED') {
      const check = evaluatePermit(permit, createdPermits, facility, {
        bufferMinutes: preservedBufferMinutes,
      });
      applyEvidenceGates(check, permit, evaluateGasReadings(permit, profile, now.getTime()));
      if (!check.canApprove) {
        permit.status = 'PENDING';
        permit.issuedBy = undefined;
      }
    }
  }

  await replaceProjectPermits(normalizedProjectKey, createdPermits, storage);

  // Sync labels + structured issue properties concurrently on every real Jira issue that succeeded
  const realPermits = createdPermits.filter((permit) => realCreatedKeys.has(permit.issueKey));
  if (realPermits.length > 0) {
    await Promise.all(
      realPermits.map((permit) => {
        const evaluation = evaluatePermit(permit, createdPermits, facility, {
          bufferMinutes: preservedBufferMinutes,
        });
        return jira.syncPermitState(permit.issueKey, permit, evaluation, {
          nowMs: now.getTime(),
        });
      }),
    );
  }

  // F-10: replacing a project's permit dataset is a configuration event; record who did it.
  const actorDisplayName = input.actorAccountId
    ? await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })
    : undefined;
  await appendConfigAuditEntry(
    normalizedProjectKey,
    {
      timestamp: now.toISOString(),
      actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
      actorDisplayName: actorDisplayName || 'Project Admin',
      eventType: 'DEMO_SEED',
      previousPresetId: currentSettings.presetId,
      nextPresetId: builtInPresetId,
      previousBufferMinutes: preservedBufferMinutes,
      nextBufferMinutes: preservedBufferMinutes,
      seededIssueKeys: createdPermits.map((p) => p.issueKey),
      seededIssuedCount: createdPermits.filter((p) => p.status === 'ISSUED').length,
      ...(existingPermits.length > 0
        ? { overrideReason: `Replaced ${existingPermits.length} stored permit record(s).` }
        : {}),
    },
    storage,
  );

  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);

  return {
    presetId: input.presetId,
    createdIssueKeys: createdPermits.map((p) => p.issueKey),
    realIssueKeys: Array.from(realCreatedKeys),
    usedRealJiraIssues,
    controlRoom,
  };
}