import type { TaskProvider, RateLimitSnapshot } from '../contracts/provider';

const NOT_IMPLEMENTED = () =>
  Promise.reject(new Error('GitLab provider is scheduled for Phase 6 (P3) behind TaskProvider contract.'));

export class GitLabProvider implements TaskProvider {
  readonly id = 'gitlab' as const;
  readonly displayName = 'GitLab (Roadmap P3)';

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
