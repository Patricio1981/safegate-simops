import {
  evaluatePermit,
  FacilityPresetId,
  generateSiteSafetyBriefing,
  isPermitEffectivelyExpired,
} from '../core';
import { getEffectiveFacility } from './facilityService';
import { computeGovernanceWarning, isIssuedPermitExpired } from './governance';
import { forgeJiraSyncAdapter } from './jiraSync';
import { assertProjectPermission } from './permissions';
import type { ControlRoomState, ServiceDeps } from './serviceTypes';
import {
  appendConfigAuditEntry,
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  saveProjectSettings,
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

  const [settings, allPermits, canAdministerProject] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.checkProjectPermission(normalizedProjectKey, 'ADMINISTER_PROJECTS'),
  ]);
  const facility = getEffectiveFacility(settings);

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

  return {
    projectKey: normalizedProjectKey,
    canAdministerProject,
    facility,
    settings,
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