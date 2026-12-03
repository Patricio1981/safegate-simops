import {
  evaluatePermit,
  FacilityPresetId,
  generateSiteSafetyBriefing,
} from '../core';
import { getEffectiveFacility } from './facilityService';
import { computeGovernanceWarning, isPermitLiveExpired } from './governance';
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

export async function getControlRoomState(
  input: { projectKey: string },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase().slice(0, 32);
  await assertProjectPermission(jira, normalizedProjectKey, 'BROWSE_PROJECTS');

  const [settings, permits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);
  const facility = getEffectiveFacility(settings);

  const facilityZoneIds = new Set(facility.zones.map((z) => z.id));
  const unmappedPermits = permits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED' && !facilityZoneIds.has(p.zoneId),
  );

  const evaluations: Record<string, ReturnType<typeof evaluatePermit>> = {};
  for (const permit of permits) {
    evaluations[permit.issueKey] = evaluatePermit(permit, permits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
  }

  // Prioritize active ISSUED/PENDING permits first so Jira's 100-key JQL cap always covers live permits
  const prioritizedPermits = [
    ...permits.filter((p) => p.status === 'ISSUED' || p.status === 'PENDING'),
    ...permits.filter((p) => p.status !== 'ISSUED' && p.status !== 'PENDING'),
  ];
  const trackedIssueKeys = prioritizedPermits.map((p) => p.issueKey);
  const jiraStatusMap = await jira.fetchIssuesStatusMap(trackedIssueKeys);

  const governanceAlerts: ControlRoomState['governanceAlerts'] = [];
  for (const permit of permits) {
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
        permitStatus: isPermitLiveExpired(permit, now) ? 'EXPIRED' : permit.status,
        simopsStatus: evaluations[permit.issueKey].simopsStatus,
        message: warning,
      });
    }
  }

  const briefing = generateSiteSafetyBriefing(permits, facility, now.toISOString());

  return {
    projectKey: normalizedProjectKey,
    facility,
    settings,
    permits,
    unmappedPermits,
    evaluations,
    briefing,
    governanceAlerts,
    kpis: {
      activePermits: briefing.activePermitsCount,
      issuedPermits: permits.filter((p) => p.status === 'ISSUED').length,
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
  await Promise.all([
    saveProjectSettings(normalizedProjectKey, input.presetId, nextBufferMinutes, storage),
    appendConfigAuditEntry(
      normalizedProjectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: input.actorAccountId?.trim() || 'unknown-admin',
        previousPresetId: currentSettings.presetId,
        nextPresetId: input.presetId,
        previousBufferMinutes: currentSettings.bufferMinutes,
        nextBufferMinutes,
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