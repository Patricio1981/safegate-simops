import type {
  JiraIssueSnapshot,
  JiraProjectPermission,
  JiraSyncAdapter,
} from './jiraSync';

export async function assertProjectPermission(
  jira: JiraSyncAdapter,
  projectKey: string,
  permission: JiraProjectPermission,
): Promise<void> {
  const allowed = await jira.checkProjectPermission(projectKey, permission);
  if (!allowed) {
    throw new Error(
      `Access denied: missing Jira "${permission}" permission on project "${projectKey}".`,
    );
  }
}

export async function assertIssueEditAccess(
  jira: JiraSyncAdapter,
  issueKey: string,
  projectKey: string,
  actionDescription: string,
): Promise<JiraIssueSnapshot> {
  const [canEditProject, canEditIssue, jiraIssue] = await Promise.all([
    jira.checkProjectPermission(projectKey, 'EDIT_ISSUES'),
    jira.checkIssuePermission
      ? jira.checkIssuePermission(issueKey, 'EDIT_ISSUES')
      : Promise.resolve(true),
    jira.fetchIssue(issueKey),
  ]);

  if (!canEditProject || !canEditIssue || !jiraIssue) {
    throw new Error(
      `Access denied: Jira "EDIT_ISSUES" permission and accessible issue "${issueKey}" are required to ${actionDescription}.`,
    );
  }

  if (jiraIssue.projectKey.trim().toUpperCase() !== projectKey) {
    throw new Error(
      `Cross-project issue access denied: issue "${issueKey}" belongs to project "${jiraIssue.projectKey}", not "${projectKey}".`,
    );
  }

  return jiraIssue;
}