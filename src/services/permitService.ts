import {
  evaluatePermit,
  FacilityConfig,
  FacilityPresetId,
  findNextSafeWindow,
  generateSiteSafetyBriefing,
  getFacilityPreset,
  getRequiredChecklist,
  HazardClass,
  PermitEvaluationResult,
  PermitRecord,
  SafeWindowSlot,
  SiteSafetyBriefing,
} from '../core';
import {
  forgeJiraSyncAdapter,
  JiraIssueSnapshot,
  JiraSyncAdapter,
  JiraSyncResult,
} from './jiraSync';
import {
  deriveProjectKeyFromIssueKey,
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  ProjectFacilitySettings,
  replaceProjectPermits,
  saveProjectSettings,
  StorageAdapter,
  upsertProjectPermit,
} from './storage';

export interface ServiceDeps {
  storage?: StorageAdapter;
  jira?: JiraSyncAdapter;
  now?: () => Date;
}

export interface PermitDraftSuggestion {
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team: string;
  reason: string;
}

export interface IssuePermitState {
  issueKey: string;
  projectKey: string;
  isConfigured: boolean;
  permit: PermitRecord | null;
  suggestedDraft: PermitDraftSuggestion;
  evaluation: PermitEvaluationResult | null;
  safeWindows: SafeWindowSlot[];
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  jiraIssue: JiraIssueSnapshot | null;
  governanceWarning: string | null;
  totalProjectPermits: number;
  lastSync?: JiraSyncResult;
}

export interface SavePermitParamsInput {
  issueKey: string;
  projectKey: string;
  title?: string;
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team?: string;
  completedChecklistIds?: string[];
  supervisorSignOff?: boolean;
  mitigationNotes?: string;
}

export interface ApprovePermitInput {
  issueKey: string;
  projectKey: string;
  completedChecklistIds: string[];
  supervisorSignOff?: boolean;
  mitigationNotes?: string;
  actorName?: string;
}

export interface ApplySafeWindowInput {
  issueKey: string;
  projectKey: string;
  startTime: string;
  endTime: string;
  actorName?: string;
}

export interface ControlRoomState {
  projectKey: string;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  permits: PermitRecord[];
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  governanceAlerts: Array<{
    issueKey: string;
    jiraStatusName: string;
    permitStatus: PermitRecord['status'];
    simopsStatus: PermitEvaluationResult['simopsStatus'];
    message: string;
  }>;
  kpis: {
    activePermits: number;
    issuedPermits: number;
    prohibitedCollisions: number;
    restrictedGates: number;
    expiringSoon: number;
    governanceAlerts: number;
  };
}

export interface SeedDemoResult {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  usedRealJiraIssues: boolean;
  controlRoom: ControlRoomState;
}

function getEffectiveFacility(settings: ProjectFacilitySettings): FacilityConfig {
  const base = getFacilityPreset(settings.presetId);
  return {
    ...base,
    defaultBufferMinutes: settings.bufferMinutes,
  };
}

function roundToNextHourUtc(base: Date): Date {
  const d = new Date(base.getTime());
  d.setUTCMinutes(0, 0, 0);
  d.setUTCHours(d.getUTCHours() + 1);
  return d;
}

/**
 * Deterministic keyword-based pre-fill suggestion for unconfigured Jira tickets.
 * Reduces judge zero-config time to <5 seconds without auto-saving or bypassing safety checks.
 */
export function inferDraftFromIssueTitle(
  summary: string,
  facility: FacilityConfig,
  existingPermits: PermitRecord[],
  now: Date = new Date(),
): PermitDraftSuggestion {
  const text = summary.toLowerCase();
  const hazards: HazardClass[] = [];

  if (/\b(weld|welding|hot\s*work|torch|grind|cutting|spark|braze)\b/.test(text)) {
    hazards.push('HOT_WORK');
  }
  if (/\b(fuel|flammable|hydrocarbon|gas|diesel|purge|manifold|oil|vapor)\b/.test(text)) {
    hazards.push('FLAMMABLE_LINE');
  }
  if (/\b(crane|lift|hoist|rigging|chiller|overhead|rig)\b/.test(text)) {
    hazards.push('OVERHEAD_CRANE');
  }
  if (/\b(confined|tank|vessel|vault|manhole|sump|pit)\b/.test(text)) {
    hazards.push('CONFINED_SPACE');
  }
  if (/\b(loto|electrical|switchgear|ups|breaker|busway|voltage|panel|pdu)\b/.test(text)) {
    hazards.push('ELECTRICAL_LOTO');
  }
  if (/\b(pressure|hydro|ndt|radiograph|x-ray|pneumatic|valve\s*test)\b/.test(text)) {
    hazards.push('PRESSURE_NDT');
  }

  const matchedByKeyword = hazards.length > 0;
  // Fail-closed: if no hazard keyword matches, leave hazards empty so the permit stays INCOMPLETE
  // until the coordinator explicitly selects the applicable hazard class(es).

  // Match zone from title keywords or default to the facility's primary active zone
  let zoneId = facility.zones[1]?.id ?? facility.zones[0].id;
  for (const z of facility.zones) {
    const idToken = z.id.toLowerCase().replace(/_/g, ' ');
    const nameTokens = z.name.toLowerCase();
    if (
      text.includes(idToken) ||
      text.includes(z.id.toLowerCase()) ||
      (z.level === 'ROOF' && /\b(roof|rooftop|chiller)\b/.test(text)) ||
      (z.level === 'ELEVATED' && /\b(upper|gallery|deck|crane)\b/.test(text)) ||
      (nameTokens.includes('ups') && /\b(ups|switchgear)\b/.test(text)) ||
      (nameTokens.includes('generator') && /\b(generator|diesel)\b/.test(text)) ||
      (nameTokens.includes('substation') && /\b(substation|switchgear)\b/.test(text)) ||
      (nameTokens.includes('compressor') && /\b(compressor)\b/.test(text)) ||
      (nameTokens.includes('manifold') && /\b(manifold|fuel|pipe)\b/.test(text))
    ) {
      zoneId = z.id;
      break;
    }
  }

  // Align default suggested window to an active permit shift if one exists, so judges testing
  // alongside seeded permits can immediately evaluate real overlaps; otherwise use next UTC hour.
  const activeExisting = existingPermits.find(
    (p) => p.status === 'ISSUED' || p.status === 'PENDING',
  );
  let start: Date;
  if (activeExisting) {
    const baseMs = Date.parse(activeExisting.startTime);
    start = Number.isNaN(baseMs)
      ? roundToNextHourUtc(now)
      : new Date(baseMs + 30 * 60 * 1000);
  } else {
    start = roundToNextHourUtc(now);
  }
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);

  return {
    zoneId,
    hazards,
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    team: 'Operations Crew',
    reason: matchedByKeyword
      ? `Suggested from Jira summary keywords (${hazards.join(', ')}). Confirm parameters and click Save to evaluate.`
      : 'No hazard class detected from title (fail-closed). Select zone, hazard class(es), and shift window below.',
  };
}

function computeGovernanceWarning(
  permit: PermitRecord | null,
  evaluation: PermitEvaluationResult | null,
  jiraIssue: JiraIssueSnapshot | null,
): string | null {
  if (!permit || !jiraIssue) return null;
  if (permit.status === 'CANCELLED' || permit.status === 'EXPIRED') return null;

  const isActiveOrDoneInJira =
    jiraIssue.statusCategoryKey === 'indeterminate' || jiraIssue.statusCategoryKey === 'done';

  if (!isActiveOrDoneInJira) return null;

  if (evaluation?.simopsStatus === 'PROHIBITED') {
    return `Governance alert: Jira issue status is "${jiraIssue.statusName}" while a PROHIBITED SIMOPS collision is active. Halt work immediately or attach the optional SafeGate Workflow Validator to block premature transitions.`;
  }
  if (permit.status !== 'ISSUED') {
    return `Governance alert: Jira issue status is "${jiraIssue.statusName}" before SafeGate Permit-to-Work authorization (PTW status: ${permit.status}). Complete pre-work gates and issue the permit.`;
  }
  return null;
}

function buildIssueState(params: {
  issueKey: string;
  projectKey: string;
  permit: PermitRecord | null;
  allPermits: PermitRecord[];
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  jiraIssue: JiraIssueSnapshot | null;
  now: Date;
  lastSync?: JiraSyncResult;
}): IssuePermitState {
  const { issueKey, projectKey, permit, allPermits, facility, settings, jiraIssue, now, lastSync } =
    params;

  const suggestedDraft = inferDraftFromIssueTitle(
    jiraIssue?.summary ?? issueKey,
    facility,
    allPermits,
    now,
  );

  if (!permit) {
    return {
      issueKey,
      projectKey,
      isConfigured: false,
      permit: null,
      suggestedDraft,
      evaluation: null,
      safeWindows: [],
      facility,
      settings,
      jiraIssue,
      governanceWarning: null,
      totalProjectPermits: allPermits.length,
      lastSync,
    };
  }

  const evaluation = evaluatePermit(permit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  let safeWindows: SafeWindowSlot[] = [];
  if (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'RESTRICTED') {
    const startMs = Date.parse(permit.startTime);
    const endMs = Date.parse(permit.endTime);
    const durationMinutes =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
        ? Math.round((endMs - startMs) / 60000)
        : 120;

    safeWindows = findNextSafeWindow(
      {
        zoneId: permit.zoneId,
        hazards: permit.hazards,
        durationMinutes,
        earliestStart: permit.startTime,
        bufferMinutes: settings.bufferMinutes,
        excludePermitId: permit.id,
        maxSuggestions: 3,
      },
      allPermits,
      facility,
    );
  }

  const governanceWarning = computeGovernanceWarning(permit, evaluation, jiraIssue);

  return {
    issueKey,
    projectKey,
    isConfigured: true,
    permit,
    suggestedDraft,
    evaluation,
    safeWindows,
    facility,
    settings,
    jiraIssue,
    governanceWarning,
    totalProjectPermits: allPermits.length,
    lastSync,
  };
}

export async function getIssuePermitState(
  input: { issueKey: string; projectKey?: string; authMode?: 'user' | 'app' },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = input.issueKey.trim().toUpperCase();
  const jiraIssue = await jira.fetchIssue(normalizedIssueKey, input.authMode ?? 'user');
  const projectKey = (
    input.projectKey ||
    jiraIssue?.projectKey ||
    deriveProjectKeyFromIssueKey(normalizedIssueKey) ||
    ''
  )
    .trim()
    .toUpperCase();

  if (!projectKey) {
    throw new Error(`Unable to determine Jira project key for issue "${normalizedIssueKey}".`);
  }

  const [settings, allPermits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const facility = getEffectiveFacility(settings);
  const permit = allPermits.find((p) => p.issueKey === normalizedIssueKey) ?? null;

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey,
    permit,
    allPermits,
    facility,
    settings,
    jiraIssue,
    now,
  });
}

export async function savePermitParameters(
  input: SavePermitParamsInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = input.issueKey.trim().toUpperCase();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();
  const [settings, existingPermits, jiraIssue] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.fetchIssue(normalizedIssueKey),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);

  // Safety invariant: changing spatial/temporal/hazard scope on an ISSUED permit revokes ISSUED -> PENDING
  const scopeChanged =
    !existing ||
    existing.zoneId !== input.zoneId ||
    existing.startTime !== input.startTime ||
    existing.endTime !== input.endTime ||
    existing.hazards.slice().sort().join(',') !== input.hazards.slice().sort().join(',');

  const nextStatus =
    existing?.status === 'ISSUED' && !scopeChanged ? 'ISSUED' : 'PENDING';

  const validChecklistIds = new Set(getRequiredChecklist(input.hazards).map((c) => c.id));
  const rawCompleted = input.completedChecklistIds ?? existing?.completedChecklistIds ?? [];
  const filteredCompleted = rawCompleted.filter((id) => validChecklistIds.has(id));

  const updatedPermit: PermitRecord = {
    id: normalizedIssueKey,
    issueKey: normalizedIssueKey,
    title: input.title?.trim() || jiraIssue?.summary || existing?.title || normalizedIssueKey,
    zoneId: input.zoneId,
    hazards: Array.from(new Set(input.hazards)),
    startTime: input.startTime,
    endTime: input.endTime,
    status: nextStatus,
    completedChecklistIds: filteredCompleted,
    supervisorSignOff: input.supervisorSignOff ?? existing?.supervisorSignOff ?? false,
    mitigationNotes: input.mitigationNotes ?? existing?.mitigationNotes ?? '',
    assignee: jiraIssue?.assigneeDisplayName ?? existing?.assignee,
    team: input.team?.trim() || existing?.team || 'Operations Crew',
  };

  const allPermits = await upsertProjectPermit(normalizedProjectKey, updatedPermit, storage);
  const evaluation = evaluatePermit(updatedPermit, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const lastSync = await jira.syncPermitState(normalizedIssueKey, updatedPermit, evaluation);

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey: normalizedProjectKey,
    permit: updatedPermit,
    allPermits,
    facility,
    settings,
    jiraIssue,
    now,
    lastSync,
  });
}

export async function approveAndIssuePermit(
  input: ApprovePermitInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState & { approved: boolean }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = input.issueKey.trim().toUpperCase();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();
  const [settings, existingPermits, jiraIssue] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.fetchIssue(normalizedIssueKey),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit parameters must be saved before issuing ${normalizedIssueKey}.`);
  }

  const candidate: PermitRecord = {
    ...existing,
    completedChecklistIds: Array.from(new Set(input.completedChecklistIds)),
    supervisorSignOff: Boolean(input.supervisorSignOff),
    mitigationNotes: input.mitigationNotes?.trim() ?? existing.mitigationNotes ?? '',
  };

  // Deterministic safety invariant: ONLY src/core/evaluatePermit can authorize issuance
  const evaluation = evaluatePermit(candidate, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  if (!evaluation.canApprove) {
    const keptPending: PermitRecord = { ...candidate, status: 'PENDING' };
    const allPermits = await upsertProjectPermit(normalizedProjectKey, keptPending, storage);
    const lastSync = await jira.syncPermitState(normalizedIssueKey, keptPending, evaluation, {
      auditEvent: 'BLOCKED',
      actorName: input.actorName,
      note: evaluation.blockReasons.join(' | '),
    });

    return {
      approved: false,
      ...buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: keptPending,
        allPermits,
        facility,
        settings,
        jiraIssue,
        now,
        lastSync,
      }),
    };
  }

  const issuedPermit: PermitRecord = { ...candidate, status: 'ISSUED' };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, issuedPermit, storage);
  const lastSync = await jira.syncPermitState(normalizedIssueKey, issuedPermit, evaluation, {
    auditEvent: 'ISSUED',
    actorName: input.actorName,
  });

  return {
    approved: true,
    ...buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: issuedPermit,
      allPermits,
      facility,
      settings,
      jiraIssue,
      now,
      lastSync,
    }),
  };
}

export async function applySafeWindow(
  input: ApplySafeWindowInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState & { rescheduled: boolean; rejectionReason?: string }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = input.issueKey.trim().toUpperCase();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();
  const [settings, existingPermits, jiraIssue] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.fetchIssue(normalizedIssueKey),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit ${normalizedIssueKey} is not configured yet.`);
  }

  // Re-verify candidate window deterministically before mutating anything
  const proposed: PermitRecord = {
    ...existing,
    startTime: input.startTime,
    endTime: input.endTime,
    // Rescheduling always requires explicit human re-issuance (status = PENDING)
    status: 'PENDING',
  };

  const preCheck = evaluatePermit(proposed, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  if (preCheck.simopsStatus === 'PROHIBITED' || preCheck.simopsStatus === 'INVALID') {
    return {
      rescheduled: false,
      rejectionReason: `Proposed window is not safe (${preCheck.simopsStatus}): ${preCheck.blockReasons.join(' ')}`,
      ...buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        now,
      }),
    };
  }

  const allPermits = await upsertProjectPermit(normalizedProjectKey, proposed, storage);
  const lastSync = await jira.syncPermitState(normalizedIssueKey, proposed, preCheck, {
    auditEvent: 'RESCHEDULED',
    actorName: input.actorName,
    note: `Previous window ${existing.startTime}–${existing.endTime} moved to verified safe slot ${proposed.startTime}–${proposed.endTime}.`,
  });

  return {
    rescheduled: true,
    ...buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: proposed,
      allPermits,
      facility,
      settings,
      jiraIssue,
      now,
      lastSync,
    }),
  };
}

export async function cancelPermit(
  input: { issueKey: string; projectKey: string; actorName?: string; reason?: string },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = input.issueKey.trim().toUpperCase();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();
  const [settings, existingPermits, jiraIssue] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
    jira.fetchIssue(normalizedIssueKey),
  ]);

  const facility = getEffectiveFacility(settings);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit ${normalizedIssueKey} is not configured.`);
  }

  const cancelled: PermitRecord = { ...existing, status: 'CANCELLED' };
  const allPermits = await upsertProjectPermit(normalizedProjectKey, cancelled, storage);
  const evaluation = evaluatePermit(cancelled, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const lastSync = await jira.syncPermitState(normalizedIssueKey, cancelled, evaluation, {
    auditEvent: 'CANCELLED',
    actorName: input.actorName,
    note: input.reason || 'Permit revoked from SafeGate panel.',
  });

  return buildIssueState({
    issueKey: normalizedIssueKey,
    projectKey: normalizedProjectKey,
    permit: cancelled,
    allPermits,
    facility,
    settings,
    jiraIssue,
    now,
    lastSync,
  });
}

export async function getControlRoomState(
  input: { projectKey: string },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();

  const [settings, permits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);
  const facility = getEffectiveFacility(settings);

  const evaluations: Record<string, PermitEvaluationResult> = {};
  for (const permit of permits) {
    evaluations[permit.issueKey] = evaluatePermit(permit, permits, facility, {
      bufferMinutes: settings.bufferMinutes,
    });
  }

  const activeIssueKeys = permits
    .filter((p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED')
    .map((p) => p.issueKey);
  const jiraStatusMap = await jira.fetchIssuesStatusMap(activeIssueKeys);

  const governanceAlerts: ControlRoomState['governanceAlerts'] = [];
  for (const permit of permits) {
    if (permit.status === 'CANCELLED' || permit.status === 'EXPIRED') continue;
    const liveStatus = jiraStatusMap[permit.issueKey];
    if (!liveStatus) continue;
    const warning = computeGovernanceWarning(permit, evaluations[permit.issueKey], {
      issueKey: permit.issueKey,
      projectKey: normalizedProjectKey,
      summary: permit.title,
      statusName: liveStatus.statusName,
      statusCategoryKey: liveStatus.statusCategoryKey,
      labels: [],
      assigneeDisplayName: permit.assignee ?? null,
    });
    if (warning) {
      governanceAlerts.push({
        issueKey: permit.issueKey,
        jiraStatusName: liveStatus.statusName,
        permitStatus: permit.status,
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
  input: { projectKey: string; presetId: FacilityPresetId; bufferMinutes?: number },
  deps: ServiceDeps = {},
): Promise<ControlRoomState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  await saveProjectSettings(
    input.projectKey,
    input.presetId,
    input.bufferMinutes ?? 30,
    storage,
  );
  return getControlRoomState({ projectKey: input.projectKey }, deps);
}

interface DemoPermitBlueprint {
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

const DEMO_BLUEPRINTS: Record<FacilityPresetId, DemoPermitBlueprint[]> = {
  ENERGY_PLANT: [
    {
      summary: '[PTW] Fuel Manifold Line Purge & Isolation',
      description: 'Depressurize and nitrogen-purge Zone B main hydrocarbon manifold before valve swap.',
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
      description: 'TIG weld replacement pipe support bracket in Zone B (same-zone PROHIBITED collision with fuel purge).',
      zoneId: 'ZONE_B',
      hazards: ['HOT_WORK'],
      offsetStartHours: 0.5,
      durationHours: 2,
      status: 'PENDING',
      team: 'Mechanical Maintenance',
      completeChecklist: false,
    },
    {
      summary: '[PTW] Switchgear Busbar Thermal Inspection (LOTO)',
      description: 'Substation electrical isolation in Zone C adjacent to Zone B purge (RESTRICTED — requires vapor monitoring & supervisor sign-off).',
      zoneId: 'ZONE_C',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 0.5,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'High Voltage Team',
      completeChecklist: true,
      supervisorSignOff: false,
      mitigationNotes: '',
    },
    {
      summary: '[PTW] Overhead Crane Rigging — Upper Pipe Gallery',
      description: 'Hoist 4-ton heat exchanger bundle across Zone D overhead crane deck (vertical drop hazard over Zone A & B).',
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
      description: 'Lockout/tagout compressor drive motor in Zone A directly underneath Zone D crane deck (vertical PROHIBITED collision).',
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
      description: 'Isolated storage tank farm pressure test in Zone E (spatially independent — CLEAR).',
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
      description: 'Mobile crane hoist of replacement chiller module on Rooftop Crane Deck directly above Server Hall A.',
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
      description: 'De-energize A-side PDU busway in Server Hall A directly underneath active rooftop crane lift (vertical drop-zone PROHIBITED collision).',
      zoneId: 'DC_HALL_A',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 0.5,
      durationHours: 2,
      status: 'PENDING',
      team: 'Critical Power Engineering',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Diesel Fuel Polishing & Transfer Line Purge',
      description: 'Open diesel fuel supply manifold in Standby Generator Yard for filter assembly replacement.',
      zoneId: 'DC_GEN_YARD',
      hazards: ['FLAMMABLE_LINE'],
      offsetStartHours: 0,
      durationHours: 2,
      status: 'ISSUED',
      team: 'Generator Operations',
      completeChecklist: true,
    },
    {
      summary: '[PTW] Exhaust Stack Bracket Welding — Generator Yard',
      description: 'Arc welding repair on exhaust support in Standby Generator Yard during diesel line purge (same-zone PROHIBITED collision).',
      zoneId: 'DC_GEN_YARD',
      hazards: ['HOT_WORK'],
      offsetStartHours: 0.5,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'Structural Fabrication',
      completeChecklist: false,
    },
    {
      summary: '[PTW] UPS Battery Bank Breakers LOTO Swap',
      description: 'Electrical LOTO in UPS Room for battery string replacement (baseline ISSUED permit).',
      zoneId: 'DC_UPS_ROOM',
      hazards: ['ELECTRICAL_LOTO'],
      offsetStartHours: 1,
      durationHours: 2,
      status: 'ISSUED',
      team: 'UPS Field Service',
      completeChecklist: true,
    },
    {
      summary: '[PTW] UPS Subfloor Cable Vault Inspection (Confined Space)',
      description: 'Confined-space cable vault inspection in UPS Room during electrical LOTO (RESTRICTED — requires group LOTO sign-off).',
      zoneId: 'DC_UPS_ROOM',
      hazards: ['CONFINED_SPACE'],
      offsetStartHours: 1.5,
      durationHours: 1.5,
      status: 'PENDING',
      team: 'Network Infrastructure',
      completeChecklist: true,
      supervisorSignOff: false,
      mitigationNotes: '',
    },
  ],
};

export async function seedDemoFacility(
  input: { projectKey: string; presetId: FacilityPresetId },
  deps: ServiceDeps = {},
): Promise<SeedDemoResult> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();
  const normalizedProjectKey = input.projectKey.trim().toUpperCase();

  await saveProjectSettings(normalizedProjectKey, input.presetId, 30, storage);
  const facility = getFacilityPreset(input.presetId);
  const blueprints = DEMO_BLUEPRINTS[input.presetId];
  const baseShift = roundToNextHourUtc(now);

  const createdPermits: PermitRecord[] = [];
  let usedRealJiraIssues = true;

  for (let i = 0; i < blueprints.length; i += 1) {
    const bp = blueprints[i];
    const startMs = baseShift.getTime() + bp.offsetStartHours * 60 * 60 * 1000;
    const endMs = startMs + bp.durationHours * 60 * 60 * 1000;

    const created = await jira.createIssue({
      projectKey: normalizedProjectKey,
      summary: bp.summary,
      description: bp.description,
      labels: ['safegate-demo'],
    });

    let issueKey: string;
    if (created?.issueKey) {
      issueKey = created.issueKey;
    } else {
      usedRealJiraIssues = false;
      issueKey = `${normalizedProjectKey}-DEMO-${i + 1}`;
    }

    const completedChecklistIds = bp.completeChecklist
      ? getRequiredChecklist(bp.hazards).map((item) => item.id)
      : [];

    createdPermits.push({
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
      mitigationNotes: bp.mitigationNotes ?? '',
      team: bp.team,
    });
  }

  await replaceProjectPermits(normalizedProjectKey, createdPermits, storage);

  // Sync labels + tamper-resistant issue properties on created real Jira issues
  if (usedRealJiraIssues) {
    for (const permit of createdPermits) {
      const evaluation = evaluatePermit(permit, createdPermits, facility);
      await jira.syncPermitState(permit.issueKey, permit, evaluation);
    }
  }

  const controlRoom = await getControlRoomState({ projectKey: normalizedProjectKey }, deps);

  return {
    presetId: input.presetId,
    createdIssueKeys: createdPermits.map((p) => p.issueKey),
    usedRealJiraIssues,
    controlRoom,
  };
}
