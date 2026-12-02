import React from 'react';
import type { PermitRecord, SiteSafetyBriefing } from '../types';
import { formatRelationBadge, formatUtcWindow, openJiraIssue } from '../utils';

interface CollisionsPanelProps {
  briefing: SiteSafetyBriefing;
  unmappedPermits?: PermitRecord[];
  onSelectPermit: (issueKey: string) => void;
}

export const CollisionsPanel: React.FC<CollisionsPanelProps> = ({
  briefing,
  unmappedPermits = [],
  onSelectPermit,
}) => {
  const { activeConflicts, expiringWithinTwoHours, overduePermits = [] } = briefing;

  return (
    <section
      className="sg-panel sg-collisions-panel"
      aria-label="Active Collisions and Shift Handover Summary"
    >
      <div className="sg-panel-header">
        <div>
          <h2 className="sg-panel-title">Active Collisions &amp; Shift Handover Summary</h2>
          <p className="sg-panel-subtitle">
            Deterministic pairwise SIMOPS evaluation across all zones (vertical drop, adjacency,
            and safety buffer windows)
          </p>
        </div>
        <div className="sg-summary-counts">
          <span
            className={`sg-pill ${
              briefing.prohibitedPairsCount > 0 ? 'sg-pill-danger' : 'sg-pill-issued'
            }`}
          >
            {briefing.prohibitedPairsCount} Prohibited
          </span>
          <span
            className={`sg-pill ${
              briefing.restrictedPairsCount > 0 ? 'sg-pill-warning' : 'sg-pill-neutral'
            }`}
          >
            {briefing.restrictedPairsCount} Restricted
          </span>
        </div>
      </div>

      {activeConflicts.length === 0 ? (
        unmappedPermits.length > 0 ? (
          <div className="sg-callout sg-callout-warn" role="alert">
            <strong>Zone Topology Mismatch (Fail-Closed):</strong> {unmappedPermits.length} active{' '}
            {unmappedPermits.length === 1 ? 'permit references a zone' : 'permits reference zones'}{' '}
            outside <strong>{briefing.facilityName}</strong> (
            {unmappedPermits.map((p) => `${p.issueKey}→${p.zoneId}`).join(', ')}) and cannot be
            evaluated for SIMOPS collisions. Switch back to the matching facility preset or load the{' '}
            {briefing.facilityName} demo dataset.
          </div>
        ) : (
          <div className="sg-callout sg-callout-ok">
            <strong>All Clear:</strong> Zero active PROHIBITED or RESTRICTED SIMOPS pairs detected
            across {briefing.facilityName}.
          </div>
        )
      ) : (
        <div className="sg-conflict-table-wrap">
          <table className="sg-table">
            <thead>
              <tr>
                <th>Severity</th>
                <th>Spatial Relation</th>
                <th>Conflicting Permits</th>
                <th>Physical Hazard Mechanism</th>
              </tr>
            </thead>
            <tbody>
              {activeConflicts.map((c, idx) => {
                const rel = formatRelationBadge(c.relation);
                return (
                  <tr
                    key={`${c.permitA}-${c.permitB}-${idx}`}
                    className={
                      c.severity === 'PROHIBITED' ? 'sg-row-prohibited' : 'sg-row-restricted'
                    }
                  >
                    <td>
                      <span
                        className={`sg-pill ${
                          c.severity === 'PROHIBITED' ? 'sg-pill-danger' : 'sg-pill-warning'
                        }`}
                      >
                        {c.severity}
                      </span>
                    </td>
                    <td>
                      <span className={`sg-pill sg-pill-rel-${rel.tone}`}>{rel.label}</span>
                    </td>
                    <td>
                      <div className="sg-pair-cell">
                        <button
                          type="button"
                          className="sg-issue-link"
                          onClick={() => openJiraIssue(c.permitA)}
                        >
                          {c.permitA} ↗
                        </button>
                        <button
                          type="button"
                          className="sg-link-subtle"
                          onClick={() => onSelectPermit(c.permitA)}
                        >
                          Inspect
                        </button>
                        <span className="sg-pair-sep">×</span>
                        <button
                          type="button"
                          className="sg-issue-link"
                          onClick={() => openJiraIssue(c.permitB)}
                        >
                          {c.permitB} ↗
                        </button>
                        <button
                          type="button"
                          className="sg-link-subtle"
                          onClick={() => onSelectPermit(c.permitB)}
                        >
                          Inspect
                        </button>
                      </div>
                    </td>
                    <td className="sg-reason-cell">{c.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {expiringWithinTwoHours.length > 0 && (
        <div className="sg-expiring-block">
          <h3 className="sg-expiring-title">
            Expiring Within 2 Hours ({expiringWithinTwoHours.length})
          </h3>
          <div className="sg-expiring-list">
            {expiringWithinTwoHours.map((p) => (
              <div key={p.issueKey} className="sg-expiring-chip">
                <button
                  type="button"
                  className="sg-issue-link"
                  onClick={() => openJiraIssue(p.issueKey)}
                >
                  {p.issueKey} ↗
                </button>
                <span className="sg-expiring-name">{p.title}</span>
                <span className="sg-expiring-time">
                  {formatUtcWindow(p.startTime, p.endTime)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {overduePermits.length > 0 && (
        <div className="sg-expiring-block">
          <h3 className="sg-expiring-title">
            Overdue / Pending Hand-Back ({overduePermits.length})
          </h3>
          <div className="sg-expiring-list">
            {overduePermits.map((p) => (
              <div key={p.issueKey} className="sg-expiring-chip">
                <button
                  type="button"
                  className="sg-issue-link"
                  onClick={() => openJiraIssue(p.issueKey)}
                >
                  {p.issueKey} ↗
                </button>
                <span className="sg-expiring-name">{p.title}</span>
                <span className="sg-expiring-time">
                  {formatUtcWindow(p.startTime, p.endTime)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
