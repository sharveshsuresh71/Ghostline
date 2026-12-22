import type { IssueState, SourceReader, SourceScope } from "@ghostline/actions";
import type { JiraClient } from "./jira.js";

/**
 * Permission-aware reader for the action service. Missing and inaccessible issues both return null.
 * Only issue records are supported. Any other evidence record returns null, which blocks execution.
 * That is the conservative default for comment evidence until comment revalidation is implemented.
 */
export class JiraSourceReader implements SourceReader {
  constructor(
    private readonly jira: JiraClient,
    private readonly workspaceId: string,
  ) {}

  async readIssue(scope: SourceScope, issueId: string): Promise<IssueState | null> {
    if (scope.workspaceId !== this.workspaceId) return null;
    const issue = await this.jira.getIssue(issueId);
    if (!issue) return null;
    return { id: issue.id, key: issue.key, projectKey: issue.projectKey, status: issue.status, statusCategory: issue.statusCategory };
  }

  async readRecordUpdatedAt(scope: SourceScope, recordId: string): Promise<Date | null> {
    if (scope.workspaceId !== this.workspaceId) return null;
    const issue = await this.jira.getIssue(recordId);
    return issue ? issue.updatedAt : null;
  }
}
