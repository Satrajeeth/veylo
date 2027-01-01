import {
  ProviderHttpError,
  type PullRepoResult,
  type RateLimitSnapshot,
  type RemoteComment,
  type RemoteIssue,
  type RemoteProject,
  type RemoteProjectField,
  type RemoteProjectHeader,
  type RemoteProjectItem,
  type RemoteRepository,
  type RemoteViewer,
  type TaskProvider,
} from '../contracts/provider';
import { GitHubHttpClient, type GitHubClientOptions } from './client';

interface GhUserApi {
  node_id?: string;
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string | null;
}

interface GhRepoApi {
  node_id?: string;
  id: number;
  owner: { login: string };
  name: string;
  full_name: string;
  description?: string | null;
  private: boolean;
  default_branch: string;
  open_issues_count: number;
  updated_at: string;
}

interface GhIssueApi {
  node_id?: string;
  id: number;
  number: number;
  title: string;
  body?: string | null;
  state: 'open' | 'closed';
  pull_request?: unknown;
  user?: { login: string } | null;
  labels?: { name: string }[];
  assignees?: { login: string }[];
  html_url?: string | null;
  created_at: string;
  updated_at: string;
}

interface GhCommentApi {
  node_id?: string;
  id: number;
  user?: { login: string } | null;
  body?: string | null;
  html_url?: string | null;
  created_at: string;
  updated_at: string;
}

function mapIssue(raw: GhIssueApi): RemoteIssue {
  return {
    remoteId: raw.node_id ?? String(raw.id),
    number: raw.number,
    title: raw.title,
    body: raw.body ?? '',
    state: raw.state,
    isPullRequest: Boolean(raw.pull_request),
    authorLogin: raw.user?.login ?? null,
    labels: (raw.labels ?? []).map((l) => l.name),
    assignees: (raw.assignees ?? []).map((a) => a.login),
    url: raw.html_url ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function mapComment(raw: GhCommentApi): RemoteComment {
  return {
    remoteId: raw.node_id ?? String(raw.id),
    authorLogin: raw.user?.login ?? 'unknown',
    body: raw.body ?? '',
    url: raw.html_url ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

const REPO_ISSUES_HIERARCHY_QUERY = `
query VeyloRepoIssuesHierarchy($owner: String!, $name: String!, $cursor: String, $since: DateTime) {
  repository(owner: $owner, name: $name) {
    issues(
      first: 100
      after: $cursor
      filterBy: { since: $since }
      orderBy: { field: UPDATED_AT, direction: DESC }
    ) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        number
        title
        body
        state
        url
        createdAt
        updatedAt
        author { login }
        labels(first: 20) { nodes { name } }
        assignees(first: 10) { nodes { login } }
        parent { id number }
      }
    }
  }
}`;

const PROJECT_HEADERS_QUERY = `
query VeyloProjectHeaders($login: String!) {
  user(login: $login) {
    projectsV2(first: 20) {
      nodes {
        id
        number
        updatedAt
      }
    }
  }
}`;

const PROJECTS_V2_QUERY = `
query VeyloListProjects($login: String!) {
  user(login: $login) {
    projectsV2(first: 20) {
      nodes {
        id
        number
        title
        shortDescription
        url
        closed
        updatedAt
        fields(first: 25) {
          nodes {
            ... on ProjectV2Field { id name dataType }
            ... on ProjectV2SingleSelectField {
              id name dataType
              options { id name color }
            }
          }
        }
        items(first: 50) {
          nodes {
            id
            type
            updatedAt
            content {
              ... on Issue { id title body }
              ... on PullRequest { id title body }
              ... on DraftIssue { id title body }
            }
            fieldValues(first: 15) {
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue {
                  name
                  field { ... on ProjectV2FieldCommon { name } }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const UPDATE_PROJECT_SELECT_MUTATION = `
mutation VeyloUpdateProjectSelect(
  $projectId: ID!
  $itemId: ID!
  $fieldId: ID!
  $optionId: String!
) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $projectId
    itemId: $itemId
    fieldId: $fieldId
    value: { singleSelectOptionId: $optionId }
  }) {
    projectV2Item { id updatedAt }
  }
}`;

export class GitHubProvider implements TaskProvider {
  readonly id = 'github' as const;
  readonly displayName = 'GitHub';
  private readonly client: GitHubHttpClient;

  constructor(options: GitHubClientOptions) {
    this.client = new GitHubHttpClient(options);
  }

  getRateLimit(): RateLimitSnapshot {
    return this.client.getRateLimit();
  }

  async getViewer(): Promise<RemoteViewer> {
    const res = await this.client.request<GhUserApi>('/user');
    if (!res.data) throw new ProviderHttpError('Empty /user response from GitHub', 502);
    const scopeHeader = res.headers.get('x-oauth-scopes') ?? '';
    return {
      remoteId: res.data.node_id ?? String(res.data.id),
      login: res.data.login,
      displayName: res.data.name ?? res.data.login,
      avatarUrl: res.data.avatar_url ?? null,
      scopes: scopeHeader.split(',').map((s) => s.trim()).filter(Boolean),
    };
  }

  async listRepositories(): Promise<RemoteRepository[]> {
    const repos = await this.client.paginate<GhRepoApi>('/user/repos?per_page=100&sort=updated', 3);
    return repos.map((r) => ({
      remoteId: r.node_id ?? String(r.id),
      owner: r.owner.login,
      name: r.name,
      fullName: r.full_name,
      description: r.description ?? null,
      isPrivate: r.private,
      defaultBranch: r.default_branch,
      openIssuesCount: r.open_issues_count,
      updatedAt: r.updated_at,
    }));
  }

  async listProjectHeaders(owner: string): Promise<RemoteProjectHeader[]> {
    interface HeaderRes {
      user?: {
        projectsV2?: {
          nodes: { id: string; number: number; updatedAt: string }[];
        };
      };
    }
    const data = await this.client.graphql<HeaderRes>(PROJECT_HEADERS_QUERY, { login: owner });
    return (data.user?.projectsV2?.nodes ?? []).map((n) => ({
      remoteId: n.id,
      number: n.number,
      updatedAt: n.updatedAt,
    }));
  }

  async listProjects(owner: string): Promise<RemoteProject[]> {
    interface GqlRes {
      user?: {
        projectsV2?: {
          nodes: {
            id: string;
            number: number;
            title: string;
            shortDescription?: string | null;
            url?: string | null;
            closed: boolean;
            updatedAt: string;
            fields: {
              nodes: {
                id?: string;
                name?: string;
                dataType?: string;
                options?: { id: string; name: string; color?: string | null }[];
              }[];
            };
            items: {
              nodes: {
                id: string;
                type: 'ISSUE' | 'PULL_REQUEST' | 'DRAFT_ISSUE';
                updatedAt: string;
                content?: { id?: string; title?: string; body?: string | null } | null;
                fieldValues: {
                  nodes: {
                    name?: string;
                    field?: { name?: string };
                  }[];
                };
              }[];
            };
          }[];
        };
      };
    }

    const data = await this.client.graphql<GqlRes>(PROJECTS_V2_QUERY, { login: owner });
    const nodes = data.user?.projectsV2?.nodes ?? [];
    return nodes.map((p) => {
      const fields: RemoteProjectField[] = (p.fields.nodes ?? [])
        .filter((f) => f.id && f.name)
        .map((f) => ({
          remoteId: f.id!,
          name: f.name!,
          dataType: (f.dataType as RemoteProjectField['dataType']) ?? 'TEXT',
          options: f.options ?? [],
        }));

      const items: RemoteProjectItem[] = (p.items.nodes ?? []).map((it) => {
        let status: string | null = null;
        let priority: string | null = null;
        for (const fv of it.fieldValues.nodes ?? []) {
          const fname = fv.field?.name?.toLowerCase();
          if (fname === 'status' && fv.name) status = fv.name;
          if (fname === 'priority' && fv.name) priority = fv.name;
        }
        return {
          remoteId: it.id,
          contentType: it.type,
          issueRemoteId: it.content?.id ?? null,
          title: it.content?.title ?? 'Untitled item',
          body: it.content?.body ?? null,
          status,
          priority,
          updatedAt: it.updatedAt,
        };
      });

      return {
        remoteId: p.id,
        owner,
        number: p.number,
        title: p.title,
        shortDescription: p.shortDescription ?? null,
        url: p.url ?? null,
        isClosed: p.closed,
        updatedAt: p.updatedAt,
        fields,
        items,
      };
    });
  }

  async pullRepositoryIssuesWithParents(args: {
    owner: string;
    repo: string;
    since?: string | null;
  }): Promise<RemoteIssue[]> {
    interface GqlIssueNode {
      id: string;
      number: number;
      title: string;
      body?: string | null;
      state: 'OPEN' | 'CLOSED';
      url?: string | null;
      createdAt: string;
      updatedAt: string;
      author?: { login: string } | null;
      labels?: { nodes: { name: string }[] } | null;
      assignees?: { nodes: { login: string }[] } | null;
      parent?: { id: string; number: number } | null;
    }
    interface GqlRes {
      repository?: {
        issues?: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: GqlIssueNode[];
        };
      };
    }

    const out: RemoteIssue[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const data: GqlRes = await this.client.graphql<GqlRes>(REPO_ISSUES_HIERARCHY_QUERY, {
        owner: args.owner,
        name: args.repo,
        cursor,
        since: args.since ?? null,
      });
      const conn = data.repository?.issues;
      if (!conn) break;
      for (const n of conn.nodes ?? []) {
        out.push({
          remoteId: n.id,
          number: n.number,
          title: n.title,
          body: n.body ?? '',
          state: n.state === 'CLOSED' ? 'closed' : 'open',
          isPullRequest: false,
          authorLogin: n.author?.login ?? null,
          labels: (n.labels?.nodes ?? []).map((l) => l.name),
          assignees: (n.assignees?.nodes ?? []).map((a) => a.login),
          parentRemoteId: n.parent?.id ?? null,
          parentNumber: n.parent?.number ?? null,
          url: n.url ?? null,
          createdAt: n.createdAt,
          updatedAt: n.updatedAt,
        });
      }
      if (!conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) break;
      cursor = conn.pageInfo.endCursor;
    }
    return out;
  }

  async pullRepositoryIssues(args: {
    owner: string;
    repo: string;
    since?: string | null;
    etag?: string | null;
  }): Promise<PullRepoResult> {
    const params = new URLSearchParams({ state: 'all', per_page: '100', sort: 'updated' });
    if (args.since) params.set('since', args.since);
    const path = `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues?${params.toString()}`;
    const res = await this.client.request<GhIssueApi[]>(path, { etag: args.etag });
    if (res.notModified) {
      return { notModified: true, etag: res.etag, issues: [] };
    }
    const all: GhIssueApi[] = Array.isArray(res.data) ? [...res.data] : [];
    let nextUrl = res.nextUrl;
    for (let page = 1; page < 10 && nextUrl; page += 1) {
      const nextRes = await this.client.request<GhIssueApi[]>(nextUrl);
      if (Array.isArray(nextRes.data)) all.push(...nextRes.data);
      nextUrl = nextRes.nextUrl;
    }
    return { notModified: false, etag: res.etag, issues: all.map(mapIssue) };
  }

  async listIssueComments(args: { owner: string; repo: string; issueNumber: number }): Promise<RemoteComment[]> {
    const path = `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues/${args.issueNumber}/comments?per_page=100`;
    const rows = await this.client.paginate<GhCommentApi>(path, 5);
    return rows.map(mapComment);
  }

  async listIssueSubIssues(args: {
    owner: string;
    repo: string;
    issueNumber: number;
  }): Promise<{ remoteId: string; number: number }[]> {
    try {
      const path = `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues/${args.issueNumber}/sub_issues?per_page=100`;
      const rows = await this.client.request<GhIssueApi[]>(path);
      return (rows.data ?? []).map((r) => ({
        remoteId: r.node_id ?? String(r.id),
        number: r.number,
      }));
    } catch (err) {
      if (err instanceof ProviderHttpError && (err.status === 404 || err.status === 403 || err.status === 410)) {
        return [];
      }
      return [];
    }
  }

  async getIssue(args: { owner: string; repo: string; issueNumber: number }): Promise<RemoteIssue | null> {
    try {
      const res = await this.client.request<GhIssueApi>(
        `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues/${args.issueNumber}`,
      );
      return res.data ? mapIssue(res.data) : null;
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 404) return null;
      throw err;
    }
  }

  async findRecentIssueByTitle(args: {
    owner: string;
    repo: string;
    title: string;
  }): Promise<RemoteIssue | null> {
    const res = await this.client.request<GhIssueApi[]>(
      `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues?state=all&sort=created&direction=desc&per_page=20`,
    );
    const target = args.title.trim().toLowerCase();
    const match = (res.data ?? []).find((i) => i.title.trim().toLowerCase() === target);
    return match ? mapIssue(match) : null;
  }

  async createIssue(args: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    labels?: string[];
    assignees?: string[];
  }): Promise<RemoteIssue> {
    const res = await this.client.request<GhIssueApi>(
      `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues`,
      {
        method: 'POST',
        body: {
          title: args.title,
          body: args.body,
          labels: args.labels ?? [],
          assignees: args.assignees ?? [],
        },
      },
    );
    if (!res.data) throw new ProviderHttpError('Empty createIssue response', 502);
    return mapIssue(res.data);
  }

  async updateIssue(args: {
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
  }): Promise<RemoteIssue> {
    const res = await this.client.request<GhIssueApi>(
      `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues/${args.issueNumber}`,
      {
        method: 'PATCH',
        body: args.patch,
      },
    );
    if (!res.data) throw new ProviderHttpError('Empty updateIssue response', 502);
    return mapIssue(res.data);
  }

  async addComment(args: {
    owner: string;
    repo: string;
    issueNumber: number;
    body: string;
  }): Promise<RemoteComment> {
    const res = await this.client.request<GhCommentApi>(
      `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues/${args.issueNumber}/comments`,
      {
        method: 'POST',
        body: { body: args.body },
      },
    );
    if (!res.data) throw new ProviderHttpError('Empty addComment response', 502);
    return mapComment(res.data);
  }

  async updateProjectItemSingleSelect(args: {
    projectRemoteId: string;
    itemRemoteId: string;
    fieldRemoteId: string;
    optionId: string;
  }): Promise<{ updatedAt: string }> {
    interface MutRes {
      updateProjectV2ItemFieldValue: { projectV2Item: { id: string; updatedAt: string } };
    }
    const data = await this.client.graphql<MutRes>(UPDATE_PROJECT_SELECT_MUTATION, {
      projectId: args.projectRemoteId,
      itemId: args.itemRemoteId,
      fieldId: args.fieldRemoteId,
      optionId: args.optionId,
    });
    return { updatedAt: data.updateProjectV2ItemFieldValue.projectV2Item.updatedAt };
  }
}
