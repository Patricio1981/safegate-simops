import React, { useState } from 'react';
import type { PublicConfigAuditEntry } from '../types';

interface ConfigAuditPanelProps {
  entries: PublicConfigAuditEntry[];
}

function summarizeAuditEntry(entry: PublicConfigAuditEntry): string {
  if (entry.eventType === 'EMERGENCY_STOP') {
    const count = entry.revokedIssueKeys?.length ?? 0;
    const keys = entry.revokedIssueKeys?.length ? ` (${entry.revokedIssueKeys.join(', ')})` : '';
    return `EMERGENCY STOP — Revoked ${count} ISSUED permit(s)${keys}`;
  }
  if (entry.eventType === 'EMERGENCY_STOP_ACKNOWLEDGED') {
    return 'Emergency Stop acknowledged / resumed';
  }
  if (entry.eventType === 'SELF_APPROVAL_OVERRIDE_USED') {
    return entry.overrideReason ?? 'Single-user admin override used to issue a permit';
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

export const ConfigAuditPanel: React.FC<ConfigAuditPanelProps> = ({ entries }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="sg-panel sg-audit-panel" aria-label="Configuration Audit Log">
      <div className="sg-panel-head">
        <div>
          <h2 className="sg-panel-title">Configuration &amp; Governance Audit Log</h2>
          <p className="sg-panel-subtitle">
            Read-only Forge KVS history of preset changes, safety buffer updates, start-window
            policies, Four-Eyes overrides, and custom topology edits ({entries.length} recorded)
          </p>
        </div>
        <button
          type="button"
          className="sg-btn sg-btn-secondary sg-btn-sm"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Hide Audit Log' : `View Audit Log (${entries.length})`}
        </button>
      </div>

      {expanded && (
        <div className="sg-audit-body">
          {entries.length === 0 ? (
            <p className="sg-muted">No configuration changes recorded for this project yet.</p>
          ) : (
            <table className="sg-collisions-table sg-audit-table">
              <thead>
                <tr>
                  <th>Timestamp (UTC)</th>
                  <th>Actor</th>
                  <th>Change Summary</th>
                  <th>Justification / Notes</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry, idx) => (
                  <tr key={`${entry.timestamp}-${idx}`}>
                    <td className="sg-mono">{entry.timestamp.slice(0, 19).replace('T', ' ')} UTC</td>
                    <td>{entry.actorDisplayName}</td>
                    <td>{summarizeAuditEntry(entry)}</td>
                    <td>{entry.overrideReason ? entry.overrideReason : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
};
