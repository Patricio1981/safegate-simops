import type { PermitEvaluationResult, PermitRecord } from './types';

export type PermitVisualVariant =
  | 'prohibited'
  | 'restricted'
  | 'issued'
  | 'pending'
  | 'inactive';

export function isPermitLiveExpired(
  permit: PermitRecord,
  nowMs: number = Date.now(),
): boolean {
  if (permit.status !== 'ISSUED') return false;
  const endMs = Date.parse(permit.endTime);
  return !Number.isNaN(endMs) && endMs <= nowMs;
}

export function getPermitVisualVariant(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  nowMs: number = Date.now(),
): { variant: PermitVisualVariant; badge: string } {
  if (permit.status === 'CANCELLED') {
    return { variant: 'inactive', badge: 'CANCELLED' };
  }
  if (permit.status === 'EXPIRED' || isPermitLiveExpired(permit, nowMs)) {
    return { variant: 'restricted', badge: 'EXPIRED (OVERDUE)' };
  }
  if (evaluation?.simopsStatus === 'PROHIBITED') {
    return { variant: 'prohibited', badge: 'BLOCKED' };
  }
  if (evaluation?.simopsStatus === 'RESTRICTED') {
    return { variant: 'restricted', badge: 'RESTRICTED' };
  }
  if (permit.status === 'ISSUED') {
    return { variant: 'issued', badge: 'ISSUED' };
  }
  return { variant: 'pending', badge: 'PENDING' };
}