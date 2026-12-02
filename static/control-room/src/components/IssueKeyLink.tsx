import React from 'react';
import { isSyntheticDemoKey, openJiraIssue } from '../utils';

interface IssueKeyLinkProps {
  issueKey: string;
  className?: string;
  label?: string;
}

/** Renders a Jira link only for real issues; synthetic demo keys stay local labels. */
export const IssueKeyLink: React.FC<IssueKeyLinkProps> = ({
  issueKey,
  className = 'sg-issue-link',
  label,
}) => {
  if (isSyntheticDemoKey(issueKey)) {
    return (
      <span className="sg-seed-key-plain" title="Local deterministic demo record">
        {label ?? issueKey}
      </span>
    );
  }

  return (
    <button type="button" className={className} onClick={() => openJiraIssue(issueKey)}>
      {label ?? `${issueKey} ↗`}
    </button>
  );
};