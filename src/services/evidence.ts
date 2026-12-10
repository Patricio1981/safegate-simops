import {
  compareToReference,
  evaluatePermit,
  getParameterDefinition,
  MAX_GAS_READINGS_PER_PERMIT,
  parseGasReadingInput,
  PermitRecord,
  ProfileParameterId,
  resolveProfile,
  validateParameterValue,
  workStartMs,
} from '../core';
import type { GasReadingInput } from '../core';
import { getControlRoomState } from './controlRoomService';
import { getEffectiveFacility } from './facilityService';
import { boundedString } from './governance';
import { evaluatePermitGas, revokeIssuedPermitsThatLostClearance, toRevoked } from './failSafe';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { isWorkActiveInJira } from './jiraStatus';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertIssueEditAccess, assertProjectPermission } from './permissions';
import { toPublicAuditEntry } from './auditEntries';
import type {
  ControlRoomState,
  IssuePermitState,
  PublicConfigAuditEntry,
  ServiceDeps,
} from './serviceTypes';
import {
  appendConfigAuditEntry,
  CONFIG_AUDIT_RETENTION,
  forgeKvsAdapter,
  getEmergencyStopState,
  getProjectSettings,
  listConfigAuditEntries,
  listProjectPermits,
  saveProjectSettings,
  upsertProjectPermit,
} from './storage';

/**
 * Records one atmospheric test on a PENDING or ISSUED permit. The tester name/initials and the
 * test time are stored with every reading (OSHA 1910.146(f)(10)); the Jira user who entered it
 * is resolved server-side from the Forge context.
 */
export async function recordGasReading(
  input: {
    issueKey: string;
    projectKey: string;
    actorAccountId?: string;
    reading: GasReadingInput;
  },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const issueKey = boundedString(input.issueKey, 64).toUpperCase();
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(jira, issueKey, projectKey, 'record a gas reading');

  const [settings, permits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const existing = permits.find((p) => p.issueKey === issueKey);
  if (!existing) {
    throw new Error(`Save the permit scope for ${issueKey} before recording a gas reading.`);
  }
  if (existing.status !== 'PENDING' && existing.status !== 'ISSUED') {
    throw new Error(
      `Gas readings can only be recorded on PENDING or ISSUED permits (current: ${existing.status}).`,
    );
  }

  const parsed = parseGasReadingInput(input.reading ?? {}, now.getTime());
  if (!parsed.value) {
    throw new Error(parsed.errors.join(' '));
  }

  const recordedByDisplayName = await resolveActorDisplayLabel({
    actorAccountId: input.actorAccountId,
    jira,
    jiraIssue,
  });
  const reading = {
    ...parsed.value,
    id: `${now.getTime().toString(36)}-${(existing.gasReadings?.length ?? 0) + 1}`,
    recordedAt: now.toISOString(),
    recordedByDisplayName,
  };
  const withReading: PermitRecord = {
    ...existing,
    gasReadings: [...(existing.gasReadings ?? []), reading].slice(-MAX_GAS_READINGS_PER_PERMIT),
  };
  const [facility, stop] = await Promise.all([
    getEffectiveFacility(settings, storage),
    getEmergencyStopState(projectKey, storage),
  ]);

  // F-01 (v3.9.0): an atmosphere outside the limits on an ISSUED permit revokes it at once
  // (fail safe). The work stops being authorized; the ticket is flagged if work is under way.
  const gas = evaluatePermitGas(withReading, settings, now.getTime(), stop);
  const revoke = existing.status === 'ISSUED' && gas.outOfLimits;
  const updated: PermitRecord = revoke
    ? toRevoked(withReading, now.toISOString(), isWorkActiveInJira(jiraIssue))
    : withReading;
  const allPermits = await upsertProjectPermit(projectKey, updated, storage);

  let lastSync;
  if (revoke) {
    const evaluation = evaluatePermit(updated, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
    const reasons = gas.blockReasons.filter((r) => /outside the profile limits/.test(r));
    [lastSync] = await Promise.all([
      jira.syncPermitState(issueKey, updated, evaluation, {
        auditEvent: 'REVOKED',
        actorName: recordedByDisplayName,
        zoneName: facility.zones.find((z) => z.id === updated.zoneId)?.name,
        note: `Permit REVOKED from ISSUED to PENDING: atmospheric test recorded at ${reading.takenAt.slice(0, 16).replace('T', ' ')} UTC (tester ${reading.testerName}, detector ${reading.detectorId}) is outside the limits. ${reasons.join(' ')} Stop work, evacuate if needed, ventilate, re-test and re-issue.`,
        isInProgressInJira: isWorkActiveInJira(jiraIssue),
      }),
      resyncAffectedNeighbors(issueKey, permits, allPermits, facility, settings.bufferMinutes, jira),
    ]);
  }

  return buildIssueState({
    issueKey,
    projectKey,
    permit: updated,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    storage,
    actorAccountId: input.actorAccountId,
    now,
    lastSync,
  });
}

/**
 * Normal close-out (hand-back) of an ISSUED permit after the work is finished. Reuses the
 * CANCELLED lifecycle state with closeReason COMPLETED, so every surface that already treats
 * CANCELLED as "no longer blocking" keeps working, and posts a CLOSED audit comment.
 */
export async function closePermit(
  input: {
    issueKey: string;
    projectKey: string;
    actorAccountId?: string;
    note?: string;
  },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const issueKey = boundedString(input.issueKey, 64).toUpperCase();
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(jira, issueKey, projectKey, 'close a permit');

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const existing = existingPermits.find((p) => p.issueKey === issueKey);
  if (!existing) {
    throw new Error(`Permit ${issueKey} is not configured.`);
  }
  if (existing.status !== 'ISSUED') {
    throw new Error(
      `Only an ISSUED permit can be closed as work completed (current: ${existing.status}). Use Revoke / Cancel for a permit that was never issued.`,
    );
  }

  // F-02 (v3.9.0): work that has not started cannot be "completed". Use Revoke / Cancel. Work
  // started early (In Progress before the window) counts as started.
  const startMs = workStartMs(existing);
  if (startMs === null || now.getTime() < startMs) {
    throw new Error(
      `Work on ${issueKey} has not started yet (window opens at ${existing.startTime.slice(0, 16).replace('T', ' ')} UTC), so it cannot be closed as completed. Use Revoke / Cancel instead.`,
    );
  }

  const actor = await resolveActorDisplayLabel({
    actorAccountId: input.actorAccountId,
    jira,
    jiraIssue,
  });
  const note = boundedString(input.note, 500);
  const closed: PermitRecord = {
    ...existing,
    status: 'CANCELLED',
    closeReason: 'COMPLETED',
    closedAt: now.toISOString(),
    closedByDisplayName: actor,
    closeNote: note || undefined,
    lastSavedAt: undefined,
    lastSaveResetNotice: undefined,
  };
  const facility = await getEffectiveFacility(settings, storage);
  const allPermits = await upsertProjectPermit(projectKey, closed, storage);
  const evaluation = evaluatePermit(closed, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  const zoneName = facility.zones.find((z) => z.id === closed.zoneId)?.name;
  const [lastSync] = await Promise.all([
    jira.syncPermitState(issueKey, closed, evaluation, {
      auditEvent: 'CLOSED',
      actorName: actor,
      zoneName,
      note: note
        ? `Hand-back: ${note}`
        : 'Hand-back: work completed and area returned to operations.',
    }),
    resyncAffectedNeighbors(
      issueKey,
      existingPermits,
      allPermits,
      facility,
      settings.bufferMinutes,
      jira,
    ),
  ]);

  return buildIssueState({
    issueKey,
    projectKey,
    permit: closed,
    allPermits,
    facility,
    settings,
    jiraIssue,
    jira,
    storage,
    actorAccountId: input.actorAccountId,
    now,
    lastSync,
  });
}

/**
 * Changes one parameter of the project profile (Project Admin only). The value is validated
 * server-side against the profile floor, so a looser value is rejected even if the UI is bypassed.
 * `value: null` resets the parameter to the US reference default. Every change is audited.
 */
export async function updateParameterProfile(
  input: {
    projectKey: string;
    parameterId: string;
    value: number | null;
    /** Required when the new value is looser than the US reference default (F-06). */
    justification?: string;
    actorAccountId?: string;
  },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  await assertProjectPermission(jira, projectKey, 'ADMINISTER_PROJECTS');

  const def = getParameterDefinition(input.parameterId);
  if (!def) {
    throw new Error(`Unknown parameter "${String(input.parameterId)}".`);
  }
  const settings = await getProjectSettings(projectKey, storage);
  const current = resolveProfile(settings.parameterOverrides);
  const nextValue = input.value === null ? def.defaultValue : input.value;
  const error = validateParameterValue(def.id, nextValue, current);
  if (error) {
    throw new Error(error);
  }
  // F-06 (v3.9.0): a value looser than the reference default is allowed only down to the floor,
  // and only with a written, audited justification (for example the site standard it comes from).
  const justification = boundedString(input.justification, 300);
  const isLooser = input.value !== null && compareToReference(def.id, nextValue) === 'LOOSER';
  if (isLooser && justification.length < 10) {
    throw new Error(
      `${def.label}: ${nextValue} ${def.unit} is looser than the US reference (${def.defaultValue} ${def.unit}). Give a justification of at least 10 characters (for example the site standard it comes from).`,
    );
  }
  const previousValue = current[def.id];
  const overrides = { ...(settings.parameterOverrides ?? {}) } as Record<ProfileParameterId, number>;
  if (input.value === null || nextValue === def.defaultValue) {
    delete overrides[def.id];
  } else {
    overrides[def.id] = nextValue;
  }

  const actorDisplayName = input.actorAccountId
    ? await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })
    : 'Project Admin';
  await saveProjectSettings(projectKey, settings.presetId, settings.bufferMinutes, storage, {
    allowSingleUserAdminOverride: settings.allowSingleUserAdminOverride,
    startWindowPolicy: settings.startWindowPolicy,
    parameterOverrides: overrides,
    permitRequired: settings.permitRequired,
  });
  await appendConfigAuditEntry(
    projectKey,
    {
      timestamp: now.toISOString(),
      actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
      actorDisplayName,
      eventType: 'PARAMETER_CHANGE',
      previousPresetId: settings.presetId,
      nextPresetId: settings.presetId,
      previousBufferMinutes: settings.bufferMinutes,
      nextBufferMinutes: settings.bufferMinutes,
      parameterId: def.id,
      previousValue,
      nextValue: resolveProfile(overrides)[def.id],
      ...(isLooser ? { overrideReason: `Looser than reference: ${justification}` } : {}),
    },
    storage,
  );

  // A stricter limit can put the latest test of an ISSUED permit outside the profile: revoke it.
  const [nextSettings, stop] = await Promise.all([
    getProjectSettings(projectKey, storage),
    getEmergencyStopState(projectKey, storage),
  ]);
  const { failures } = await revokeIssuedPermitsThatLostClearance({
    projectKey,
    storage,
    jira,
    facility: await getEffectiveFacility(nextSettings, storage),
    settings: nextSettings,
    now,
    stop,
    actorLabel: actorDisplayName,
    context: `after the parameter profile changed (${def.label}: ${previousValue} → ${resolveProfile(overrides)[def.id]} ${def.unit})`,
  });
  const state = await getControlRoomState({ projectKey }, deps);
  if (failures.length > 0) {
    state.topologyUpdateWarning = `The profile was saved, but revoking affected permits failed for: ${failures.join('; ')}. The workflow validator still blocks them.`;
  }
  return state;
}

/** Every retained configuration audit event, for the CSV export (no account IDs). */
export async function getConfigAuditExport(
  input: { projectKey: string },
  deps: ServiceDeps = {},
): Promise<{ entries: PublicConfigAuditEntry[]; retentionLimit: number }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  await assertProjectPermission(jira, projectKey, 'BROWSE_PROJECTS');
  const entries = await listConfigAuditEntries(projectKey, storage);
  return { entries: entries.map(toPublicAuditEntry), retentionLimit: CONFIG_AUDIT_RETENTION };
}

export type GasReadingRejection = { rejected: true; message: string };

/**
 * Same as recordGasReading, but a validation failure is returned as data. Forge truncates long
 * thrown error messages ("... (truncated)"), which hid the reason in the panel (9 Dec 2026).
 */
export async function recordGasReadingOrReject(
  ...args: Parameters<typeof recordGasReading>
): Promise<Awaited<ReturnType<typeof recordGasReading>> | GasReadingRejection> {
  try {
    return await recordGasReading(...args);
  } catch (err) {
    return {
      rejected: true,
      message: err instanceof Error ? err.message : 'Failed to record the atmospheric test.',
    };
  }
}
