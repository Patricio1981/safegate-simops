import api, { route } from '@forge/api';
import { PermitEvaluationResult, PermitRecord } from '../core';

export const SAFEGATE_MANAGED_LABELS = [
  'simops-blocked',
  'simops-restricted',
  'simops-clear',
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
}

export interface JiraSyncOptions {
  auditEvent?: 'ISSUED' | 'BLOCKED' | 'RESCHEDULED' | 'CANCELLED';
  actorName?: string;
  note?: string;
  authMode?: 'user' | 'app';
}

export interface JiraSyncResult {
  synced: boolean;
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
}

export interface JiraSyncAdapter {
  fetchIssue(issueKey: string, authMode?: 'user' | 'app'): Promise<JiraIssueSnapshot | null>;
  fetchIssuesStatusMap(
    issueKeys: string[],
    authMode?: 'user' | 'app',
  ): Promise<Record<string, { statusName: string; statusCategoryKey: string }>>;
  syncPermitState(
    issueKey: string,
    permit: PermitRecord,
    evaluation: PermitEvaluationResult,
    options?: JiraSyncOptions,
  ): Promise<JiraSyncResult>;
  createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null>;
}

function getRequester(authMode: 'user' | 'app' = 'user') {
  return authMode === 'app' ? api.asApp() : api.asUser();
}

export function computeDesiredLabels(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult,
): string[] {
  const labels: string[] = [];

  if (permit.status === 'CANCELLED') {
    labels.push('ptw-cancelled');
    return labels;
  }

  if (permit.status === 'EXPIRED') {
    labels.push('ptw-expired');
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

  return labels;
}

function buildAuditAdfComment(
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
        : event === 'CANCELLED'
          ? `SafeGate SIMOPS — Permit Cancelled / Revoked`
          : `SafeGate SIMOPS — Permit Issuance BLOCKED (${evaluation.decision})`;

  const lines = [
    `Zone: ${permit.zoneId} | Hazards: ${permit.hazards.join(', ')}`,
    `Window (UTC): ${permit.startTime} to ${permit.endTime} (buffer: ${evaluation.bufferMinutesApplied} min)`,
    `Deterministic Verdict: ${evaluation.decision} (SIMOPS: ${evaluation.simopsStatus})`,
  ];

  const actorLabel = options.actorName || permit.issuedBy;
  if (actorLabel) {
    lines.push(`Recorded by (Issuing / Acting Authority): ${actorLabel}`);
  }
  if (evaluation.simopsStatus === 'RESTRICTED' || permit.supervisorName) {
    lines.push(
      `Authorizing Shift Supervisor: ${permit.supervisorName || (permit.supervisorSignOff ? 'Confirmed (unnamed)' : 'Pending')}`,
    );
  }
  lines.push(
    `Verified Pre-Work Checklist (${permit.completedChecklistIds.length}/${evaluation.requiredChecklist.length}): ${
      permit.completedChecklistIds.length > 0 ? permit.completedChecklistIds.join(', ') : 'None'
    }`,
  );
  if (permit.mitigationNotes && evaluation.simopsStatus === 'RESTRICTED') {
    lines.push(`Mitigation Controls: ${permit.mitigationNotes}`);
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

export const forgeJiraSyncAdapter: JiraSyncAdapter = {
  async fetchIssue(
    issueKey: string,
    authMode: 'user' | 'app' = 'user',
  ): Promise<JiraIssueSnapshot | null> {
    try {
      const response = await getRequester(authMode).requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=summary,status,labels,project,assignee`,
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
          assignee?: { displayName?: string } | null;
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
      };
    } catch {
      return null;
    }
  },

  async fetchIssuesStatusMap(
    issueKeys: string[],
    authMode: 'user' | 'app' = 'user',
  ): Promise<Record<string, { statusName: string; statusCategoryKey: string }>> {
    const validKeys = issueKeys
      .map((k) => k.trim().toUpperCase())
      .filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k))
      .slice(0, 100);
    if (validKeys.length === 0) return {};

    try {
      const jql = `key in (${validKeys.join(',')})`;
      const response = await getRequester(authMode).requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=status&maxResults=100`,
        { headers: { Accept: 'application/json' } },
      );
      if (!response.ok) return {};

      const data = (await response.json()) as {
        issues?: Array<{
          key?: string;
          fields?: {
            status?: { name?: string; statusCategory?: { key?: string } };
          };
        }>;
      };

      const map: Record<string, { statusName: string; statusCategoryKey: string }> = {};
      for (const issue of data.issues ?? []) {
        if (!issue.key) continue;
        map[issue.key.toUpperCase()] = {
          statusName: issue.fields?.status?.name ?? 'Unknown',
          statusCategoryKey: issue.fields?.status?.statusCategory?.key ?? 'new',
        };
      }
      return map;
    } catch {
      return {};
    }
  },

  async syncPermitState(
    issueKey: string,
    permit: PermitRecord,
    evaluation: PermitEvaluationResult,
    options: JiraSyncOptions = {},
  ): Promise<JiraSyncResult> {
    const desiredLabels = computeDesiredLabels(permit, evaluation);
    const requester = getRequester(options.authMode ?? 'user');
    const warnings: string[] = [];
    let labelsSynced = false;
    let propertySynced = false;
    let commentPosted = false;

    // 1. Atomic label update preserving unrelated labels
    try {
      const labelOps: Array<{ add?: string; remove?: string }> = [];
      for (const managed of SAFEGATE_MANAGED_LABELS) {
        if (!desiredLabels.includes(managed)) {
          labelOps.push({ remove: managed });
        }
      }
      for (const desired of desiredLabels) {
        labelOps.push({ add: desired });
      }

      const labelRes = await requester.requestJira(route`/rest/api/3/issue/${issueKey}`, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ update: { labels: labelOps } }),
      });

      if (labelRes.ok) {
        labelsSynced = true;
      } else {
        warnings.push(`Label sync returned HTTP ${labelRes.status}.`);
      }
    } catch (err) {
      warnings.push(`Label sync skipped: ${String(err)}`);
    }

    // 2. Tamper-resistant Jira Issue Property for optional jira:workflowValidator
    try {
      // Governance invariant (UK HSE HSG250): ONLY an active ISSUED permit without PROHIBITED collisions can authorize workflow execution
      const canTransition =
        permit.status === 'ISSUED' && evaluation.simopsStatus !== 'PROHIBITED';

      const propRes = await requester.requestJira(
        route`/rest/api/3/issue/${issueKey}/properties/${SAFEGATE_ISSUE_PROPERTY_KEY}`,
        {
          method: 'PUT',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            status: permit.status,
            simopsStatus: evaluation.simopsStatus,
            decision: evaluation.decision,
            canTransition,
            zoneId: permit.zoneId,
            updatedAt: new Date().toISOString(),
          }),
        },
      );

      if (propRes.ok) {
        propertySynced = true;
      } else {
        warnings.push(`Property sync returned HTTP ${propRes.status}.`);
      }
    } catch (err) {
      warnings.push(`Issue property sync skipped: ${String(err)}`);
    }

    // 3. Immutable audit comment on milestone events only (never spam drafts)
    if (options.auditEvent) {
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
        if (commentRes.ok) {
          commentPosted = true;
        } else {
          warnings.push(`Audit comment returned HTTP ${commentRes.status}.`);
        }
      } catch (err) {
        warnings.push(`Audit comment skipped: ${String(err)}`);
      }
    }

    return {
      synced: labelsSynced || propertySynced,
      labelsApplied: desiredLabels,
      propertySynced,
      commentPosted,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    };
  },

  async createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null> {
    try {
      // Discover valid standard issue type for the target project (zero-config across Jira templates)
      let issueTypeId: string | null = null;
      const metaRes = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/createmeta/${input.projectKey}/issuetypes`, {
          headers: { Accept: 'application/json' },
        });

      if (metaRes.ok) {
        const meta = (await metaRes.json()) as {
          issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
          values?: Array<{ id: string; name: string; subtask?: boolean }>;
        };
        const types = meta.issueTypes ?? meta.values ?? [];
        const nonSubtasks = types.filter((t) => !t.subtask);
        const preferred =
          nonSubtasks.find((t) => t.name.toLowerCase() === 'task') ?? nonSubtasks[0];
        issueTypeId = preferred?.id ?? null;
      }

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
};

export function createNoopJiraSyncAdapter(): JiraSyncAdapter {
  let seq = 100;
  return {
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
        labelsApplied: computeDesiredLabels(permit, evaluation),
        propertySynced: true,
        commentPosted: Boolean(options?.auditEvent),
      };
    },
    async createIssue(input: CreateJiraIssueInput): Promise<{ issueKey: string } | null> {
      seq += 1;
      return { issueKey: `${input.projectKey}-${seq}` };
    },
  };
}
