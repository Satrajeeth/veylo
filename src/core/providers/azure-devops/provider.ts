import type { TaskProvider, RateLimitSnapshot } from '../contracts/provider';

const NOT_IMPLEMENTED = () =>
  Promise.reject(new Error('Azure DevOps provider is scheduled for Phase 6 (P3) behind TaskProvider contract.'));

export class AzureDevOpsProvider implements TaskProvider {
  readonly id = 'azure-devops' as const;
  readonly displayName = 'Azure DevOps (Roadmap P3)';

  getViewer = NOT_IMPLEMENTED;
  listRepositories = NOT_IMPLEMENTED;
  listProjects = NOT_IMPLEMENTED;
  pullRepositoryIssues = NOT_IMPLEMENTED;
  listIssueComments = NOT_IMPLEMENTED;
  getIssue = NOT_IMPLEMENTED;
  findRecentIssueByTitle = NOT_IMPLEMENTED;
  createIssue = NOT_IMPLEMENTED;
  updateIssue = NOT_IMPLEMENTED;
  addComment = NOT_IMPLEMENTED;
  updateProjectItemSingleSelect = NOT_IMPLEMENTED;

  getRateLimit(): RateLimitSnapshot {
    return { remaining: null, limit: null, resetAt: null, retryAfterMs: null };
  }
}
