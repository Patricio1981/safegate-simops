import {
  BuiltInFacilityPresetId,
  diffRemovedIntrinsicRestrictions,
  evaluatePermit,
  FACILITY_PRESETS,
  fireWatchTailView,
  FacilityPresetId,
  generateSiteSafetyBriefing,
  getFacilityPreset,
  isBuiltInPresetId,
  isPermitEffectivelyExpired,
  PermitRecord,
  resolveProfile,
  StartWindowPolicy,
  validateFacilityConfig,
} from '../core';
import { getEffectiveFacility } from './facilityService';
import {
  evaluatePermitGas,
  fetchInProgressFlags,
  revokeIssuedPermitsThatLostClearance,
  withWorkStarted,
  workMayBeActive,
} from './failSafe';
import { boundedString, classifyGovernanceWarning, isIssuedPermitExpired } from './governance';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertProjectPermission } from './permissions';
import type { ControlRoomState, PublicConfigAuditEntry, ServiceDeps } from './serviceTypes';
import { toPublicAuditEntry } from './auditEntries';
import {
  appendConfigAuditEntry,
  CONFIG_AUDIT_RETENTION,
  EmergencyStopState,
  forgeKvsAdapter,
  getCustomFacility,
  getEmergencyStopState,
  getProjectSettings,
  listConfigAuditEntries,
  listProjectPermits,
  normalizeStartWindowPolicy,
  saveCustomFacility,
  saveEmergencyStopState,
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

  const [settings, allPermits, canAdministerProject, customDoc, rawConfigAudit, emergencyStop] =
    await Promise.all([
      getProjectSettings(normalizedProjectKey, storage),
      listProjectPermits(normalizedProjectKey, storage),
      jira.checkProjectPermission(normalizedProjectKey, 'ADMINISTER_PROJECTS'),
      getCustomFacility(normalizedProjectKey, storage),
      listConfigAuditEntries(normalizedProjectKey, storage),
      getEmergencyStopState(normalizedProjectKey, storage),
    ]);
  const facility = await getEffectiveFacility(settings, storage);
  const zoneNameById = new Map(facility.zones.map((z) => [z.id, z.name]));

  // Evaluate SIMOPS across ALL active permits in KVS first so physical safety never drops
  // hidden/restricted hazards, then enforce Jira Issue Security Level visibility on outputs.
  // A permit stops blocking only once its window AND the post-work safety buffer (fire watch,
  // purge) are over. Using the same cut-off as the issue panel and the workflow validator keeps
  // the Control Room from showing CLEAR while the panel still says PROHIBITED.
  const evalNowMs = now.getTime();
  const bufferTailMs = Math.max(0, settings.bufferMinutes) * 60 * 1000;
  const isBlockingNow = (p: PermitRecord): boolean => {
    if (p.status === 'EXPIRED') return false;
    // A completed hot-work permit blocks until its close time plus the fire watch (F-02).
    const tail = fireWatchTailView(p);
    const endMs = Date.parse(tail ? tail.endTime : p.endTime);
    return Number.isNaN(endMs) || endMs + bufferTailMs > evalNowMs;
  };
  const evaluationPool = allPermits.filter(isBlockingNow);
  const rawEvaluations: Record<string, ReturnType<typeof evaluatePermit>> = {};
  for (const permit of allPermits) {
    rawEvaluations[permit.issueKey] = evaluatePermit(
      permit,
      isBlockingNow(permit) ? evaluationPool : [permit, ...evaluationPool],
      facility,
      { bufferMinutes: settings.bufferMinutes },
    );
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
  const nowMsForAlerts = now.getTime();
  for (const permit of visiblePermits) {
    const liveStatus = jiraStatusMap[permit.issueKey];
    if (!liveStatus) continue;
    const classified = classifyGovernanceWarning(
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
      {
        startWindowPolicy: settings.startWindowPolicy,
        zoneName: zoneNameById.get(permit.zoneId),
      },
    );
    if (classified) {
      const liveExpired = isPermitEffectivelyExpired(permit, nowMsForAlerts);
      governanceAlerts.push({
        issueKey: permit.issueKey,
        jiraStatusName: liveStatus.statusName,
        permitStatus: isIssuedPermitExpired(permit, now) ? 'EXPIRED' : permit.status,
        simopsStatus: liveExpired ? 'INVALID' : evaluations[permit.issueKey].simopsStatus,
        category: classified.category,
        message: classified.message,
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
    // F-14: only issued work can "expire"; an unissued draft never needs a shift handover.
    expiringWithinTwoHours: rawBriefing.expiringWithinTwoHours.filter(
      (p) => p.status === 'ISSUED' && isIssueVisibleToCaller(p.issueKey, visibleKeys),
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

  const configAudit: PublicConfigAuditEntry[] = rawConfigAudit.slice(0, 25).map(toPublicAuditEntry);

  // F-01 (v3.9.0): any live permit whose latest valid test is outside the limits is an alarm.
  const atmosphereAlarms: ControlRoomState['atmosphereAlarms'] = [];
  for (const permit of visiblePermits) {
    if (permit.status !== 'ISSUED' && permit.status !== 'PENDING') continue;
    if (isPermitEffectivelyExpired(permit, nowMs)) continue;
    const gas = evaluatePermitGas(permit, settings, nowMs, emergencyStop);
    if (!gas.outOfLimits || !gas.latest) continue;
    atmosphereAlarms.push({
      issueKey: permit.issueKey,
      zoneId: permit.zoneId,
      zoneName: zoneNameById.get(permit.zoneId),
      permitStatus: permit.status,
      takenAt: gas.latest.takenAt,
      summary: gas.checks
        .filter((c) => !c.pass)
        .map((c) => `${c.parameter} ${c.reading} ${c.unit} (limit ${c.limitText})`)
        .join('; '),
    });
  }

  // F-14: KPIs count issued work only. Drafts are shown separately, and an issued permit whose
  // window ended without hand-back is a governance alert even when its Jira status looks fine.
  const liveIssuedCount = visiblePermits.filter(
    (p) => p.status === 'ISSUED' && !isPermitEffectivelyExpired(p, nowMs),
  ).length;
  const livePendingCount = visiblePermits.filter(
    (p) => p.status === 'PENDING' && !isPermitEffectivelyExpired(p, nowMs),
  ).length;
  const alertedKeys = new Set(governanceAlerts.map((a) => a.issueKey));
  const pendingHandBackKeys = visiblePermits
    .filter((p) => p.status === 'ISSUED' && isPermitEffectivelyExpired(p, nowMs))
    .map((p) => p.issueKey);
  const pendingHandBackNotAlerted = pendingHandBackKeys.filter((k) => !alertedKeys.has(k)).length;

  return {
    projectKey: normalizedProjectKey,
    canAdministerProject,
    facility,
    settings,
    emergencyStop: emergencyStop?.active ? emergencyStop : null,
    emergencyStopPreview: {
      issuedTotal: allPermits.filter((p) => p.status === 'ISSUED').length,
      issuedPastWindowEnd: allPermits.filter(
        (p) => p.status === 'ISSUED' && isPermitEffectivelyExpired(p, nowMs),
      ).length,
    },
    customFacilityVersion: customDoc?.version,
    customFacilityClonedFrom: customDoc?.clonedFromPresetId,
    hasCustomFacility: Boolean(customDoc),
    referencedZoneIds,
    activeZoneIds,
    presets: FACILITY_PRESETS,
    configAudit,
    auditRetentionLimit: CONFIG_AUDIT_RETENTION,
    parameterProfile: resolveProfile(settings.parameterOverrides),
    permits: visiblePermits,
    unmappedPermits,
    evaluations,
    briefing,
    governanceAlerts,
    atmosphereAlarms,
    lastEmergencyStopAt: emergencyStop?.triggeredAt ?? null,
    kpis: {
      activePermits: liveIssuedCount,
      issuedPermits: liveIssuedCount,
      pendingPermits: livePendingCount,
      prohibitedCollisions: briefing.prohibitedPairsCount,
      restrictedGates: briefing.restrictedPairsCount,
      expiringSoon: briefing.expiringWithinTwoHours.length,
      pendingHandBack: pendingHandBackNotAlerted,
      governanceAlerts: governanceAlerts.length + pendingHandBackNotAlerted,
    },
  };
}

export async function updateFacilityConfig(
  input: {
    projectKey: string;
    presetId: FacilityPresetId;
    bufferMinutes?: number;
    allowSingleUserAdminOverride?: boolean;
    startWindowPolicy?: StartWindowPolicy;
    /** F-04: omit to keep the stored value. Turning it off needs `overrideReason`. */
    permitRequired?: boolean;
    overrideReason?: string;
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
        .map(([zId, keys]) => `${zId}: ${keys.join(', ')}`)
        .join('; ');
      throw new Error(
        `Cannot switch to "${targetFacility.name}": active permits use unmapped zones (${details}). Cancel or reassign them first.`,
      );
    }
  }
  const nextBufferMinutes = input.bufferMinutes ?? currentSettings.bufferMinutes;
  const previousOverride = Boolean(currentSettings.allowSingleUserAdminOverride);
  const nextOverride =
    input.allowSingleUserAdminOverride !== undefined
      ? Boolean(input.allowSingleUserAdminOverride)
      : previousOverride;
  const previousStartWindowPolicy = normalizeStartWindowPolicy(currentSettings.startWindowPolicy);
  const nextStartWindowPolicy =
    input.startWindowPolicy !== undefined
      ? normalizeStartWindowPolicy(input.startWindowPolicy)
      : previousStartWindowPolicy;
  const overrideReason = boundedString(input.overrideReason, 300);
  if (!previousOverride && nextOverride && overrideReason.length < 3) {
    throw new Error(
      'An explicit justification reason (at least 3 characters) is required to enable Single-User Admin Override.',
    );
  }
  const previousPermitRequired = currentSettings.permitRequired !== false;
  const nextPermitRequired =
    input.permitRequired !== undefined ? input.permitRequired !== false : previousPermitRequired;
  if (previousPermitRequired && !nextPermitRequired && overrideReason.length < 10) {
    throw new Error(
      'Turning off "Permit required before work starts" lets tickets without a SafeGate permit pass the workflow validator. A justification of at least 10 characters is required.',
    );
  }
  const actorDisplayName = input.actorAccountId
    ? await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })
    : 'Project Admin';

  // F-22: a save that changes nothing (e.g. re-selecting the current value) leaves no
  // "Configuration saved | —" row in the audit log.
  const configChanged =
    currentSettings.presetId !== input.presetId ||
    currentSettings.bufferMinutes !== nextBufferMinutes ||
    previousOverride !== nextOverride ||
    previousStartWindowPolicy !== nextStartWindowPolicy ||
    previousPermitRequired !== nextPermitRequired;
  await Promise.all([
    saveProjectSettings(normalizedProjectKey, input.presetId, nextBufferMinutes, storage, {
      allowSingleUserAdminOverride: nextOverride,
      startWindowPolicy: nextStartWindowPolicy,
      permitRequired: nextPermitRequired,
    }),
    configChanged && appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
        actorDisplayName,
        previousPresetId: currentSettings.presetId,
        nextPresetId: input.presetId,
        previousBufferMinutes: currentSettings.bufferMinutes,
        nextBufferMinutes,
        previousAllowSingleUserAdminOverride: previousOverride,
        nextAllowSingleUserAdminOverride: nextOverride,
        previousStartWindowPolicy,
        nextStartWindowPolicy,
        previousPermitRequired,
        nextPermitRequired,
        ...(overrideReason ? { overrideReason } : {}),
      },
      storage,
    ),
  ]);

  // F-07 (v3.9.0): a new buffer or preset can take clearance away from ISSUED permits, exactly
  // like a topology change: revoke them instead of leaving BLOCKED and ISSUED side by side.
  const [savedSettings, stop] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    getEmergencyStopState(normalizedProjectKey, storage),
  ]);
  const { revokedKeys, failures } = await revokeIssuedPermitsThatLostClearance({
    projectKey: normalizedProjectKey,
    storage,
    jira,
    facility: await getEffectiveFacility(savedSettings, storage),
    settings: savedSettings,
    now,
    stop,
    actorLabel: actorDisplayName,
    context:
      nextBufferMinutes !== currentSettings.bufferMinutes
        ? `after the safety buffer changed from ${currentSettings.bufferMinutes} to ${savedSettings.bufferMinutes} min`
        : 'after the site settings changed',
  });
  const revokedSet = new Set(revokedKeys);
  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);
  if (failures.length > 0) {
    controlRoom.topologyUpdateWarning = `Settings were saved, but revoking affected permits failed for: ${failures.join('; ')}. The workflow validator still blocks them.`;
  }

  // Re-sync active real Jira permits so labels and safegate.simops properties reflect the new preset/buffer
  const activeRealPermits = controlRoom.permits.filter(
    (p) =>
      !revokedSet.has(p.issueKey) &&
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
    { previousIsCustom: currentSettings.presetId === 'CUSTOM' && Boolean(existingCustomDoc) },
  );
  if (removedRestrictions.length > 0 && !input.confirmRemovedRestrictions) {
    const summary = removedRestrictions
      .map((r) => `${r.zoneId}:${r.hazard}${r.zoneDeleted ? ' (zone deleted)' : ''}`)
      .join(', ');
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

  const actorLabel = input.actorAccountId
    ? await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })
    : 'Project Admin';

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
      {
        allowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride),
        startWindowPolicy: normalizeStartWindowPolicy(currentSettings.startWindowPolicy),
      },
    ),
    appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
        actorDisplayName: actorLabel,
        previousPresetId: currentSettings.presetId,
        nextPresetId: 'CUSTOM',
        previousBufferMinutes: currentSettings.bufferMinutes,
        nextBufferMinutes: currentSettings.bufferMinutes,
        previousAllowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride),
        nextAllowSingleUserAdminOverride: Boolean(currentSettings.allowSingleUserAdminOverride),
        previousStartWindowPolicy: normalizeStartWindowPolicy(currentSettings.startWindowPolicy),
        nextStartWindowPolicy: normalizeStartWindowPolicy(currentSettings.startWindowPolicy),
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
  // v3.9.0: same shared rule as buffer, preset and profile changes (later permit first).
  const [savedSettings, stop] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    getEmergencyStopState(normalizedProjectKey, storage),
  ]);
  const { revokedKeys, failures: revocationFailures } = await revokeIssuedPermitsThatLostClearance({
    projectKey: normalizedProjectKey,
    storage,
    jira,
    facility: validation.facility,
    settings: savedSettings,
    now,
    stop,
    actorLabel,
    context: `after custom facility topology update (v${nextVersion})`,
  });
  const downgradedKeys = new Set(revokedKeys);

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

/** Jira syncs run at most this many at a time during an Emergency Stop (T08). */
export const EMERGENCY_STOP_SYNC_CONCURRENCY = 5;

export async function triggerEmergencyStop(
  input: {
    projectKey: string;
    reason: string;
    actorAccountId: string;
  },
  deps: ServiceDeps = {},
): Promise<{
  revokedIssueKeys: string[];
  emergencyStop: EmergencyStopState;
  controlRoom: ControlRoomState;
}> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);
  await assertProjectPermission(jira, normalizedProjectKey, 'ADMINISTER_PROJECTS');

  // F-03 (v3.9.0): stopping must never wait for typing. The panel offers one-click reasons;
  // a stop with no reason still stops the site and says so in the audit trail.
  const reason = boundedString(input.reason, 300) || 'No reason given when the stop was triggered';

  const [settings, allPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);
  const facility = await getEffectiveFacility(settings, storage);
  const zoneNameById = new Map(facility.zones.map((z) => [z.id, z.name]));
  const actorLabel =
    (await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })) ||
    'Project Admin';

  const issuedPermits = allPermits.filter((p) => p.status === 'ISSUED');
  const revokedIssueKeys: string[] = [];
  let latestPermits = allPermits;

  // Persist the stop FIRST (fail closed): from this instant no permit can be issued and the
  // workflow validator holds transitions, even if the revoke loop below is cut short by a
  // Forge timeout or a partial failure. The list of revoked keys is refreshed as we go.
  const emergencyStop: EmergencyStopState = {
    active: true,
    reason,
    triggeredAt: now.toISOString(),
    triggeredByDisplayName: actorLabel,
    revokedIssueKeys: [],
  };
  await saveEmergencyStopState(normalizedProjectKey, emergencyStop, storage);

  // T08 (v3.7.1): storage writes run first and in series (fast, and every permit is PENDING
  // before any Jira call); the slow Jira comment/label syncs then run in bounded parallel batches
  // so ~20 permits fit inside one Forge invocation.
  const pendingSyncs: Array<() => Promise<unknown>> = [];
  const inProgressByKey = new Map<string, boolean>();
  // Tickets where work is under way get the invalidated flag with the REVOKED comment, and the
  // permit keeps its start of work (it then holds its slot until re-issued or cancelled).
  const inProgress = await fetchInProgressFlags(
    jira,
    issuedPermits.map((p) => p.issueKey),
  );
  for (const key of Object.keys(inProgress)) inProgressByKey.set(key, inProgress[key]);
  try {
    for (const permit of issuedPermits) {
      const revokedPermit: PermitRecord = {
        ...withWorkStarted(permit, workMayBeActive(inProgress, permit.issueKey), now.toISOString()),
        status: 'PENDING',
        revokedAt: now.toISOString(),
        lastSavedAt: undefined,
        lastSaveResetNotice: undefined,
        completedChecklistIds: [],
        supervisorSignOff: false,
        issuedBy: undefined,
      };
      latestPermits = await upsertProjectPermit(normalizedProjectKey, revokedPermit, storage);
      revokedIssueKeys.push(permit.issueKey);

      if (/^[A-Z][A-Z0-9_]*-\d+$/.test(permit.issueKey)) {
        const postEval = evaluatePermit(revokedPermit, latestPermits, facility, {
          bufferMinutes: settings.bufferMinutes,
        });
        pendingSyncs.push(() =>
          jira
            .syncPermitState(permit.issueKey, revokedPermit, postEval, {
              auditEvent: 'REVOKED',
              actorName: actorLabel,
              zoneName: zoneNameById.get(permit.zoneId),
              note: `Permit REVOKED — Emergency Stop: ${reason}. Atmospheric tests taken before the stop are void: re-test before re-issuing.`,
              isInProgressInJira: inProgressByKey.get(permit.issueKey),
            })
            .catch(() => undefined),
        );
      }
    }
  } finally {
    emergencyStop.revokedIssueKeys = [...revokedIssueKeys];
    await saveEmergencyStopState(normalizedProjectKey, emergencyStop, storage);
  }
  for (let i = 0; i < pendingSyncs.length; i += EMERGENCY_STOP_SYNC_CONCURRENCY) {
    await Promise.all(pendingSyncs.slice(i, i + EMERGENCY_STOP_SYNC_CONCURRENCY).map((run) => run()));
  }

  await appendConfigAuditEntry(
    normalizedProjectKey,
    {
      timestamp: now.toISOString(),
      actorAccountId: input.actorAccountId || 'unknown',
      actorDisplayName: actorLabel,
      eventType: 'EMERGENCY_STOP',
      previousPresetId: settings.presetId,
      nextPresetId: settings.presetId,
      previousBufferMinutes: settings.bufferMinutes,
      nextBufferMinutes: settings.bufferMinutes,
      overrideReason: reason,
      emergencyStopReason: reason,
      revokedIssueKeys,
    },
    storage,
  );

  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);
  return { revokedIssueKeys, emergencyStop, controlRoom };
}

export async function acknowledgeEmergencyStop(
  input: {
    projectKey: string;
    actorAccountId: string;
    /** F-03 (v3.9.0): what was checked before resuming (area, cause, re-test). Required. */
    allClearNote?: string;
  },
  deps: ServiceDeps = {},
): Promise<{
  emergencyStop: EmergencyStopState | null;
  controlRoom: ControlRoomState;
}> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);
  await assertProjectPermission(jira, normalizedProjectKey, 'ADMINISTER_PROJECTS');

  const [settings, existing] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    getEmergencyStopState(normalizedProjectKey, storage),
  ]);
  const allClearNote = boundedString(input.allClearNote, 500);
  if (existing?.active && allClearNote.length < 10) {
    throw new Error(
      'Resuming needs an all-clear note of at least 10 characters: what was checked (area, cause of the alarm, new atmospheric tests) and by whom.',
    );
  }
  const actorLabel =
    (await resolveActorDisplayLabel({ actorAccountId: input.actorAccountId, jira })) ||
    'Project Admin';

  let updated: EmergencyStopState | null = existing;
  if (existing && existing.active) {
    updated = {
      ...existing,
      active: false,
      acknowledgedAt: now.toISOString(),
      acknowledgedByDisplayName: actorLabel,
      allClearNote,
    };
    await saveEmergencyStopState(normalizedProjectKey, updated, storage);
    await appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId || 'unknown',
        actorDisplayName: actorLabel,
        eventType: 'EMERGENCY_STOP_ACKNOWLEDGED',
        previousPresetId: settings.presetId,
        nextPresetId: settings.presetId,
        previousBufferMinutes: settings.bufferMinutes,
        nextBufferMinutes: settings.bufferMinutes,
        overrideReason: `All clear: ${allClearNote} (${existing.revokedIssueKeys.length} permit(s) remain PENDING until re-verified; atmospheric tests taken before the stop are void)`,
        emergencyStopReason: existing.reason,
        revokedIssueKeys: existing.revokedIssueKeys,
      },
      storage,
    );
  }

  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);
  return { emergencyStop: updated, controlRoom };
}