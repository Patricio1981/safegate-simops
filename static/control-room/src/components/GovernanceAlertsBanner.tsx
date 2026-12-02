import React from 'react';
import type { GovernanceAlert } from '../types';
import { openJiraIssue } from '../utils';

interface GovernanceAlertsBannerProps {
  alerts: GovernanceAlert[];
}

export const GovernanceAlertsBanner: React.FC<GovernanceAlertsBannerProps> = ({ alerts }) => {
  if (alerts.length === 0) {
    return null;
  }

  return (
    <section className="sg-governance-banner" role="alert" aria-label="Governance Alerts">
      <div className="sg-governance-header">
        <span className="sg-governance-icon" aria-hidden="true">
          ⚠
        </span>
        <div>
          <h2 className="sg-governance-title">
            Governance Alert — {alerts.length} Jira{' '}
            {alerts.length === 1 ? 'Ticket' : 'Tickets'} Advanced Without an Issued Permit
          </h2>
          <p className="sg-governance-sub">
            Work was transitioned manually in Jira without deterministic SafeGate PTW authorization.
            Halt unauthorized activity or open the issue to resolve gates.
          </p>
        </div>
      </div>

      <ul className="sg-governance-list">
        {alerts.map((alert) => (
          <li key={alert.issueKey} className="sg-governance-item">
            <div className="sg-governance-item-top">
              <button
                type="button"
                className="sg-issue-link"
                onClick={() => openJiraIssue(alert.issueKey)}
              >
                {alert.issueKey} ↗
              </button>
              <span className="sg-pill sg-pill-danger">Jira: {alert.jiraStatusName}</span>
              <span className="sg-pill sg-pill-neutral">PTW: {alert.permitStatus}</span>
              <span
                className={`sg-pill ${
                  alert.simopsStatus === 'PROHIBITED'
                    ? 'sg-pill-danger'
                    : alert.simopsStatus === 'RESTRICTED'
                      ? 'sg-pill-warning'
                      : 'sg-pill-info'
                }`}
              >
                SIMOPS: {alert.simopsStatus}
              </span>
            </div>
            <p className="sg-governance-msg">{alert.message}</p>
          </li>
        ))}
      </ul>
    </section>
  );
};
