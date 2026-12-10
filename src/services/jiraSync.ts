import api, { route } from '@forge/api';
import {
  isPermitEffectivelyExpired,
  latestGasReading,
  PermitEvaluationResult,
  PermitRecord,
} from '../core';
import { isWorkActiveInJira } from './jiraStatus';

export { isPermitEffectivelyExpired };

export const SAFEGATE_MANAGED_LABELS = [
  'simops-blocked',
  'simops-restricted',
  'simops-clear',
  'simops-invalidated',
  'ptw-issued',
  'ptw-pending',
  'ptw-cancelled',
  'ptw-expired',
] as const;

export const SAFEGATE_ISSUE_PROPERTY_KEY = 'safegate.simops';

export interface JiraIssueSnapshot {
  issueKey: string;
  projectKey: string;
  summary: string;
  statusName: string;
  statusCategoryKey: string;
  labels: string[];
  assigneeDisplayName: string | null;
  assigneeAccountId?: string | null;
  reporterDisplayName?: string | null;
  reporterAccountId?: string | null;
}

export interface JiraSyncOptions {
  auditEvent?:
    | 'ISSUED'
    | 'BLOCKED'
    | 'RESCHEDULED'
    | 'CANCELLED'
    | 'REVOKED'
    | 'CLOSED'
    | 'SUPERVISOR_SIGN_OFF';
  actorName?: string;
  note?: string;
  isInProgressInJira?: boolean;
  zoneName?: string;
  /** Clock used for the expiry decision (labels, issue property). Defaults to the wall clock. */
  nowMs?: number;
}

export interface JiraSyncResult {
  synced: boolean;
  /** False when the label update was refused (for example the user cannot edit the issue). */
  labelsSynced?: boolean;
  labelsApplied: string[];
  propertySynced: boolean;
  commentPosted: boolean;
  warning?: string;
}

export interface CreateJiraIssueInput {
  projectKey: string;
  summary: string;
  description: string;
  labels: string[];
  issueTypeId?: string | null;
}

/** Managed labels for an issue that is idle in Jira, and for one whose work is in progress. */
export interface DesiredLabelsByJiraState {
  idle: string[];
  inProgress: string[];
}

export type JiraProjectPermission = 'BROWSE_PROJECTS' | 'EDIT_ISSUES' | 'ADMINISTER_PROJECTS';

export interface JiraSyncAdapter {
  checkProjectPermission(
    projectKey: string,
    permission: JiraProjectPermission,
  ): Promise<boolean>;
  checkIssuePermission?(
    issueKey: string,
    permission: JiraProjectPermission,
  ): Promise<boolean>;
  fetchCurrentUserDisplayName?(): Promise<string | null>;
  /** Display name of a specific Jira user (GET /rest/api/3/user?accountId=). */
  fetchUserDisplayName?(accountId: string): Promise<string | null>;
  fetchIssue(issueKey: string): Promise<JiraIssueSnapshot | null>;
  fetchIssuesStatusMap(
    issueKeys: string[],
  ): Promise<Record<string, { statusName: string; statusCategoryKey: string }>>;
  fetchIssuesVisibilityAndStatus?(issueKeys: string[]): Promise<{
    statusMap: Record<string, { statusName: string; statusCategoryKey: string }>;
    visibleKeys: Set<string>;
  }>;
  syncPermitState(
    issueKey: string,
    permit: PermitRecord,
    evaluation: PermitEvaluationResult,
    options?: JiraSyncOptions,
  ): Promise<JiraSyncResult>;
  resolveDefaultIssueTypeId(projectKey: string): Promise<string | null>;
  createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null>;
  /** Posts an ADF comment as the current user (mentions trigger Jira's own notification). */
  postIssueComment?(issueKey: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number }>;
  /** Whether a given user can open the issue; null when Jira cannot tell us. */
  userCanBrowseIssue?(issueKey: string, accountId: string): Promise<boolean | null>;
  /**
   * Scheduled label reconciliation (F-12): runs as the app (no user in a scheduled trigger),
   * reads the issue labels and writes only when the SafeGate-managed set differs.
   */
  reconcileManagedLabels?(
    issueKey: string,
    desired: DesiredLabelsByJiraState,
  ): Promise<'updated' | 'unchanged' | 'failed'>;
}

/** The SafeGate-managed labels among `labels`, sorted (other labels are never touched). */
export function managedLabelsOf(labels: readonly string[]): string[] {
  const managed = new Set<string>(SAFEGATE_MANAGED_LABELS);
  return labels.filter((l) => managed.has(l)).sort();
}

/** True when the issue's managed labels already equal the desired set. */
export function managedLabelsMatch(current: readonly string[], desired: readonly string[]): boolean {
  return managedLabelsOf(current).join(',') === managedLabelsOf(desired).join(',');
}

function buildLabelOps(desiredLabels: string[]): Array<{ add?: string; remove?: string }> {
  const ops: Array<{ add?: string; remove?: string }> = [];
  for (const managed of SAFEGATE_MANAGED_LABELS) {
    if (!desiredLabels.includes(managed)) ops.push({ remove: managed });
  }
  for (const desired of desiredLabels) ops.push({ add: desired });
  return ops;
}

/** Shown when no display name can be resolved. Never contains the raw Jira accountId. */
export const UNRESOLVED_ACTOR_LABEL = 'Jira user (name not available)';

/**
 * Resolves a human-readable actor label for the given accountId: the named-user lookup first,
 * then `/myself` (the resolver caller), then the issue reporter/assignee. The raw Jira
 * `accountId` is never returned, so it never reaches comments or UI labels.
 */
export async function resolveActorDisplayLabel(params: {
  actorAccountId?: string;
  explicitActorName?: string;
  jira: JiraSyncAdapter;
  jiraIssue?: JiraIssueSnapshot | null;
}): Promise<string | undefined> {
  const explicit = params.explicitActorName?.trim();
  const accountId = params.actorAccountId?.trim();
  if (explicit && !explicit.startsWith('Jira Account ')) {
    return explicit;
  }
  if (!accountId) {
    return undefined;
  }

  let displayName: string | null = null;
  if (params.jira.fetchUserDisplayName) {
    try {
      displayName = (await params.jira.fetchUserDisplayName(accountId))?.trim() || null;
    } catch {
      displayName = null;
    }
  }
  if (!displayName && params.jira.fetchCurrentUserDisplayName) {
    try {
      displayName = (await params.jira.fetchCurrentUserDisplayName())?.trim() || null;
    } catch {
      displayName = null;
    }
  }
  if (!displayName && params.jiraIssue) {
    if (params.jiraIssue.reporterAccountId === accountId && params.jiraIssue.reporterDisplayName) {
      displayName = params.jiraIssue.reporterDisplayName.trim();
    } else if (
      params.jiraIssue.assigneeAccountId === accountId &&
      params.jiraIssue.assigneeDisplayName
    ) {
      displayName = params.jiraIssue.assigneeDisplayName.trim();
    }
  }

  return displayName || UNRESOLVED_ACTOR_LABEL;
}

export function computeDesiredLabels(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult,
  nowMs: number = Date.now(),
  options: { isInProgressInJira?: boolean } = {},
): string[] {
  const labels: string[] = [];
  const effectivelyExpired = isPermitEffectivelyExpired(permit, nowMs);
  const isInvalidatedWhileActive =
    Boolean(options.isInProgressInJira) &&
    (permit.status !== 'ISSUED' ||
      effectivelyExpired ||
      evaluation.simopsStatus === 'PROHIBITED' ||
      evaluation.simopsStatus === 'INVALID');

  if (permit.status === 'CANCELLED') {
    labels.push('ptw-cancelled');
    if (isInvalidatedWhileActive) labels.push('simops-invalidated');
    return labels;
  }

  if (effectivelyExpired) {
    labels.push('ptw-expired');
    if (isInvalidatedWhileActive) labels.push('simops-invalidated');
    return labels;
  }

  if (evaluation.simopsStatus === 'PROHIBITED' || evaluation.simopsStatus === 'INVALID') {
    labels.push('simops-blocked');
  } else if (evaluation.simopsStatus === 'RESTRICTED') {
    labels.push('simops-restricted');
  } else {
    labels.push('simops-clear');
  }

  if (permit.status === 'ISSUED') {
    labels.push('ptw-issued');
  } else {
    labels.push('ptw-pending');
  }

  if (isInvalidatedWhileActive) {
    labels.push('simops-invalidated');
  }

  return labels;
}

/** Human-readable UTC window for Jira comments, e.g. "2026-12-07 20:30–22:30 UTC" (E17). */
export function formatCommentWindow(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${startIso} to ${endIso}`;
  }
  const startDay = start.toISOString().slice(0, 10);
  const endDay = end.toISOString().slice(0, 10);
  const startHm = start.toISOString().slice(11, 16);
  const endHm = end.toISOString().slice(11, 16);
  return startDay === endDay
    ? `${startDay} ${startHm}–${endHm} UTC`
    : `${startDay} ${startHm} UTC to ${endDay} ${endHm} UTC`;
}

export function buildAuditAdfComment(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult,
  options: JiraSyncOptions,
) {
  const event = options.auditEvent ?? 'ISSUED';
  const heading =
    event === 'ISSUED'
      ? `SafeGate SIMOPS — Permit ISSUED (${evaluation.simopsStatus})`
      : event === 'RESCHEDULED'
        ? `SafeGate SIMOPS — Permit Rescheduled to Verified Safe Window`
        : event === 'CLOSED'
          ? `SafeGate SIMOPS — Permit CLOSED (work completed, area handed back)`
          : event === 'SUPERVISOR_SIGN_OFF'
          ? `SafeGate SIMOPS — Shift Supervisor signed off (RESTRICTED controls)`
          : event === 'CANCELLED'
          ? `SafeGate SIMOPS — Permit Cancelled / Revoked`
          : event === 'REVOKED'
            ? `SafeGate SIMOPS — Permit REVOKED to PENDING (${evaluation.decision})`
            : `SafeGate SIMOPS — Permit Issuance BLOCKED (${evaluation.decision})`;

  const zoneLabel = options.zoneName ? `${options.zoneName} (${permit.zoneId})` : permit.zoneId;
  const lines = [
    `Zone: ${zoneLabel} | Hazards: ${permit.hazards.join(', ')}`,
    `Window (UTC): ${formatCommentWindow(permit.startTime, permit.endTime)} (buffer: ${evaluation.bufferMinutesApplied} min)`,
    `Deterministic Verdict: ${evaluation.decision} (SIMOPS: ${evaluation.simopsStatus})`,
  ];

  const hasRequester = Boolean(
    permit.requestedByDisplayName || permit.requestedByAccountId || permit.requestedBy,
  );
  if (hasRequester) {
    lines.push(`Permit Requester: ${permit.requestedByDisplayName || UNRESOLVED_ACTOR_LABEL}`);
  }
  const editorId = permit.lastScopeEditedByAccountId;
  const requesterId = permit.requestedByAccountId || permit.requestedBy;
  if (editorId && editorId !== requesterId) {
    lines.push(
      `Last Scope Editor: ${permit.lastScopeEditedByDisplayName || UNRESOLVED_ACTOR_LABEL}`,
    );
  }
  // A reschedule is not an issuing-authority act: name the person who changed the window (E17).
  if (event === 'RESCHEDULED') {
    if (options.actorName) lines.push(`Rescheduled by: ${options.actorName}`);
  } else if (event === 'SUPERVISOR_SIGN_OFF') {
    // The supervisor line below names the person; no issuing-authority line for a sign-off.
  } else {
    const actorLabel = options.actorName || permit.issuedBy;
    if (actorLabel) {
      lines.push(`Recorded by (Issuing / Acting Authority): ${actorLabel}`);
    }
  }
  if (evaluation.simopsStatus === 'RESTRICTED' || permit.supervisorName) {
    lines.push(
      `Authorizing Shift Supervisor: ${
        permit.supervisorAccountId && permit.supervisorSignOff
          ? `${permit.supervisorName || UNRESOLVED_ACTOR_LABEL} (signed off in Jira${permit.supervisorSignedAt ? ` at ${permit.supervisorSignedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}${permit.supervisorSelfOverride ? ', single-user admin override' : ''})`
          : 'Pending (not signed off in Jira)'
      }`,
    );
  }
  const checklistLabelById = new Map(
    evaluation.requiredChecklist.map((item) => [item.id, item.label]),
  );
  const completedLabels = permit.completedChecklistIds.map(
    (id) => checklistLabelById.get(id) ?? id,
  );
  lines.push(
    `Verified Pre-Work Checklist (${permit.completedChecklistIds.length}/${evaluation.requiredChecklist.length}): ${
      completedLabels.length > 0 ? completedLabels.join('; ') : 'None'
    }`,
  );
  if (permit.mitigationNotes && evaluation.simopsStatus === 'RESTRICTED') {
    lines.push(`Mitigation Controls: ${permit.mitigationNotes}`);
  }
  if (permit.isolationReference) {
    lines.push(`Isolation / LOTO reference: ${permit.isolationReference}`);
  }
  const latestReading = latestGasReading(permit);
  if (latestReading && (event === 'ISSUED' || event === 'BLOCKED' || event === 'CLOSED')) {
    lines.push(
      `Latest atmospheric test (${latestReading.takenAt.slice(0, 16).replace('T', ' ')} UTC, tester ${latestReading.testerName}, detector ${latestReading.detectorId}): O2 ${latestReading.o2Pct} %, LEL ${latestReading.lelPct} %, H2S ${latestReading.h2sPpm} ppm, CO ${latestReading.coPpm} ppm`,
    );
  }
  if (options.note) {
    lines.push(`Notes: ${options.note}`);
  }
  if (evaluation.conflicts.length > 0) {
    lines.push(
      `Conflicts: ${evaluation.conflicts
        .map((c) => `${c.conflictingIssueKey} [${c.severity} / ${c.relation}] — ${c.reason}`)
        .join('; ')}`,
    );
  }
  lines.push(
    'Decision-support SIMOPS audit log. Always verify physical LOTO, isolation, and gas-testing requirements on site.',
  );

  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: heading, marks: [{ type: 'strong' }] }],
      },
      ...lines.map((line) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: line }],
      })),
    ],
  };
}

function buildPlainTextAdf(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

export interface JiraCreateMetaIssueType {
  id: string;
  name: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

/**
 * Locale-independent issue-type selection (M): prefer standard work-item level
 * (hierarchyLevel === 0, non-subtask) so non-English Jira sites (e.g. "Tarea") never
 * fall back to Epic (hierarchyLevel === 1) or sub-tasks.
 */
export function selectDefaultIssueTypeId(types: JiraCreateMetaIssueType[]): string | null {
  const standardLevel = types.filter(
    (t) => !t.subtask && (t.hierarchyLevel === undefined ? true : t.hierarchyLevel === 0),
  );
  const pool = standardLevel.length > 0 ? standardLevel : types.filter((t) => !t.subtask);
  const preferred =
    pool.find((t) => /^(task|tarea|tâche|aufgabe)$/i.test(t.name.trim())) ?? pool[0];
  return preferred?.id ?? null;
}

export async function fetchIssuesVisibilityWithRequester(
  issueKeys: string[],
  fetchChunk: (
    chunkKeys: string[],
  ) => Promise<
    Array<{
      key?: string;
      fields?: { status?: { name?: string; statusCategory?: { key?: string } } };
    }>
  >,
): Promise<{
  statusMap: Record<string, { statusName: string; statusCategoryKey: string }>;
  visibleKeys: Set<string>;
}> {
  const validKeys = Array.from(
    new Set(
      issueKeys
        .map((k) => k.trim().toUpperCase())
        .filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k)),
    ),
  );
  const statusMap: Record<string, { statusName: string; statusCategoryKey: string }> = {};
  const visibleKeys = new Set<string>();
  if (validKeys.length === 0) {
    return { statusMap, visibleKeys };
  }

  const chunkSize = 100;
  for (let i = 0; i < validKeys.length; i += chunkSize) {
    const chunk = validKeys.slice(i, i + chunkSize);
    try {
      const issues = await fetchChunk(chunk);
      for (const issue of issues) {
        if (!issue.key) continue;
        const upper = issue.key.toUpperCase();
        visibleKeys.add(upper);
        statusMap[upper] = {
          statusName: issue.fields?.status?.name ?? 'Unknown',
          statusCategoryKey: issue.fields?.status?.statusCategory?.key ?? 'new',
        };
      }
    } catch {
      // Fail-closed for visibility on transient chunk failure; continue remaining chunks
    }
  }

  return { statusMap, visibleKeys };
}

export const forgeJiraSyncAdapter: JiraSyncAdapter = {
  async checkProjectPermission(
    projectKey: string,
    permission: JiraProjectPermission,
  ): Promise<boolean> {
    const normalized = projectKey.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*$/.test(normalized)) {
      return false;
    }

    try {
      const response = await api
        .asUser()
        .requestJira(
          route`/rest/api/3/mypermissions?projectKey=${normalized}&permissions=${permission}`,
          { headers: { Accept: 'application/json' } },
        );
      if (!response.ok) {
        return false;
      }

      const data = (await response.json()) as {
        permissions?: Record<string, { havePermission?: boolean }>;
      };
      return Boolean(data.permissions?.[permission]?.havePermission);
    } catch {
      return false;
    }
  },

  async checkIssuePermission(
    issueKey: string,
    permission: JiraProjectPermission,
  ): Promise<boolean> {
    const normalized = issueKey.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(normalized)) {
      return false;
    }

    try {
      const response = await api
        .asUser()
        .requestJira(
          route`/rest/api/3/mypermissions?issueKey=${normalized}&permissions=${permission}`,
          { headers: { Accept: 'application/json' } },
        );
      if (!response.ok) {
        return false;
      }

      const data = (await response.json()) as {
        permissions?: Record<string, { havePermission?: boolean }>;
      };
      return Boolean(data.permissions?.[permission]?.havePermission);
    } catch {
      return false;
    }
  },

  async fetchUserDisplayName(accountId: string): Promise<string | null> {
    try {
      const response = await api
        .asApp()
        .requestJira(route`/rest/api/3/user?accountId=${accountId}`, {
          headers: { Accept: 'application/json' },
        });
      if (!response.ok) return null;
      const data = (await response.json()) as { displayName?: string };
      return data.displayName?.trim() || null;
    } catch {
      return null;
    }
  },

  async fetchCurrentUserDisplayName(): Promise<string | null> {
    try {
      const response = await api.asUser().requestJira(route`/rest/api/3/myself`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { displayName?: string };
      return data.displayName?.trim() || null;
    } catch {
      return null;
    }
  },

  async fetchIssue(issueKey: string): Promise<JiraIssueSnapshot | null> {
    try {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=summary,status,labels,project,assignee,reporter`,
        { headers: { Accept: 'application/json' } },
      );

      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as {
        key?: string;
        fields?: {
          summary?: string;
          labels?: string[];
          project?: { key?: string };
          status?: { name?: string; statusCategory?: { key?: string } };
          assignee?: { accountId?: string; displayName?: string } | null;
          reporter?: { accountId?: string; displayName?: string } | null;
        };
      };

      const projectKey = data.fields?.project?.key ?? issueKey.split('-')[0];
      return {
        issueKey: data.key ?? issueKey,
        projectKey,
        summary: data.fields?.summary ?? issueKey,
        statusName: data.fields?.status?.name ?? 'Unknown',
        statusCategoryKey: data.fields?.status?.statusCategory?.key ?? 'new',
        labels: Array.isArray(data.fields?.labels) ? data.fields.labels : [],
        assigneeDisplayName: data.fields?.assignee?.displayName ?? null,
        assigneeAccountId: data.fields?.assignee?.accountId ?? null,
        reporterDisplayName: data.fields?.reporter?.displayName ?? null,
        reporterAccountId: data.fields?.reporter?.accountId ?? null,
      };
    } catch {
      return null;
    }
  },

  async fetchIssuesVisibilityAndStatus(issueKeys: string[]): Promise<{
    statusMap: Record<string, { statusName: string; statusCategoryKey: string }>;
    visibleKeys: Set<string>;
  }> {
    return fetchIssuesVisibilityWithRequester(issueKeys, async (chunk) => {
      const jql = `key in (${chunk.join(',')})`;
      const response = await api.asUser().requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=status&maxResults=100`,
        { headers: { Accept: 'application/json' } },
      );
      if (!response.ok) return [];
      const data = (await response.json()) as {
        issues?: Array<{
          key?: string;
          fields?: {
            status?: { name?: string; statusCategory?: { key?: string } };
          };
        }>;
      };
      return data.issues ?? [];
    });
  },

  async fetchIssuesStatusMap(
    issueKeys: string[],
  ): Promise<Record<string, { statusName: string; statusCategoryKey: string }>> {
    const { statusMap } = await forgeJiraSyncAdapter.fetchIssuesVisibilityAndStatus!(issueKeys);
    return statusMap;
  },

  async syncPermitState(
    issueKey: string,
    permit: PermitRecord,
    evaluation: PermitEvaluationResult,
    options: JiraSyncOptions = {},
  ): Promise<JiraSyncResult> {
    const syncNowMs = options.nowMs ?? Date.now();
    const desiredLabels = computeDesiredLabels(permit, evaluation, syncNowMs, {
      isInProgressInJira: options.isInProgressInJira,
    });
    const effectivelyExpired = isPermitEffectivelyExpired(permit, syncNowMs);
    const requester = api.asUser();
    const warnings: string[] = [];

    // 1. Atomic label update preserving unrelated labels
    const labelOps = buildLabelOps(desiredLabels);

    const labelTask = (async () => {
      try {
        const labelRes = await requester.requestJira(route`/rest/api/3/issue/${issueKey}`, {
          method: 'PUT',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ update: { labels: labelOps } }),
        });
        if (labelRes.ok) return true;
        warnings.push(`Label sync returned HTTP ${labelRes.status}.`);
        return false;
      } catch (err) {
        warnings.push(`Label sync skipped: ${String(err)}`);
        return false;
      }
    })();

    // 2. Structured Jira Issue Property view (authoritative gate lives in live KVS jira:workflowValidator function)
    const canTransition =
      permit.status === 'ISSUED' &&
      !effectivelyExpired &&
      evaluation.canApprove &&
      (evaluation.simopsStatus === 'CLEAR' || evaluation.simopsStatus === 'RESTRICTED');

    const propertyTask = (async () => {
      try {
        const propRes = await requester.requestJira(
          route`/rest/api/3/issue/${issueKey}/properties/${SAFEGATE_ISSUE_PROPERTY_KEY}`,
          {
            method: 'PUT',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              status: effectivelyExpired ? 'EXPIRED' : permit.status,
              simopsStatus: evaluation.simopsStatus,
              decision: evaluation.decision,
              canTransition,
              zoneId: permit.zoneId,
              updatedAt: new Date().toISOString(),
            }),
          },
        );
        if (propRes.ok) return true;
        warnings.push(`Property sync returned HTTP ${propRes.status}.`);
        return false;
      } catch (err) {
        warnings.push(`Issue property sync skipped: ${String(err)}`);
        return false;
      }
    })();

    // 3. Structured safety audit comment on milestone events only (never spam drafts)
    const commentTask = options.auditEvent
      ? (async () => {
          try {
            const commentRes = await requester.requestJira(
              route`/rest/api/3/issue/${issueKey}/comment`,
              {
                method: 'POST',
                headers: {
                  Accept: 'application/json',
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  body: buildAuditAdfComment(permit, evaluation, options),
                }),
              },
            );
            if (commentRes.ok) return true;
            warnings.push(`Audit comment returned HTTP ${commentRes.status}.`);
            return false;
          } catch (err) {
            warnings.push(`Audit comment skipped: ${String(err)}`);
            return false;
          }
        })()
      : Promise.resolve(false);

    const [labelsSynced, propertySynced, commentPosted] = await Promise.all([
      labelTask,
      propertyTask,
      commentTask,
    ]);

    return {
      synced: labelsSynced || propertySynced,
      labelsSynced,
      labelsApplied: labelsSynced ? desiredLabels : [],
      propertySynced,
      commentPosted,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    };
  },

  async resolveDefaultIssueTypeId(projectKey: string): Promise<string | null> {
    try {
      const metaRes = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, {
          headers: { Accept: 'application/json' },
        });
      if (!metaRes.ok) return null;

      const meta = (await metaRes.json()) as {
        issueTypes?: JiraCreateMetaIssueType[];
        values?: JiraCreateMetaIssueType[];
      };
      const types = meta.issueTypes ?? meta.values ?? [];
      return selectDefaultIssueTypeId(types);
    } catch {
      return null;
    }
  },

  async createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null> {
    try {
      const issueTypeId =
        input.issueTypeId !== undefined
          ? input.issueTypeId
          : await forgeJiraSyncAdapter.resolveDefaultIssueTypeId(input.projectKey);

      const body = {
        fields: {
          project: { key: input.projectKey },
          summary: input.summary,
          description: buildPlainTextAdf(input.description),
          issuetype: issueTypeId ? { id: issueTypeId } : { name: 'Task' },
          labels: input.labels,
        },
      };

      const createRes = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!createRes.ok) {
        return null;
      }

      const created = (await createRes.json()) as { key?: string };
      return created.key ? { issueKey: created.key } : null;
    } catch {
      return null;
    }
  },
  async postIssueComment(
    issueKey: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; status: number }> {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      return { ok: res.ok, status: res.status };
    } catch {
      return { ok: false, status: 0 };
    }
  },

  async userCanBrowseIssue(issueKey: string, accountId: string): Promise<boolean | null> {
    try {
      // Returns the user when they hold BROWSE_PROJECTS on the issue; [] when they do not.
      const res = await api
        .asApp()
        .requestJira(
          route`/rest/api/3/user/permission/search?permissions=BROWSE_PROJECTS&issueKey=${issueKey}&accountId=${accountId}&maxResults=1`,
          { headers: { Accept: 'application/json' } },
        );
      if (!res.ok) return null;
      const users = (await res.json()) as Array<{ accountId?: string }>;
      return Array.isArray(users) ? users.some((u) => u.accountId === accountId) : null;
    } catch {
      return null;
    }
  },
  async reconcileManagedLabels(
    issueKey: string,
    desired: DesiredLabelsByJiraState,
  ): Promise<'updated' | 'unchanged' | 'failed'> {
    try {
      const app = api.asApp();
      const getRes = await app.requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=labels,status`,
        { headers: { Accept: 'application/json' } },
      );
      if (!getRes.ok) return 'failed';
      const data = (await getRes.json()) as {
        fields?: {
          labels?: string[];
          status?: { name?: string; statusCategory?: { key?: string } };
        };
      };
      const inProgress = isWorkActiveInJira({
        statusName: data.fields?.status?.name ?? '',
        statusCategoryKey: data.fields?.status?.statusCategory?.key ?? '',
      });
      const desiredLabels = inProgress ? desired.inProgress : desired.idle;
      if (managedLabelsMatch(data.fields?.labels ?? [], desiredLabels)) return 'unchanged';
      const putRes = await app.requestJira(route`/rest/api/3/issue/${issueKey}`, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ update: { labels: buildLabelOps(desiredLabels) } }),
      });
      return putRes.ok ? 'updated' : 'failed';
    } catch {
      return 'failed';
    }
  },
};

/** `now` keeps label computation deterministic in tests (labels depend on the window end). */
export function createNoopJiraSyncAdapter(now: () => Date = () => new Date()): JiraSyncAdapter {
  let seq = 100;
  return {
    async checkProjectPermission(): Promise<boolean> {
      return true;
    },
    async checkIssuePermission(): Promise<boolean> {
      return true;
    },
    async fetchIssue(issueKey: string): Promise<JiraIssueSnapshot | null> {
      const projectKey = issueKey.split('-')[0] || 'OPS';
      return {
        issueKey,
        projectKey,
        summary: `Permit ${issueKey}`,
        statusName: 'To Do',
        statusCategoryKey: 'new',
        labels: [],
        assigneeDisplayName: 'Shift Coordinator',
      };
    },
    async fetchIssuesStatusMap(): Promise<
      Record<string, { statusName: string; statusCategoryKey: string }>
    > {
      return {};
    },
    async syncPermitState(
      _issueKey: string,
      permit: PermitRecord,
      evaluation: PermitEvaluationResult,
      options?: JiraSyncOptions,
    ): Promise<JiraSyncResult> {
      return {
        synced: true,
        labelsApplied: computeDesiredLabels(permit, evaluation, options?.nowMs ?? now().getTime(), {
          isInProgressInJira: options?.isInProgressInJira,
        }),
        propertySynced: true,
        commentPosted: Boolean(options?.auditEvent),
      };
    },
    async resolveDefaultIssueTypeId(): Promise<string | null> {
      return '10001';
    },
    async createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null> {
      seq += 1;
      return { issueKey: `${input.projectKey}-${seq}` };
    },
  };
}
