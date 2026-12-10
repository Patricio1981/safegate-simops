import type { PermitRecord } from './types';

/**
 * F-22: the server refuses to seed demo data while real (non-demo) permits are active, so the
 * Control Room must not offer the seeder, or a "will replace N records" confirmation, in that
 * case. Returns the visible reason, or null when seeding is allowed.
 */
export function demoSeedBlockReason(
  permits: Pick<PermitRecord, 'issueKey' | 'status' | 'isDemo'>[],
  emergencyStopActive = false,
): string | null {
  // The server also refuses to seed (it would create ISSUED permits) during an Emergency Stop.
  if (emergencyStopActive) {
    return 'Demo disabled: Emergency Stop is active. Acknowledge it before loading demo data.';
  }
  const realActive = permits.filter(
    (p) => p.status !== 'CANCELLED' && p.status !== 'EXPIRED' && !p.isDemo,
  );
  if (realActive.length === 0) return null;
  const keys = realActive.slice(0, 5).map((p) => p.issueKey).join(', ');
  const noun = realActive.length === 1 ? 'real active permit' : 'real active permits';
  return `Demo disabled: ${realActive.length} ${noun} (${keys}). Close or cancel them before loading demo data.`;
}
