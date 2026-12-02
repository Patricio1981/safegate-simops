import React from 'react';
import type { ControlRoomKpis } from '../types';

interface KpiStripProps {
  kpis: ControlRoomKpis;
}

export const KpiStrip: React.FC<KpiStripProps> = ({ kpis }) => {
  return (
    <section className="sg-kpi-strip" aria-label="Control Room Key Performance Indicators">
      <article className="sg-kpi-card sg-kpi-neutral">
        <div className="sg-kpi-label">Active Permits</div>
        <div className="sg-kpi-value">{kpis.activePermits}</div>
        <div className="sg-kpi-meta">{kpis.issuedPermits} issued · live shift</div>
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
        <div className="sg-kpi-label">Expiring ≤ 2h</div>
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
          {kpis.governanceAlerts > 0
            ? 'Jira In Progress without PTW!'
            : 'All Jira statuses compliant'}
        </div>
      </article>
    </section>
  );
};
