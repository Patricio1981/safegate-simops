import { getParameterDefinition } from '../../../src/core/parameterProfile';
import type { PublicConfigAuditEntry } from './types';

export function summarizeAuditEntry(entry: PublicConfigAuditEntry): string {
  if (entry.eventType === 'EMERGENCY_STOP') {
    const count = entry.revokedIssueKeys?.length ?? 0;
    const keys = entry.revokedIssueKeys?.length ? ` (${entry.revokedIssueKeys.join(', ')})` : '';
    return `EMERGENCY STOP — Revoked ${count} ISSUED permit(s)${keys}`;
  }
  if (entry.eventType === 'EMERGENCY_STOP_ACKNOWLEDGED') {
    return 'Emergency Stop acknowledged / resumed';
  }
  if (entry.eventType === 'SELF_APPROVAL_OVERRIDE_USED') {
    return 'Single-user admin override used to issue a permit';
  }
  if (entry.eventType === 'DEMO_SEED') {
    const preset = entry.nextPresetId === 'DATA_CENTER' ? 'Data Center' : 'Energy Plant';
    const keys = entry.seededIssueKeys ?? [];
    return `Demo dataset loaded (${preset}): ${keys.length} permits (${entry.seededIssuedCount ?? 0} seeded as ISSUED with demo evidence)${keys.length ? ` — ${keys.join(', ')}` : ''}`;
  }
  if (entry.eventType === 'PARAMETER_CHANGE') {
    const def = entry.parameterId ? getParameterDefinition(entry.parameterId) : undefined;
    const label = def?.label ?? entry.parameterId ?? 'Parameter';
    const unit = def ? ` ${def.unit}` : '';
    return `Parameter profile: ${label} ${entry.previousValue ?? '?'}${unit} → ${entry.nextValue ?? '?'}${unit}`;
  }
  const changes: string[] = [];
  if (entry.topologyVersion !== undefined) {
    const zones = entry.zonesChanged?.length ? ` (${entry.zonesChanged.join(', ')})` : '';
    changes.push(`Saved Custom Topology v${entry.topologyVersion}${zones}`);
  } else if (entry.previousPresetId !== entry.nextPresetId) {
    changes.push(`Preset ${entry.previousPresetId} → ${entry.nextPresetId}`);
  }
  if (entry.previousBufferMinutes !== entry.nextBufferMinutes) {
    changes.push(`Safety Buffer ${entry.previousBufferMinutes}m → ${entry.nextBufferMinutes}m`);
  }
  if (
    entry.previousStartWindowPolicy !== undefined &&
    entry.nextStartWindowPolicy !== undefined &&
    entry.previousStartWindowPolicy !== entry.nextStartWindowPolicy
  ) {
    changes.push(
      `Start-Window Policy ${entry.previousStartWindowPolicy} → ${entry.nextStartWindowPolicy}`,
    );
  }
  if (
    entry.previousAllowSingleUserAdminOverride !== undefined &&
    entry.nextAllowSingleUserAdminOverride !== undefined &&
    entry.previousAllowSingleUserAdminOverride !== entry.nextAllowSingleUserAdminOverride
  ) {
    changes.push(
      `Single-User Admin Override ${entry.nextAllowSingleUserAdminOverride ? 'ENABLED' : 'DISABLED'}`,
    );
  }
  if (entry.removedRestrictions && entry.removedRestrictions.length > 0) {
    changes.push(`Removed/weakened restrictions: ${entry.removedRestrictions.join(', ')}`);
  }
  return changes.length > 0 ? changes.join(' · ') : 'Configuration saved';
}
