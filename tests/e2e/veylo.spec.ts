import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOTS_DIR = path.resolve(process.cwd(), 'tests/e2e/screenshots');

test.beforeAll(() => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
});

test('redesigned Repo -> Epic -> Subparts split view, offline persistence, light/dark, dual auth & mobile', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedAssets: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().startsWith('http://127.0.0.1:4173') && res.status() >= 400) {
      failedAssets.push(`${res.status()} ${res.url()}`);
    }
  });

  // 1. First launch seeds Demo Workspace & loads Veylo logo
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const logoLoaded = await page.locator('aside img[src="/logo.png"]').evaluate(
    (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
  );
  expect(logoLoaded).toBe(true);
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-dashboard-light.png'), fullPage: false });

  // 2. Simulate offline & create a new issue locally
  await page.getByRole('button', { name: 'Simulate Offline' }).click();
  await expect(page.locator('header').getByText('Offline', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New Issue' }).click();
  await page.locator('#new-issue-title').fill('E2E offline task created in Chromium');
  await page.locator('#new-issue-body').fill('Must survive full browser reload from IndexedDB.');
  await page.locator('#new-issue-labels').fill('e2e, area:ui');
  await page.getByRole('button', { name: 'Create locally & queue' }).click();

  // 3. Navigate to Issues -> Repo Tree view (grouped by repo -> Epic -> Subparts)
  await page.locator('aside nav').getByRole('button', { name: /Issues/ }).click();
  await expect(page.locator('main section').getByText('demo-dev/veylo', { exact: true })).toBeVisible();
  await expect(page.locator('main section').getByText('demo-dev/veylo-docs', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText('0/2')).toBeVisible();
  await expect(page.locator('main').getByText('0/1')).toBeVisible();

  // 4. Click a Subpart -> verify DOCKED right split-pane inspector (no dimming overlay!)
  await page.locator('main').getByText('Add macOS & Android sideload instructions').click();
  const inspector = page.locator('aside[aria-label="Issue inspector"]');
  await expect(inspector).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-issues-split-light.png'), fullPage: false });

  // Toggle dark mode while split view is open & wait for CSS color transitions to settle
  await page.locator('aside').getByLabel('Toggle theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-issues-split-dark.png'), fullPage: false });
  await page.locator('aside').getByLabel('Toggle theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Navigate breadcrumb back UP to parent Epic & add a new subpart inline
  const breadcrumb = inspector.locator('nav[aria-label="Issue hierarchy breadcrumb"]');
  await expect(breadcrumb.getByText('demo-dev/veylo-docs')).toBeVisible();
  await breadcrumb.getByRole('button', { name: /Epic: Getting started documentation/ }).click();
  await expect(inspector.getByText('Subparts (1)')).toBeVisible();
  await inspector.getByPlaceholder('Create new subpart in this repo...').fill('Add Cloudflare Pages guide');
  await inspector.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(inspector.getByText('Subparts (2)')).toBeVisible();
  await inspector.getByLabel('Close panel').click();

  // 5. Open created offline issue, post comment, link subtask
  await page.locator('main').getByText('E2E offline task created in Chromium').click();
  await expect(inspector.getByRole('button', { name: 'Save changes' })).toBeVisible();
  await inspector.getByPlaceholder('Write a comment (works offline, depends on issue sync)...').fill('E2E offline comment');
  await inspector.getByRole('button', { name: 'Post comment' }).click();
  await expect(inspector.getByText('E2E offline comment')).toBeVisible();
  await inspector.getByLabel('Close panel').click();

  // 6. Test sidebar Repositories quick-jump narrows directly to one repo
  await page.locator('aside').getByTitle('demo-dev/veylo-docs').click();
  await expect(page.locator('main section').getByText('demo-dev/veylo-docs', { exact: true })).toBeVisible();
  await expect(page.locator('main section').getByText('demo-dev/veylo', { exact: true })).toHaveCount(0);
  await page.locator('select[aria-label="Filter by repository"]').selectOption('all');

  // 7. Full browser reload: verify IndexedDB persistence of issues + comment + pending ops!
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('header').getByText(/4 pending/)).toBeVisible();

  // 8. Kanban board
  await page.locator('aside nav').getByRole('button', { name: 'Kanban' }).click();
  await expect(page.getByRole('heading', { name: 'Kanban Board' })).toBeVisible();
  const card = page.getByRole('listitem').filter({ hasText: 'Validate Tauri 2 SQLite & Keystore on Android' });
  await card.locator('select[aria-label="Move card status"]').selectOption('In Progress');
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-kanban-light.png'), fullPage: false });

  // 9. Projects V2 & Pull Requests & Sync Queue
  await page.locator('aside nav').getByRole('button', { name: 'Projects' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.locator('aside nav').getByRole('button', { name: 'Pull Requests' }).click();
  await expect(page.getByText('SQLite & Dexie adapter parity test suite')).toBeVisible();
  await page.locator('aside nav').getByRole('button', { name: /Sync Queue/ }).click();
  await expect(page.getByText('CREATE_ISSUE').first()).toBeVisible();
  await expect(page.getByText('ADD_COMMENT')).toBeVisible();
  await expect(page.getByText('UPDATE_STATUS')).toBeVisible();

  // 10. Settings: Select none / all + redacted diagnostics
  await page.locator('aside').getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Select none' }).click();
  await expect(page.locator('input[type="checkbox"]').first()).not.toBeChecked();
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(page.locator('input[type="checkbox"]').first()).toBeChecked();
  await page.getByRole('button', { name: 'Export redacted diagnostics' }).click();
  await expect(page.locator('pre').filter({ hasText: '"storageKind": "indexeddb"' })).toBeVisible();

  // 11. Accounts: dual auth flows + mocked GitHub PAT login & sync
  await page.locator('aside').getByRole('button', { name: 'Accounts' }).click();
  await expect(page.getByText('Connect with Fine-Grained PAT')).toBeVisible();
  await expect(page.getByText('GitHub OAuth Device Flow (Native / optional Worker)')).toBeVisible();

  const fakePat = 'ghp_FAKE_E2E_TOKEN_0123456789abcdef';
  await page.route('https://api.github.com/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/user')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'x-oauth-scopes': 'repo, project' },
        body: JSON.stringify({ id: 99, node_id: 'U_99', login: 'e2e-user', name: 'E2E User', avatar_url: null }),
      });
    }
    if (url.includes('/user/repos')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 1,
            node_id: 'R_1',
            owner: { login: 'e2e-user' },
            name: 'veylo',
            full_name: 'e2e-user/veylo',
            description: 'Mock repo',
            private: false,
            default_branch: 'main',
            open_issues_count: 1,
            updated_at: '2027-01-01T00:00:00Z',
          },
        ]),
      });
    }
    if (url.includes('/sub_issues')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    if (url.includes('/issues')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { etag: '"e2e-v1"' },
        body: JSON.stringify([
          {
            id: 42,
            node_id: 'I_42',
            number: 42,
            title: 'Synced from mocked GitHub API',
            body: 'Works end-to-end in browser!',
            state: 'open',
            user: { login: 'e2e-user' },
            labels: [{ name: 'verified' }],
            assignees: ['e2e-user'],
            html_url: 'https://github.com/e2e-user/veylo/issues/42',
            created_at: '2027-01-01T00:00:00Z',
            updated_at: '2027-01-01T00:00:00Z',
          },
        ]),
      });
    }
    if (url.endsWith('/graphql')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: { user: { projectsV2: { nodes: [] } } } }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await page.getByPlaceholder('github_pat_...').fill(fakePat);
  await page.getByRole('button', { name: 'Connect GitHub' }).click();
  await expect(page.locator('aside').getByText('@e2e-user')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Synced from mocked GitHub API')).toBeVisible({ timeout: 10_000 });

  // 12. Mobile viewport (390x844): verify clean bottom nav, zero overflow, logo visible
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('nav').last().getByRole('button', { name: 'Home' }).click();
  await expect(page.locator('header img[src="/logo.png"]')).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 2,
  );
  expect(hasHorizontalOverflow).toBe(false);
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-dashboard-mobile.png'), fullPage: false });

  expect(failedAssets).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
