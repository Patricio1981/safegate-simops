import { evaluatePermit, PermitRecord } from '../core';
import { getEffectiveFacility } from './facilityService';
import { getFourEyesActors, sanitizeActorAccountId } from './fourEyes';
import { boundedString } from './governance';
import { buildIssueState } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel } from './jiraSync';
import { assertIssueEditAccess } from './permissions';
import type { IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  appendConfigAuditEntry,
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

/**
 * F-08 (v3.9.0): the Shift Supervisor signs off on a RESTRICTED permit from their own Jira
 * session. The account comes from the Forge context (never from the request body), must differ
 * from the requester and every scope editor, and the mitigation notes must already be written,
 * because the sign-off covers them. The issuer is checked at issue time.
 *
 * Who counts as a Shift Supervisor is the customer's decision (Jira roles, site rules):
 * SafeGate enforces that a second, authenticated person signs and records who it was.
 */
export async function signOffAsSupervisor(
  input: {
    issueKey: string;
    projectKey: string;
    actorAccountId?: string;
    /** The mitigation controls as the supervisor sees them in the panel; stored with the sign-off. */
    mitigationNotes?: string;
  },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const issueKey = boundedString(input.issueKey, 64).toUpperCase();
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  const actorId = sanitizeActorAccountId(input.actorAccountId);
  if (!actorId) {
    throw new Error('Sign-off needs a signed-in Jira user.');
  }
  const jiraIssue = await assertIssueEditAccess(jira, issueKey, projectKey, 'sign off as Shift Supervisor');

  const [settings, permits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const existing = permits.find((p) => p.issueKey === issueKey);
  if (!existing) {
    throw new Error(`Permit ${issueKey} is not configured.`);
  }
  if (existing.status !== 'PENDING') {
    throw new Error(
      `A Shift Supervisor signs off before the permit is issued (current status: ${existing.status}).`,
    );
  }
  const mitigationNotes =
    input.mitigationNotes !== undefined
      ? boundedString(input.mitigationNotes, 2000)
      : (existing.mitigationNotes ?? '');
  if (mitigationNotes.trim().length === 0) {
    throw new Error('Write the mitigation controls first: the sign-off covers them.');
  }

  const { blockedIds } = getFourEyesActors(existing);
  let selfOverride = false;
  if (blockedIds.has(actorId)) {
    const overrideOn = Boolean(settings.allowSingleUserAdminOverride);
    const isAdmin = overrideOn
      ? await jira.checkProjectPermission(projectKey, 'ADMINISTER_PROJECTS')
      : false;
    if (!(overrideOn && isAdmin)) {
      throw new Error(
        'The Shift Supervisor must be a different Jira user from the requester and anyone who edited the permit scope.',
      );
    }
    selfOverride = true;
  }

  const displayName = await resolveActorDisplayLabel({ actorAccountId: actorId, jira, jiraIssue });
  const updated: PermitRecord = {
    ...existing,
    mitigationNotes,
    supervisorSignOff: true,
    supervisorAccountId: actorId,
    supervisorName: displayName,
    supervisorSignedAt: now.toISOString(),
    supervisorSelfOverride: selfOverride || undefined,
  };
  const allPermits = await upsertProjectPermit(projectKey, updated, storage);
  const facility = await getEffectiveFacility(settings, storage);

  if (selfOverride) {
    await appendConfigAuditEntry(
      projectKey,
      {
        timestamp: now.toISOString(),
        actorAccountId: actorId,
        actorDisplayName: displayName,
        eventType: 'SELF_APPROVAL_OVERRIDE_USED',
        previousPresetId: settings.presetId,
        nextPresetId: settings.presetId,
        previousBufferMinutes: settings.bufferMinutes,
        nextBufferMinutes: settings.bufferMinutes,
        overrideReason: `Single-user admin override used to sign off ${issueKey} as Shift Supervisor (the supervisor is also the requester or a scope editor).`,
      },
      storage,
    );
  }

  const evaluation = evaluatePermit(updated, allPermits, facility, {
    bufferMinutes: settings.bufferMinutes,
  });
  const lastSync = await jira.syncPermitState(issueKey, updated, evaluation, {
    auditEvent: 'SUPERVISOR_SIGN_OFF',
    actorName: displayName,
    note: `Shift Supervisor sign-off for RESTRICTED SIMOPS controls: ${boundedString(updated.mitigationNotes, 300)}${selfOverride ? ' (single-user admin override)' : ''}`,
  });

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
    actorAccountId: actorId,
    now,
    lastSync,
  });
}
