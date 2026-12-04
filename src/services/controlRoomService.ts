import {
  BuiltInFacilityPresetId,
  diffRemovedIntrinsicRestrictions,
  evaluatePermit,
  FACILITY_PRESETS,
  FacilityPresetId,
  generateSiteSafetyBriefing,
  getFacilityPreset,
  isBuiltInPresetId,
  isPermitEffectivelyExpired,
  PermitRecord,
  validateFacilityConfig,
} from '../core';
import { getEffectiveFacility } from './facilityService';
import { computeGovernanceWarning, isIssuedPermitExpired } from './governance';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertProjectPermission } from './permissions';
import type { ControlRoomState, ServiceDeps } from './serviceTypes';
import {
  appendConfigAuditEntry,
  forgeKvsAdapter,
  getCustomFacility,
  getProjectSettings,
  listProjectPermits,
  saveCustomFacility,
  saveProjectSettings,
  upsertProjectPermit,
} from './storage';
import {
  isIssueVisibleToCaller,
  redactEvaluationConflicts,
  resolveIssueVisibility,
  RESTRICTED_ISSUE_KEY,
} from './visibility';

export async function getControlRoomState(
  input: { projectKey: string },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);
  await assertProjectPermission(jira, normalizedProjectKey, 'BROWSE_PROJECTS');

  const [settings, allPermits, canAdministerProject, customDoc] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.checkProjectPermission(normalizedProjectKey, 'ADMINISTER_PROJECTS'),
    getCustomFacility(normalizedProjectKey, storage),
  ]);
  const facility = await getEffectiveFacility(settings, storage);

  // Evaluate SIMOPS across ALL active permits in KVS first so physical safety never drops
  // hidden/restricted hazards, then enforce Jira Issue Security Level visibility on outputs.
  const rawEvaluations: Record<string, ReturnType<typeof evaluatePermit>> = {};
  for (const permit of allPermits) {
    rawEvaluations[permit.issueKey] = evaluatePermit(permit, allPermits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
  }

  // Prioritize active ISSUED/PENDING permits first so Jira JQL covers live permits cleanly
  const prioritizedPermits = [
    ...allPermits.filter((p) => p.status === 'ISSUED' || p.status === 'PENDING'),
    ...allPermits.filter((p) => p.status !== 'ISSUED' && p.status !== 'PENDING'),
  ];
  const trackedIssueKeys = prioritizedPermits.map((p) => p.issueKey);
  const { statusMap: jiraStatusMap, visibleKeys } = await resolveIssueVisibility(
    trackedIssueKeys,
    jira,
  );

  const visiblePermits = allPermits.filter((p) =>
    isIssueVisibleToCaller(p.issueKey, visibleKeys),
  );
  const evaluations: Record<string, ReturnType<typeof evaluatePermit>> = {};
  for (const permit of visiblePermits) {
    evaluations[permit.issueKey] = redactEvaluationConflicts(
      rawEvaluations[permit.issueKey],
      permit.issueKey,
      visibleKeys,
    );
  }

  const facilityZoneIds = new Set(facility.zones.map((z) => z.id));
  const unmappedPermits = visiblePermits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED' && !facilityZoneIds.has(p.zoneId),
  );

  const governanceAlerts: ControlRoomState['governanceAlerts'] = [];
  for (const permit of visiblePermits) {
    const liveStatus = jiraStatusMap[permit.issueKey];
    if (!liveStatus) continue;
    const warning = computeGovernanceWarning(
      permit,
      evaluations[permit.issueKey],
      {
        issueKey: permit.issueKey,
        projectKey: normalizedProjectKey,
        summary: permit.title,
        statusName: liveStatus.statusName,
        statusCategoryKey: liveStatus.statusCategoryKey,
        labels: [],
        assigneeDisplayName: permit.assignee ?? null,
      },
      now,
    );
    if (warning) {
      governanceAlerts.push({
        issueKey: permit.issueKey,
        jiraStatusName: liveStatus.statusName,
        permitStatus: isIssuedPermitExpired(permit, now) ? 'EXPIRED' : permit.status,
        simopsStatus: evaluations[permit.issueKey].simopsStatus,
        message: warning,
      });
    }
  }

  const rawBriefing = generateSiteSafetyBriefing(allPermits, facility, now.toISOString());
  const visibleActiveConflicts = rawBriefing.activeConflicts
    .filter(
      (c) =>
        isIssueVisibleToCaller(c.permitA, visibleKeys) ||
        isIssueVisibleToCaller(c.permitB, visibleKeys),
    )
    .map((c) => ({
      ...c,
      permitA: isIssueVisibleToCaller(c.permitA, visibleKeys) ? c.permitA : RESTRICTED_ISSUE_KEY,
      permitB: isIssueVisibleToCaller(c.permitB, visibleKeys) ? c.permitB : RESTRICTED_ISSUE_KEY,
    }));

  const activeProhibitedKeys = new Set<string>();
  for (const c of rawBriefing.activeConflicts) {
    if (c.severity === 'PROHIBITED') {
      activeProhibitedKeys.add(c.permitA);
      activeProhibitedKeys.add(c.permitB);
    }
  }

  const nowMs = now.getTime();
  const visibleRedZonesSet = new Set<string>();
  for (const permit of visiblePermits) {
    if (
      (permit.status !== 'ISSUED' && permit.status !== 'PENDING') ||
      isPermitEffectivelyExpired(permit, nowMs)
    ) {
      continue;
    }
    if (!activeProhibitedKeys.has(permit.issueKey)) continue;
    const ev = evaluations[permit.issueKey];
    if (ev?.conflicts.some((c) => c.severity === 'PROHIBITED')) {
      visibleRedZonesSet.add(permit.zoneId);
      for (const c of ev.conflicts) {
        if (c.severity === 'PROHIBITED') {
          visibleRedZonesSet.add(c.conflictingZoneId);
        }
      }
    }
  }

  const briefing = {
    ...rawBriefing,
    activePermitsCount: visiblePermits.filter(
      (p) =>
        (p.status === 'ISSUED' || p.status === 'PENDING') && !isPermitEffectivelyExpired(p, nowMs),
    ).length,
    prohibitedPairsCount: visibleActiveConflicts.filter((c) => c.severity === 'PROHIBITED').length,
    restrictedPairsCount: visibleActiveConflicts.filter((c) => c.severity === 'RESTRICTED').length,
    expiringWithinTwoHours: rawBriefing.expiringWithinTwoHours.filter((p) =>
      isIssueVisibleToCaller(p.issueKey, visibleKeys),
    ),
    overduePermits: rawBriefing.overduePermits.filter((p) =>
      isIssueVisibleToCaller(p.issueKey, visibleKeys),
    ),
    redZones: Array.from(visibleRedZonesSet).sort(),
    activeConflicts: visibleActiveConflicts,
  };

  const referencedZoneIds = Array.from(
    new Set(allPermits.map((p) => p.zoneId.trim().toUpperCase()).filter(Boolean)),
  ).sort();
  const activeZoneIds = Array.from(
    new Set(
      allPermits
        .filter((p) => p.status === 'ISSUED' || p.status === 'PENDING')
        .map((p) => p.zoneId.trim().toUpperCase())
        .filter(Boolean),
    ),
  ).sort();

  return {
    projectKey: normalizedProjectKey,
    canAdministerProject,
    facility,
    settings,
    customFacilityVersion: customDoc?.version,
    customFacilityClonedFrom: customDoc?.clonedFromPresetId,
    hasCustomFacility: Boolean(customDoc),
    referencedZoneIds,
    activeZoneIds,
    presets: FACILITY_PRESETS,
    permits: visiblePermits,
    unmappedPermits,
    evaluations,
    briefing,
    governanceAlerts,
    kpis: {
      activePermits: briefing.activePermitsCount,
      issuedPermits: visiblePermits.filter(
        (p) => p.status === 'ISSUED' && !isPermitEffectivelyExpired(p, nowMs),
      ).length,
      prohibitedCollisions: briefing.prohibitedPairsCount,
      restrictedGates: briefing.restrictedPairsCount,
      expiringSoon: briefing.expiringWithinTwoHours.length,
      governanceAlerts: governanceAlerts.length,
    },
  };
}

export async function updateFacilityConfig(
  input: {
    projectKey: string;
    presetId: FacilityPresetId;
    bufferMinutes?: number;
    allowSingleUserAdminOverride?: boolean;
    actorAccountId?: string;
  },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);
  await assertProjectPermission(jira, normalizedProjectKey, 'ADMINISTER_PROJECTS');

  const currentSettings = await getProjectSettings(normalizedProjectKey, storage);
  let targetFacility = isBuiltInPresetId(input.presetId)
    ? getFacilityPreset(input.presetId)
    : null;
  if (input.presetId === 'CUSTOM') {
    const existingCustom = await getCustomFacility(normalizedProjectKey, storage);
    if (!existingCustom) {
      throw new Error(
        `No custom facility topology exists yet for project "${normalizedProjectKey}". Use "Customize Zones" to create one from a preset first.`,
      );
    }
    targetFacility = existingCustom.facility;
  }

  // Block switching to a different preset/topology if active (ISSUED/PENDING) permits
  // reference zones that do not exist in the target facility.
  if (input.presetId !== currentSettings.presetId && targetFacility) {
    const existingPermits = await listProjectPermits(normalizedProjectKey, storage);
    const targetZoneIds = new Set(targetFacility.zones.map((z) => z.id.trim().toUpperCase()));
    const orphanedByZone = new Map<string, string[]>();
    for (const permit of existingPermits) {
      if (permit.status !== 'ISSUED' && permit.status !== 'PENDING') continue;
      const zId = permit.zoneId.trim().toUpperCase();
      if (!targetZoneIds.has(zId)) {
        const list = orphanedByZone.get(zId) ?? [];
        list.push(permit.issueKey);
        orphanedByZone.set(zId, list);
      }
    }
    if (orphanedByZone.size > 0) {
      const details = Array.from(orphanedByZone.entries())
        .map(([zId, keys]) => `${zId} (${keys.join(', ')})`)
        .join('; ');
      throw new Error(
        `Cannot switch facility to "${targetFacility.name}" while active permit(s) reference zone(s) not present in the target topology: ${details}. Cancel or reassign them first.`,
      );
    }
  }
  const nextBufferMinutes = input.bufferMinutes ?? currentSettings.bufferMinutes;
  const previousOverride = Boolean(currentSettings.allowSingleUserAdminOverride);
  const nextOverride =
    input.allowSingleUserAdminOverride !== undefined
      ? Boolean(input.allowSingleUserAdminOverride)
      : previousOverride;
  await Promise.all([
    saveProjectSettings(normalizedProjectKey, input.presetId, nextBufferMinutes, storage, {
      allowSingleUserAdminOverride: nextOverride,
    }),
    appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
        previousPresetId: currentSettings.presetId,
        nextPresetId: input.presetId,
        previousBufferMinutes: currentSettings.bufferMinutes,
        nextBufferMinutes,
        previousAllowSingleUserAdminOverride: previousOverride,
        nextAllowSingleUserAdminOverride: nextOverride,
      },
      storage,
    ),
  ]);
  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);

  // Re-sync active real Jira permits so labels and safegate.simops properties reflect the new preset/buffer
  const activeRealPermits = controlRoom.permits.filter(
    (p) =>
      (p.status === 'ISSUED' || p.status === 'PENDING') &&
      /^[A-Z][A-Z0-9_]*-\d+$/.test(p.issueKey),
  );
  if (activeRealPermits.length > 0) {
    await Promise.all(
      activeRealPermits.map((p) => {
        const evalResult = controlRoom.evaluations[p.issueKey];
        if (!evalResult) return Promise.resolve();
        return jira.syncPermitState(p.issueKey, p, evalResult);
      }),
    );
  }

  return controlRoom;
}

export interface UpdateCustomFacilityInput {
  projectKey: string;
  facility: {
    name?: string;
    zones?: Array<{
      id?: string;
      name?: string;
      level?: string;
      adjacentZones?: string[];
      zonesBelow?: string[];
      zonesAbove?: string[];
      intrinsicRestrictions?: Array<{
        hazard?: string;
        severity?: string;
        reason?: string;
      }>;
    }>;
  };
  clonedFromPresetId?: BuiltInFacilityPresetId;
  confirmRemovedRestrictions?: boolean;
  actorAccountId?: string;
}

/**
 * Validates and persists a CUSTOM facility topology for a project (Project Admin only).
 * Re-evaluates all active permits after writing the topology and automatically downgrades
 * any ISSUED permit that loses clearance to PENDING with a REVOKED audit record.
 *
 * Concurrency note: Forge KVS does not provide multi-key transactions. Re-evaluating and
 * revoking affected ISSUED permits after writing the new topology guarantees fail-closed
 * convergence alongside live KVS re-evaluation on every Jira workflow transition.
 */
export async function updateCustomFacility(
  input: UpdateCustomFacilityInput,
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);

  await assertProjectPermission(jira, normalizedProjectKey, 'ADMINISTER_PROJECTS');

  const [currentSettings, existingPermits, existingCustomDoc] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    getCustomFacility(normalizedProjectKey, storage),
  ]);

  const clonedFromPresetId: BuiltInFacilityPresetId =
    input.clonedFromPresetId ??
    existingCustomDoc?.clonedFromPresetId ??
    (isBuiltInPresetId(currentSettings.presetId) ? currentSettings.presetId : 'DATA_CENTER');

  const previousFacility =
    currentSettings.presetId === 'CUSTOM' && existingCustomDoc
      ? existingCustomDoc.facility
      : getFacilityPreset(
          isBuiltInPresetId(currentSettings.presetId)
            ? currentSettings.presetId
            : clonedFromPresetId,
        );

  const validation = validateFacilityConfig(input.facility, {
    existingPermits,
    defaultBufferMinutes: currentSettings.bufferMinutes,
  });
  if (!validation.valid) {
    throw new Error(validation.errors.join(' '));
  }

  const removedRestrictions = diffRemovedIntrinsicRestrictions(
    previousFacility,
    validation.facility,
  );
  if (removedRestrictions.length > 0 && !input.confirmRemovedRestrictions) {
    const summary = removedRestrictions.map((r) => `${r.zoneId}:${r.hazard}`).join(', ');
    throw new Error(
      `Explicit confirmation is required before removing or weakening inherited safety restriction(s): ${summary}.`,
    );
  }

  const prevZoneMap = new Map(previousFacility.zones.map((z) => [z.id, z]));
  const nextZoneMap = new Map(validation.facility.zones.map((z) => [z.id, z]));
  const zonesChanged: string[] = [];
  for (const [id, nextZ] of nextZoneMap.entries()) {
    const prevZ = prevZoneMap.get(id);
    if (!prevZ) {
      zonesChanged.push(`+${id}`);
    } else if (JSON.stringify(prevZ) !== JSON.stringify(nextZ)) {
      zonesChanged.push(`~${id}`);
    }
  }
  for (const id of prevZoneMap.keys()) {
    if (!nextZoneMap.has(id)) {
      zonesChanged.push(`-${id}`);
    }
  }

  const nextVersion = (existingCustomDoc?.version ?? 0) + 1;
  await Promise.all([
    saveCustomFacility(
      normalizedProjectKey,
      {
        version: nextVersion,
        updatedAt: now.toISOString(),
        clonedFromPresetId,
        facility: validation.facility,
      },
      storage,
    ),
    saveProjectSettings(
      normalizedProjectKey,
      'CUSTOM',
      currentSettings.bufferMinutes,
      storage,
      { allowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride) },
    ),
    appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
        previousPresetId: currentSettings.presetId,
        nextPresetId: 'CUSTOM',
        previousBufferMinutes: currentSettings.bufferMinutes,
        nextBufferMinutes: currentSettings.bufferMinutes,
        previousAllowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride),
        nextAllowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride),
        topologyVersion: nextVersion,
        zonesChanged,
        ...(removedRestrictions.length > 0
          ? {
              removedRestrictions: removedRestrictions.map(
                (r) => `${r.zoneId}:${r.hazard}(${r.severity})`,
              ),
            }
          : {}),
      },
      storage,
    ),
  ]);

  // Re-evaluate all active permits against the persisted custom topology and auto-revoke
  // any ISSUED permit that is no longer approvable (e.g. new adjacency creates PROHIBITED).
  let latestPermits = await listProjectPermits(normalizedProjectKey, storage);
  const nowMs = now.getTime();
  const actorLabel = input.actorAccountId
    ? await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })
    : 'Project Admin';

  const downgradedKeys = new Set<string>();
  const revocationFailures: string[] = [];
  const issuedCandidates = latestPermits.filter(
    (p) => p.status === 'ISSUED' && !isPermitEffectivelyExpired(p, nowMs),
  );
  for (const permit of issuedCandidates) {
    try {
      const evalResult = evaluatePermit(permit, latestPermits, validation.facility, {
        bufferMinutes: currentSettings.bufferMinutes,
      });
      const missingRestrictedSupervisor =
        evalResult.simopsStatus === 'RESTRICTED' &&
        !(permit.supervisorName && permit.supervisorName.trim().length > 0);
      if (!evalResult.canApprove || missingRestrictedSupervisor) {
        const reasons = [
          ...evalResult.blockReasons,
          ...(missingRestrictedSupervisor
            ? ['Named Shift Supervisor identification is required for RESTRICTED operations.']
            : []),
        ];
        const downgraded: PermitRecord = {
          ...permit,
          status: 'PENDING',
          issuedBy: undefined,
        };
        latestPermits = await upsertProjectPermit(normalizedProjectKey, downgraded, storage);
        downgradedKeys.add(permit.issueKey);
        if (/^[A-Z][A-Z0-9_]*-\d+$/.test(permit.issueKey)) {
          const postEval = evaluatePermit(downgraded, latestPermits, validation.facility, {
            bufferMinutes: currentSettings.bufferMinutes,
          });
          await jira.syncPermitState(permit.issueKey, downgraded, postEval, {
            auditEvent: 'REVOKED',
            actorName: actorLabel,
            note: `Auto-downgraded from ISSUED to PENDING after custom facility topology update (v${nextVersion}): ${reasons.join(' | ')}`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      revocationFailures.push(`${permit.issueKey} (${msg})`);
    }
  }

  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);

  const activeRealPermits = controlRoom.permits.filter(
    (p) =>
      !downgradedKeys.has(p.issueKey) &&
      (p.status === 'ISSUED' || p.status === 'PENDING') &&
      /^[A-Z][A-Z0-9_]*-\d+$/.test(p.issueKey),
  );
  if (activeRealPermits.length > 0) {
    await Promise.all(
      activeRealPermits.map((p) => {
        const evalResult = controlRoom.evaluations[p.issueKey];
        if (!evalResult) return Promise.resolve();
        return jira.syncPermitState(p.issueKey, p, evalResult).catch(() => undefined);
      }),
    );
  }

  if (revocationFailures.length > 0) {
    controlRoom.topologyUpdateWarning = `Custom topology v${nextVersion} was saved, but automatic permit revocation/sync encountered errors for: ${revocationFailures.join('; ')}. Affected permits remain blocked by the live workflow gate and will reconcile automatically when opened.`;
  }

  return controlRoom;
}