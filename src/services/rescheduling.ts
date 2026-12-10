import { evaluatePermit, isPermitEffectivelyExpired, PermitRecord } from '../core';
import { getEffectiveFacility } from './facilityService';
import { sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { buildIssueState, resyncAffectedNeighbors } from './issueState';
import { forgeJiraSyncAdapter, formatCommentWindow, resolveActorDisplayLabel } from './jiraSync';
import { assertScopeChangeAllowed } from './failSafe';
import { isWorkActiveInJira } from './jiraStatus';
import { assertIssueEditAccess } from './permissions';
import { ApplySafeWindowInput, IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

export async function applySafeWindow(
  input: ApplySafeWindowInput,
  deps: ServiceDeps = {},
): Promise<IssuePermitState & { rescheduled: boolean; rejectionReason?: string }> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const normalizedIssueKey = boundedString(input.issueKey, 64).toUpperCase();
  const normalizedProjectKey = boundedString(input.projectKey, 32).toUpperCase();
  const jiraIssue = await assertIssueEditAccess(
    jira,
    normalizedIssueKey,
    normalizedProjectKey,
    'reschedule a permit',
  );

  const [settings, existingPermits] = await Promise.all([
    getProjectSettings(normalizedProjectKey, storage),
    listProjectPermits(normalizedProjectKey, storage),
  ]);

  const facility = await getEffectiveFacility(settings, storage);
  const existing = existingPermits.find((p) => p.issueKey === normalizedIssueKey);
  if (!existing) {
    throw new Error(`Permit ${normalizedIssueKey} is not configured yet.`);
  }

  if (existing.status === 'CANCELLED') {
    return {
      rescheduled: false,
      rejectionReason:
        'Cancelled permits cannot be rescheduled. Reopen the permit explicitly via Save Permit Parameters before selecting a new window.',
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        storage,
        actorAccountId: input.actorAccountId,
        now,
      })),
    };
  }

  // E2E 7 Dec (E11): a second Apply of the window the permit already has (double click) is a
  // no-op: no new reset, no second "Permit Rescheduled" comment.
  if (
    existing.status !== 'ISSUED' &&
    existing.startTime === boundedString(input.startTime, 64) &&
    existing.endTime === boundedString(input.endTime, 64)
  ) {
    return {
      rescheduled: true,
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        storage,
        actorAccountId: input.actorAccountId,
        now,
      })),
    };
  }

  const startedWidening = assertScopeChangeAllowed(
    existing,
    now.getTime(),
    isWorkActiveInJira(jiraIssue),
    {
      zoneId: existing.zoneId,
      hazards: existing.hazards,
      startTime: boundedString(input.startTime, 64),
      endTime: boundedString(input.endTime, 64),
    },
  ).started;

  const rescheduleActorId = sanitizeActorAccountId(input.actorAccountId);
  const resolvedActor = await resolveActorDisplayLabel({
    actorAccountId: rescheduleActorId,
    explicitActorName: input.actorName,
    jira,
    jiraIssue,
  });

  const rescheduleEditorSet = new Set<string>(existing.scopeEditorAccountIds ?? []);
  if (existing.lastScopeEditedByAccountId) {
    rescheduleEditorSet.add(existing.lastScopeEditedByAccountId);
  }
  if (rescheduleActorId) {
    rescheduleEditorSet.add(rescheduleActorId);
  }

  // Re-verify candidate window deterministically before mutating anything;
  // rescheduling changes permit temporal scope, resets physical pre-work verifications & supervisor
  // sign-off (HSG250), and records the rescheduling user as last scope editor for Four-Eyes.
  const proposed: PermitRecord = {
    ...existing,
    startTime: boundedString(input.startTime, 64),
    endTime: boundedString(input.endTime, 64),
    status: 'PENDING',
    completedChecklistIds: [],
    supervisorSignOff: false,
    supervisorName: undefined,
    supervisorAccountId: undefined,
    supervisorSignedAt: undefined,
    supervisorSelfOverride: undefined,
    issuedBy: undefined,
    mitigationNotes: '',
    lastScopeEditedByAccountId: rescheduleActorId || existing.lastScopeEditedByAccountId,
    lastScopeEditedByDisplayName: rescheduleActorId
      ? resolvedActor
      : existing.lastScopeEditedByDisplayName,
    scopeEditorAccountIds: Array.from(rescheduleEditorSet),
    // Allowed only before any work started: the new window is a new request (no hold, no tail).
    revokedAt: startedWidening
      ? existing.status === 'ISSUED'
        ? now.toISOString()
        : existing.revokedAt
      : undefined,
    workStartedAt: startedWidening
      ? (existing.workStartedAt ??
        (existing.status === 'ISSUED' && isWorkActiveInJira(jiraIssue)
          ? now.toISOString()
          : undefined))
      : undefined,
    lastSavedAt: undefined,
    lastSaveResetNotice: undefined,
  };

  const preCheck = evaluatePermit(proposed, existingPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });

  const isExpiredWindow = isPermitEffectivelyExpired(proposed, now.getTime());
  const blockedByRestrictedPolicy =
    Boolean(input.requireClearOnly) && preCheck.simopsStatus === 'RESTRICTED';
  if (
    preCheck.simopsStatus === 'PROHIBITED' ||
    preCheck.simopsStatus === 'INVALID' ||
    blockedByRestrictedPolicy ||
    isExpiredWindow
  ) {
    const expiryReason = isExpiredWindow
      ? 'The proposed shift window has already ended. Choose a future window.'
      : '';
    const restrictedReason = blockedByRestrictedPolicy
      ? 'Only verified conflict-free (CLEAR) slots are allowed under this policy; RESTRICTED slots must be reviewed and applied in the Jira SafeGate panel.'
      : '';
    const combinedReasons = [expiryReason, restrictedReason, ...preCheck.blockReasons]
      .filter(Boolean)
      .join(' ');
    return {
      rescheduled: false,
      rejectionReason: `Proposed window is not safe (${isExpiredWindow ? 'EXPIRED' : preCheck.simopsStatus}): ${combinedReasons}`,
      ...(await buildIssueState({
        issueKey: normalizedIssueKey,
        projectKey: normalizedProjectKey,
        permit: existing,
        allPermits: existingPermits,
        facility,
        settings,
        jiraIssue,
        jira,
        storage,
        actorAccountId: input.actorAccountId,
        now,
      })),
    };
  }

  const allPermits = await upsertProjectPermit(normalizedProjectKey, proposed, storage);
  const slotStatusLabel =
    preCheck.simopsStatus === 'RESTRICTED'
      ? 'RESTRICTED slot (requires mitigation controls, checklist re-verification & Shift Supervisor sign-off in Jira)'
      : 'verified conflict-free (CLEAR) slot (physical pre-work checklist re-verification required)';
  const zoneName = facility.zones.find((z) => z.id === proposed.zoneId)?.name;
  const [lastSync] = await Promise.all([
    jira.syncPermitState(normalizedIssueKey, proposed, preCheck, {
      auditEvent: 'RESCHEDULED',
      actorName: resolvedActor,
      nowMs: now.getTime(),
      zoneName,
      note: `Previous window ${formatCommentWindow(existing.startTime, existing.endTime)} moved to ${slotStatusLabel}: ${formatCommentWindow(proposed.startTime, proposed.endTime)}.`,
    }),
    resyncAffectedNeighbors(
      normalizedIssueKey,
      existingPermits,
      allPermits,
      facility,
      settings.bufferMinutes,
      jira,
    ),
  ]);

  return {
    rescheduled: true,
    ...(await buildIssueState({
      issueKey: normalizedIssueKey,
      projectKey: normalizedProjectKey,
      permit: proposed,
      allPermits,
      facility,
      settings,
      jiraIssue,
      jira,
      storage,
      actorAccountId: input.actorAccountId,
      now,
      lastSync,
    })),
  };
}
