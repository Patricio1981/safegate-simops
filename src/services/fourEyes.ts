import { PermitRecord } from '../core';

export const DEMO_REQUESTER_SENTINEL = 'safegate-demo-requester';

export function sanitizeActorAccountId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === DEMO_REQUESTER_SENTINEL) return undefined;
  return trimmed;
}

export function getFourEyesActors(permit: PermitRecord): {
  requesterId?: string;
  scopeEditorId?: string;
  blockedIds: Set<string>;
} {
  const requesterId = permit.requestedByAccountId || permit.requestedBy;
  const scopeEditorId = permit.lastScopeEditedByAccountId;
  const blockedIds = new Set<string>();
  if (requesterId && requesterId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
    blockedIds.add(requesterId);
  }
  if (scopeEditorId && scopeEditorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
    blockedIds.add(scopeEditorId);
  }
  for (const editorId of permit.scopeEditorAccountIds ?? []) {
    if (editorId && editorId.toLowerCase() !== DEMO_REQUESTER_SENTINEL) {
      blockedIds.add(editorId);
    }
  }
  return { requesterId, scopeEditorId, blockedIds };
}
