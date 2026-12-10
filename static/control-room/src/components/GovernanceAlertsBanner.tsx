import React from 'react';
import type { GovernanceAlert, GovernanceAlertCategory } from '../types';
import { IssueKeyLink } from './IssueKeyLink';

interface GovernanceAlertsBannerProps {
  alerts: GovernanceAlert[];
}

const CATEGORY_ORDER: GovernanceAlertCategory[] = [
  'REVOKED_IN_PROGRESS',
  'WINDOW_ENDED_IN_PROGRESS',
  'NO_ISSUED_PERMIT',
  'EARLY_START',
  'CLOSED_IN_PROGRESS',
];

const CATEGORY_META: Record<
  GovernanceAlertCategory,
  { heading: string; subtitle: string; icon: string }
> = {
  NO_ISSUED_PERMIT: {
    heading: 'In progress without an issued permit',
    subtitle:
      'Work was transitioned in Jira without an active ISSUED SafeGate permit. Halt unauthorized activity or attach the SafeGate SIMOPS Safety Gate workflow validator.',
    icon: '⚠',
  },
  EARLY_START: {
    heading: 'Started before the permit window',
    subtitle:
      'Jira status is In Progress before the authorized permit start time. Hold physical work until the shift window opens (Strict policy blocks only on transitions with the SafeGate validator).',
    icon: '⏱',
  },
  REVOKED_IN_PROGRESS: {
    heading: 'Permit revoked while in progress',
    subtitle:
      'An active permit was revoked or cancelled while the Jira ticket remained In Progress. Halt work immediately and re-verify safety gates.',
    icon: '🛑',
  },
  WINDOW_ENDED_IN_PROGRESS: {
    heading: 'Still in progress after permit window ended',
    subtitle:
      'The authorized permit window has ended while the Jira ticket remains In Progress. Revalidate (new permit or extension) or move the ticket out of In Progress.',
    icon: '⌛',
  },
  CLOSED_IN_PROGRESS: {
    heading: 'Permit closed — ticket still In Progress',
    subtitle:
      'The SafeGate permit was closed as work completed while the Jira ticket remained In Progress. Move the ticket to Done to finish hand-back.',
    icon: '✓',
  },
};

export const GovernanceAlertsBanner: React.FC<GovernanceAlertsBannerProps> = ({ alerts }) => {
  if (alerts.length === 0) {
    return null;
  }

  const grouped: Record<GovernanceAlertCategory, GovernanceAlert[]> = {
    REVOKED_IN_PROGRESS: [],
    WINDOW_ENDED_IN_PROGRESS: [],
    NO_ISSUED_PERMIT: [],
    EARLY_START: [],
    CLOSED_IN_PROGRESS: [],
  };
  for (const alert of alerts) {
    const cat: GovernanceAlertCategory = alert.category ?? 'NO_ISSUED_PERMIT';
    grouped[cat].push(alert);
  }

  return (
    <div className="sg-governance-groups">
      {CATEGORY_ORDER.map((category) => {
        const items = grouped[category];
        if (items.length === 0) return null;
        const meta = CATEGORY_META[category];
        return (
          <section
            key={category}
            className="sg-governance-banner"
            role="alert"
            aria-label={meta.heading}
          >
            <div className="sg-governance-header">
              <span className="sg-governance-icon" aria-hidden="true">
                {meta.icon}
              </span>
              <div>
                <h2 className="sg-governance-title">
                  {meta.heading} ({items.length})
                </h2>
                <p className="sg-governance-subtitle">{meta.subtitle}</p>
              </div>
            </div>

            <ul className="sg-governance-list">
              {items.map((alert) => (
                <li key={alert.issueKey} className="sg-governance-item">
                  <div className="sg-governance-item-top">
                    <IssueKeyLink issueKey={alert.issueKey} />
                    <span className="sg-pill sg-pill-danger">Jira: {alert.jiraStatusName}</span>
                    <span className="sg-pill sg-pill-neutral">PTW: {alert.permitStatus}</span>
                    <span
                      className={`sg-pill ${
                        alert.simopsStatus === 'PROHIBITED'
                          ? 'sg-pill-danger'
                          : alert.simopsStatus === 'RESTRICTED'
                            ? 'sg-pill-warning'
                            : 'sg-pill-neutral'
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
      })}
    </div>
  );
};
