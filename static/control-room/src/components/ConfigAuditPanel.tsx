import React, { useState } from 'react';
import type { PublicConfigAuditEntry } from '../types';
import { summarizeAuditEntry } from '../auditSummary';

interface ConfigAuditPanelProps {
  entries: PublicConfigAuditEntry[];
  retentionLimit?: number;
  onExportAudit: () => void;
  onExportPermits: () => void;
  isExporting: boolean;
  exportError?: string | null;
}

export const ConfigAuditPanel: React.FC<ConfigAuditPanelProps> = ({
  entries,
  retentionLimit,
  onExportAudit,
  onExportPermits,
  isExporting,
  exportError,
}) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="sg-panel sg-audit-panel" aria-label="Configuration Audit Log">
      <div className="sg-panel-head">
        <div>
          <h2 className="sg-panel-title">Configuration &amp; Governance Audit Log</h2>
          <p className="sg-panel-subtitle">
            Read-only Forge KVS history of preset changes, safety buffer updates, start-window
            policies, parameter profile, Four-Eyes overrides, Emergency Stops and custom topology
            edits (latest {entries.length} shown; SafeGate keeps the most recent{' '}
            {retentionLimit ?? 500} per project).
          </p>
        </div>
        <div className="sg-audit-actions">
          <button
            type="button"
            className="sg-btn sg-btn-secondary sg-btn-sm"
            onClick={onExportPermits}
            disabled={isExporting}
          >
            Export Permit Register (CSV)
          </button>
          <button
            type="button"
            className="sg-btn sg-btn-secondary sg-btn-sm"
            onClick={onExportAudit}
            disabled={isExporting}
          >
            {isExporting ? 'Exporting…' : 'Export Audit Log (CSV)'}
          </button>
          <button
            type="button"
            className="sg-btn sg-btn-secondary sg-btn-sm"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? 'Hide Audit Log' : `View Audit Log (${entries.length})`}
          </button>
        </div>
      </div>
      {exportError && <p className="sg-error-inline">{exportError}</p>}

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
                    <td>{entry.overrideReason || entry.emergencyStopReason || '—'}</td>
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
