import { PermitRecord } from '../core';
import { getEffectiveFacility } from './facilityService';
import { boundedString } from './governance';
import { getFourEyesActors, sanitizeActorAccountId } from './fourEyes';
import { buildIssueState } from './issueState';
import { forgeJiraSyncAdapter, resolveActorDisplayLabel, UNRESOLVED_ACTOR_LABEL } from './jiraSync';
import { assertIssueEditAccess } from './permissions';
import type { IssuePermitState, ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  upsertProjectPermit,
} from './storage';

/** Atlassian account ids: letters, digits, ':' '-' '_' (e.g. 5b10ac8d82e05b22cc7d4ef5, 712020:uuid). */
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * ADF comment that @mentions the chosen Issuing Authority. Jira sends its own mention
 * notification (email / bell), so SafeGate needs no scheduler or mail integration (T23).
 * The only accountId in the body is inside the mention node, which Jira renders as a name.
 */
export function buildIssuingAuthorityComment(params: {
  issuingAuthorityAccountId: string;
  requestedByDisplayName: string;
  zoneLabel: string;
  startTime: string;
  endTime: string;
}): Record<string, unknown> {
  const date = params.startTime.slice(0, 10);
  return {
    version: 1,
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: params.issuingAuthorityAccountId } },
          {
            type: 'text',
            text: ' this permit is waiting for an independent Issuing Authority (Four-Eyes). Please review it in the SafeGate SIMOPS panel on this issue and, if it is safe, use ',
          },
          { type: 'text', text: 'Approve & Issue Permit', marks: [{ type: 'strong' }] },
          { type: 'text', text: '.' },
        ],
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `Requested by ${params.requestedByDisplayName}. Zone: ${params.zoneLabel}. Window: ${date} ${hhmm(params.startTime)}–${hhmm(params.endTime)} UTC.`,
          },
        ],
      },
    ],
  };
}

/**
 * Four-Eyes hand-off: asks a named second Jira user to review and issue a PENDING permit by
 * posting a comment that mentions them. The requester and every scope editor are refused,
 * because they could not issue the permit anyway.
 */
export async function notifyIssuingAuthority(
  input: {
    issueKey: string;
    projectKey: string;
    actorAccountId?: string;
    issuingAuthorityAccountId: string;
  },
  deps: ServiceDeps = {},
): Promise<IssuePermitState> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const now = deps.now ? deps.now() : new Date();

  const issueKey = boundedString(input.issueKey, 64).toUpperCase();
  const projectKey = boundedString(input.projectKey, 32).toUpperCase();
  const target = (input.issuingAuthorityAccountId ?? '').trim();
  if (!ACCOUNT_ID_PATTERN.test(target)) {
    throw new Error('Pick a Jira user to notify as Issuing Authority.');
  }

  const jiraIssue = await assertIssueEditAccess(jira, issueKey, projectKey, 'notify an Issuing Authority');
  const [settings, permits] = await Promise.all([
    getProjectSettings(projectKey, storage),
    listProjectPermits(projectKey, storage),
  ]);
  const existing = permits.find((p) => p.issueKey === issueKey);
  if (!existing) {
    throw new Error(`Save the permit scope for ${issueKey} before notifying an Issuing Authority.`);
  }
  if (existing.status !== 'PENDING') {
    throw new Error(
      `Only PENDING permits wait for an Issuing Authority (current: ${existing.status}).`,
    );
  }

  const actor = sanitizeActorAccountId(input.actorAccountId);
  if (actor && actor === target) {
    throw new Error('Pick a different Jira user: under Four-Eyes you cannot issue a permit you asked for.');
  }
  const { blockedIds } = getFourEyesActors(existing);
  if (blockedIds.has(target)) {
    throw new Error(
      'That user requested or edited this permit scope, so under Four-Eyes they cannot issue it. Pick an independent Issuing Authority.',
    );
  }

  if (jira.userCanBrowseIssue) {
    const canBrowse = await jira.userCanBrowseIssue(issueKey, target);
    if (canBrowse === false) {
      throw new Error(
        `That user cannot open ${issueKey} in Jira, so they would not see the notice. Pick someone with access to project ${projectKey}.`,
      );
    }
  }

  const facility = await getEffectiveFacility(settings, storage);
  const zone = facility.zones.find((z) => z.id === existing.zoneId);
  const requestedByDisplayName = await resolveActorDisplayLabel({
    actorAccountId: input.actorAccountId,
    jira,
    jiraIssue,
  });

  if (!jira.postIssueComment) {
    throw new Error('Jira comments are not available, so no notice was sent.');
  }
  const res = await jira.postIssueComment(
    issueKey,
    buildIssuingAuthorityComment({
      issuingAuthorityAccountId: target,
      requestedByDisplayName: requestedByDisplayName ?? UNRESOLVED_ACTOR_LABEL,
      zoneLabel: zone ? `${zone.name} (${zone.id})` : existing.zoneId,
      startTime: existing.startTime,
      endTime: existing.endTime,
    }),
  );
  if (!res.ok) {
    throw new Error(
      `Jira did not accept the comment (HTTP ${res.status}), so no notice was sent. Check that you can add comments to ${issueKey}.`,
    );
  }

  const updated: PermitRecord = {
    ...existing,
    issuingAuthorityRequest: {
      accountId: target,
      requestedAt: now.toISOString(),
      requestedByDisplayName: requestedByDisplayName ?? undefined,
    },
  };
  const allPermits = await upsertProjectPermit(projectKey, updated, storage);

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
