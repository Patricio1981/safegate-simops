import { describe, expect, it } from 'vitest';
import { getRequiredChecklist } from '../core';
import {
  createMemoryStorageAdapter,
  createNoopJiraSyncAdapter,
  JiraSyncAdapter,
  listProjectPermits,
  notifyIssuingAuthority,
  savePermitParameters,
  StorageAdapter,
} from './index';
import { buildIssuingAuthorityComment } from './issuingAuthority';

const NOW = new Date('2026-12-06T08:00:00.000Z');

interface PostedComment {
  issueKey: string;
  body: Record<string, unknown>;
}

function setup(overrides: Partial<JiraSyncAdapter> = {}) {
  const posted: PostedComment[] = [];
  const storage: StorageAdapter = createMemoryStorageAdapter();
  const jira: JiraSyncAdapter = {
    ...createNoopJiraSyncAdapter(),
    fetchCurrentUserDisplayName: async () => 'Rita Requester',
    fetchUserDisplayName: async (id: string) => (id === 'req-1' ? 'Rita Requester' : `Name of ${id}`),
    postIssueComment: async (issueKey, body) => {
      posted.push({ issueKey, body });
      return { ok: true, status: 201 };
    },
    userCanBrowseIssue: async () => true,
    ...overrides,
  };
  const d = { storage, jira, now: () => NOW };
  return { d, posted, storage };
}

async function seed(d: ReturnType<typeof setup>['d']) {
  await savePermitParameters(
    {
      issueKey: 'EV-1',
      projectKey: 'EV',
      zoneId: 'DC_ROOF_CHILLER',
      hazards: ['HOT_WORK'],
      startTime: '2026-12-06T09:00:00.000Z',
      endTime: '2026-12-06T11:00:00.000Z',
      team: 'Crew',
      completedChecklistIds: getRequiredChecklist(['HOT_WORK']).map((c) => c.id),
      actorAccountId: 'req-1',
    },
    d,
  );
}

function mentionIds(body: Record<string, unknown>): string[] {
  const ids: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; attrs?: { id?: string }; content?: unknown[] };
    if (n.type === 'mention' && n.attrs?.id) ids.push(n.attrs.id);
    for (const child of n.content ?? []) walk(child);
  };
  walk(body);
  return ids;
}

function plainText(body: Record<string, unknown>): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; text?: string; content?: unknown[] };
    if (n.type === 'text' && n.text) parts.push(n.text);
    for (const child of n.content ?? []) walk(child);
  };
  walk(body);
  return parts.join('');
}

describe('v3.8.0 T23: notify the Issuing Authority (second approver)', () => {
  it('posts a Jira comment that @mentions the chosen user and records the request', async () => {
    const { d, posted, storage } = setup();
    await seed(d);
    const state = await notifyIssuingAuthority(
      { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'issuer-9' },
      d,
    );
    expect(posted).toHaveLength(1);
    expect(posted[0].issueKey).toBe('EV-1');
    expect(mentionIds(posted[0].body)).toEqual(['issuer-9']);
    const text = plainText(posted[0].body);
    expect(text).toContain('Four-Eyes');
    expect(text).toContain('Rita Requester');
    // the raw accountId never appears as visible text
    expect(text).not.toContain('issuer-9');
    expect(text).not.toContain('req-1');

    const [stored] = await listProjectPermits('EV', storage);
    expect(stored.issuingAuthorityRequest).toEqual({
      accountId: 'issuer-9',
      requestedAt: NOW.toISOString(),
      requestedByDisplayName: 'Rita Requester',
    });
    expect(state.permit?.issuingAuthorityRequest?.accountId).toBe('issuer-9');
  });

  it('refuses to ask the requester themself', async () => {
    const { d, posted } = setup();
    await seed(d);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'other-2', issuingAuthorityAccountId: 'req-1' },
        d,
      ),
    ).rejects.toThrow(/Four-Eyes/);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'req-1' },
        d,
      ),
    ).rejects.toThrow(/different Jira user/);
    expect(posted).toHaveLength(0);
  });

  it('refuses a user who cannot open the issue, so the notice is never lost', async () => {
    const { d, posted } = setup({ userCanBrowseIssue: async () => false });
    await seed(d);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'outsider' },
        d,
      ),
    ).rejects.toThrow(/cannot open EV-1/);
    expect(posted).toHaveLength(0);
  });

  it('does not record the request when Jira rejects the comment', async () => {
    const { d, storage } = setup({ postIssueComment: async () => ({ ok: false, status: 403 }) });
    await seed(d);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'issuer-9' },
        d,
      ),
    ).rejects.toThrow(/HTTP 403/);
    const [stored] = await listProjectPermits('EV', storage);
    expect(stored.issuingAuthorityRequest).toBeUndefined();
  });

  it('rejects malformed account ids and non-PENDING permits', async () => {
    const { d } = setup();
    await seed(d);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-1', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'bad id <script>' },
        d,
      ),
    ).rejects.toThrow(/Pick a Jira user/);
    await expect(
      notifyIssuingAuthority(
        { issueKey: 'EV-404', projectKey: 'EV', actorAccountId: 'req-1', issuingAuthorityAccountId: 'issuer-9' },
        d,
      ),
    ).rejects.toThrow(/Save the permit scope/);
  });

  it('builds a comment with the window, zone and a single mention', () => {
    const body = buildIssuingAuthorityComment({
      issuingAuthorityAccountId: 'issuer-9',
      requestedByDisplayName: 'Rita Requester',
      zoneLabel: 'Roof Chiller Deck',
      startTime: '2026-12-06T09:00:00.000Z',
      endTime: '2026-12-06T11:00:00.000Z',
    });
    expect(mentionIds(body)).toEqual(['issuer-9']);
    expect(plainText(body)).toContain('09:00–11:00 UTC');
    expect(plainText(body)).toContain('Roof Chiller Deck');
  });
});
