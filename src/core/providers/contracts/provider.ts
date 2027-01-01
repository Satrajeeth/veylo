import type { ProviderId } from '../../../storage/types';

export interface RemoteViewer {
  remoteId: string;
  login: string;
  displayName: string;
  avatarUrl: string | null;
  scopes: string[];
}

export interface RemoteRepository {
  remoteId: string;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  isPrivate: boolean;
  defaultBranch: string;
  openIssuesCount: number;
  updatedAt: string;
}

export interface RemoteIssue {
  remoteId: string;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  isPullRequest: boolean;
  authorLogin: string | null;
  labels: string[];
  assignees: string[];
  parentRemoteId?: string | null;
  parentNumber?: number | null;
  url: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteComment {
  remoteId: string;
  authorLogin: string;
  body: string;
  url: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteProjectFieldOption {
  id: string;
  name: string;
  color?: string | null;
}

export interface RemoteProjectField {
  remoteId: string;
  name: string;
  dataType: 'SINGLE_SELECT' | 'TEXT' | 'NUMBER' | 'DATE' | 'ITERATION';
  options: RemoteProjectFieldOption[];
}

export interface RemoteProjectItem {
  remoteId: string;
  contentType: 'ISSUE' | 'PULL_REQUEST' | 'DRAFT_ISSUE';
  issueRemoteId: string | null;
  title: string;
  body: string | null;
  status: string | null;
  priority: string | null;
  updatedAt: string;
}

export interface RemoteProject {
  remoteId: string;
  owner: string;
  number: number;
  title: string;
  shortDescription: string | null;
  url: string | null;
  isClosed: boolean;
  updatedAt: string;
  fields: RemoteProjectField[];
  items: RemoteProjectItem[];
}

export interface PullRepoResult {
  notModified: boolean;
  etag: string | null;
  issues: RemoteIssue[];
}

export interface RateLimitSnapshot {
  remaining: number | null;
  limit: number | null;
  resetAt: string | null;
  retryAfterMs: number | null;
}

export interface RemoteProjectHeader {
  remoteId: string;
  number: number;
  updatedAt: string;
}

export interface TaskProvider {
  readonly id: ProviderId;
  readonly displayName: string;

  getViewer(): Promise<RemoteViewer>;
  listRepositories(): Promise<RemoteRepository[]>;
  listProjectHeaders?(owner: string): Promise<RemoteProjectHeader[]>;
  listProjects(owner: string): Promise<RemoteProject[]>;
  pullRepositoryIssues(args: {
    owner: string;
    repo: string;
    since?: string | null;
    etag?: string | null;
  }): Promise<PullRepoResult>;
  pullRepositoryIssuesWithParents?(args: {
    owner: string;
    repo: string;
    since?: string | null;
  }): Promise<RemoteIssue[]>;
  listIssueComments(args: { owner: string; repo: string; issueNumber: number }): Promise<RemoteComment[]>;
  listIssueSubIssues?(args: {
    owner: string;
    repo: string;
    issueNumber: number;
  }): Promise<{ remoteId: string; number: number }[]>;
  getIssue(args: { owner: string; repo: string; issueNumber: number }): Promise<RemoteIssue | null>;
  findRecentIssueByTitle(args: {
    owner: string;
    repo: string;
    title: string;
  }): Promise<RemoteIssue | null>;
  createIssue(args: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    labels?: string[];
    assignees?: string[];
  }): Promise<RemoteIssue>;
  updateIssue(args: {
    owner: string;
    repo: string;
    issueNumber: number;
    patch: {
      title?: string;
      body?: string;
      state?: 'open' | 'closed';
      labels?: string[];
      assignees?: string[];
    };
  }): Promise<RemoteIssue>;
  addComment(args: {
    owner: string;
    repo: string;
    issueNumber: number;
    body: string;
  }): Promise<RemoteComment>;
  updateProjectItemSingleSelect(args: {
    projectRemoteId: string;
    itemRemoteId: string;
    fieldRemoteId: string;
    optionId: string;
  }): Promise<{ updatedAt: string }>;
  getRateLimit(): RateLimitSnapshot;
}

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterMs: number | null = null,
    public readonly rateLimitResetAt: string | null = null,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}
