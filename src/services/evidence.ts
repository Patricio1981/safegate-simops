import {
  evaluatePermit,
  getParameterDefinition,
  MAX_GAS_READINGS_PER_PERMIT,
  parseGasReadingInput,
  PermitRecord,
  ProfileParameterId,
  resolveProfile,
  validateParameterValue,
} from '../core';
import type { GasReadingInput } from '../core';
import { getControlRoomState } from './controlRoomService';
import { getEffectiveFacility } from './facilityService';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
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
  const updated: PermitRecord = {
    ...existing,
    gasReadings: [...(existing.gasReadings ?? []), reading].slice(-MAX_GAS_READINGS_PER_PERMIT),
  };
  const allPermits = await upsertProjectPermit(projectKey, updated, storage);
  const facility = await getEffectiveFacility(settings, storage);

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
    },
    storage,
  );
  return getControlRoomState({ projectKey }, deps);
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
