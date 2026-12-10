import React from 'react';
import type { ControlRoomKpis, GovernanceAlert } from '../types';

interface KpiStripProps {
  kpis: ControlRoomKpis;
  governanceAlerts?: GovernanceAlert[];
}

function summarizeGovernanceKpi(
  alerts: GovernanceAlert[],
  count: number,
  pendingHandBack: number,
): string {
  if (count === 0) return 'All Jira statuses compliant';
  const revoked = alerts.filter((a) => a.category === 'REVOKED_IN_PROGRESS').length;
  const windowEnded = alerts.filter((a) => a.category === 'WINDOW_ENDED_IN_PROGRESS').length;
  const noIssued = alerts.filter(
    (a) => !a.category || a.category === 'NO_ISSUED_PERMIT',
  ).length;
  const early = alerts.filter((a) => a.category === 'EARLY_START').length;
  const closedInProgress = alerts.filter((a) => a.category === 'CLOSED_IN_PROGRESS').length;
  const parts: string[] = [];
  if (revoked > 0) parts.push(`${revoked} revoked in progress`);
  if (windowEnded > 0) parts.push(`${windowEnded} window ended`);
  if (noIssued > 0) parts.push(`${noIssued} without issued permit`);
  if (early > 0) parts.push(`${early} started early`);
  if (closedInProgress > 0) parts.push(`${closedInProgress} closed, move ticket to Done`);
  if (pendingHandBack > 0) parts.push(`${pendingHandBack} overdue, pending hand-back`);
  return parts.length > 0 ? parts.join(' · ') : 'Review governance alerts';
}

export const KpiStrip: React.FC<KpiStripProps> = ({ kpis, governanceAlerts = [] }) => {
  return (
    <section className="sg-kpi-strip" aria-label="Control Room Key Performance Indicators">
      <article className="sg-kpi-card sg-kpi-neutral">
        <div className="sg-kpi-label">Issued Permits (Live)</div>
        <div className="sg-kpi-value">{kpis.issuedPermits}</div>
        <div className="sg-kpi-meta">
          {kpis.pendingPermits ?? 0} pending approval (not authorized)
        </div>
      </article>

      <article
        className={`sg-kpi-card ${
          kpis.prohibitedCollisions > 0 ? 'sg-kpi-danger sg-pulse-border' : 'sg-kpi-ok'
        }`}
      >
        <div className="sg-kpi-label">Prohibited Collisions</div>
        <div className="sg-kpi-value">{kpis.prohibitedCollisions}</div>
        <div className="sg-kpi-meta">
          {kpis.prohibitedCollisions > 0
            ? 'Hard block — reschedule required'
            : 'No prohibited overlaps'}
        </div>
      </article>

      <article
        className={`sg-kpi-card ${kpis.restrictedGates > 0 ? 'sg-kpi-warning' : 'sg-kpi-ok'}`}
      >
        <div className="sg-kpi-label">Restricted Gates</div>
        <div className="sg-kpi-value">{kpis.restrictedGates}</div>
        <div className="sg-kpi-meta">
          {kpis.restrictedGates > 0
            ? 'Mitigation & supervisor sign-off'
            : 'No restricted gates'}
        </div>
      </article>

      <article
        className={`sg-kpi-card ${kpis.expiringSoon > 0 ? 'sg-kpi-info' : 'sg-kpi-neutral'}`}
      >
        <div className="sg-kpi-label">Issued, Expiring ≤ 2h</div>
        <div className="sg-kpi-value">{kpis.expiringSoon}</div>
        <div className="sg-kpi-meta">
          {kpis.expiringSoon > 0 ? 'Prepare shift handover' : 'No imminent expirations'}
        </div>
      </article>

      <article
        className={`sg-kpi-card ${
          kpis.governanceAlerts > 0 ? 'sg-kpi-danger sg-pulse-border' : 'sg-kpi-ok'
        }`}
      >
        <div className="sg-kpi-label">Governance Alerts</div>
        <div className="sg-kpi-value">{kpis.governanceAlerts}</div>
        <div className="sg-kpi-meta">
          {summarizeGovernanceKpi(governanceAlerts, kpis.governanceAlerts, kpis.pendingHandBack ?? 0)}
        </div>
      </article>
    </section>
  );
};
