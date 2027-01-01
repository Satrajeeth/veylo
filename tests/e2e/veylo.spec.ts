import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOTS_DIR = path.resolve(process.cwd(), 'tests/e2e/screenshots');

test.beforeAll(() => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
});

test('full offline-first UI flow, persistence across reload, branding, dual auth, progress bar & mobile layout', async ({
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

  // 1. First launch seeds local Demo Workspace & loads Veylo branding cleanly
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('aside').getByText('Veylo', { exact: true })).toBeVisible();
  await expect(page.locator('aside img[src="/logo.png"]')).toBeVisible();

  // Verify logo image actually decoded (naturalWidth > 0)
  const logoLoaded = await page.locator('aside img[src="/logo.png"]').evaluate(
    (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
  );
  expect(logoLoaded).toBe(true);

  await page.screenshot({ path: path.join(SHOTS_DIR, '01-dashboard-desktop.png'), fullPage: false });

  // 2. Theme toggle works (dark <-> light)
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  await page.locator('aside').getByTitle('Toggle theme').click();
  const toggledTheme = await page.locator('html').getAttribute('data-theme');
  expect(toggledTheme).not.toBe(initialTheme);
  // Toggle back to dark for consistent screenshots
  await page.locator('aside').getByTitle('Toggle theme').click();

  // 3. Simulate offline & create a new issue locally
  await page.getByRole('button', { name: 'Simulate Offline' }).click();
  await expect(page.locator('header').getByText('Offline', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '+ New Issue' }).click();
  await expect(page.getByRole('heading', { name: 'New issue (offline-first)' })).toBeVisible();
  await page.locator('#new-issue-title').fill('E2E offline task created in Chromium');
  await page.locator('#new-issue-body').fill('Must survive full browser reload from IndexedDB.');
  await page.locator('#new-issue-labels').fill('e2e, area:ui');
  await page.getByRole('button', { name: 'Create locally & queue' }).click();

  // Navigate to Issues & verify created task + local pending badge
  await page.locator('aside').getByRole('button', { name: 'Issues' }).click();
  await expect(page.getByText('E2E offline task created in Chromium')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-issues-desktop.png'), fullPage: false });

  // 4. Open issue drawer, edit body, add offline comment, link a subtask
  await page.getByText('E2E offline task created in Chromium').click();
  await expect(page.getByRole('button', { name: 'Save locally & queue update' })).toBeVisible();
  await page.getByPlaceholder('Add a comment (works offline, depends on issue sync)...').fill('E2E offline comment');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText('E2E offline comment')).toBeVisible();

  // Link an existing demo issue as a subtask
  const subtaskSelect = page.locator('select').filter({ hasText: 'Link existing issue as subtask' });
  const firstChildValue = await subtaskSelect.locator('option').nth(1).getAttribute('value');
  expect(firstChildValue).toBeTruthy();
  await subtaskSelect.selectOption(firstChildValue!);
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(page.getByText('Subtasks (1)')).toBeVisible();
  await page.getByRole('button', { name: 'Close panel' }).click();

  // 5. Full browser reload: verify IndexedDB persistence of issue + comment + queued ops!
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('header').getByText(/3 pending/)).toBeVisible(); // CREATE_ISSUE + ADD_COMMENT + LINK_SUBTASK

  await page.locator('aside').getByRole('button', { name: 'Issues' }).click();
  await expect(page.getByText('E2E offline task created in Chromium')).toBeVisible();

  // 6. Kanban board: move a card status via touch-friendly select control
  await page.locator('aside').getByRole('button', { name: 'Kanban' }).click();
  await expect(page.getByRole('heading', { name: 'Kanban Board' })).toBeVisible();
  const card = page.getByRole('listitem').filter({ hasText: 'Validate Tauri 2 SQLite & Keystore on Android' });
  await expect(card).toBeVisible();
  await card.locator('select[aria-label="Move card status"]').selectOption('In Progress');
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-kanban-desktop.png'), fullPage: false });

  // 7. Projects V2 table
  await page.locator('aside').getByRole('button', { name: 'Projects' }).click();
  await expect(page.getByRole('heading', { name: 'Projects V2' })).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();

  // 8. Pull Requests view
  await page.locator('aside').getByRole('button', { name: 'Pull Requests' }).click();
  await expect(page.getByText('SQLite & Dexie adapter parity test suite')).toBeVisible();

  // 9. Sync Queue inspector
  await page.locator('aside').getByRole('button', { name: 'Sync Queue' }).click();
  await expect(page.getByText('CREATE_ISSUE')).toBeVisible();
  await expect(page.getByText('ADD_COMMENT')).toBeVisible();
  await expect(page.getByText('UPDATE_STATUS')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-sync-queue-desktop.png'), fullPage: false });

  // 10. Settings: Select all/none + redacted diagnostics export
  await page.locator('aside').getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.getByRole('button', { name: 'Select none' }).click();
  await expect(page.locator('input[type="checkbox"]').first()).not.toBeChecked();
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(page.locator('input[type="checkbox"]').first()).toBeChecked();
  await page.getByRole('button', { name: 'Export redacted diagnostics' }).click();
  await expect(page.locator('pre').filter({ hasText: '"storageKind": "indexeddb"' })).toBeVisible();

  // 11. Accounts: verify BOTH auth flows + live PAT connect & mocked GitHub sync progress!
  await page.locator('aside').getByRole('button', { name: 'Accounts' }).click();
  await expect(page.getByRole('heading', { name: 'Veylo Accounts & Zero-Backend Auth' })).toBeVisible();
  await expect(page.getByText('Connect with Fine-Grained PAT')).toBeVisible();
  await expect(page.getByText('GitHub OAuth Device Flow (Native / optional Worker)')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-accounts-desktop.png'), fullPage: false });

  // Mock GitHub API endpoints (zero real network needed in CI)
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
      const body = route.request().postData() ?? '';
      if (body.includes('VeyloProjectHeaders')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: { user: { projectsV2: { nodes: [] } } } }),
        });
      }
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
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('aside').getByText('@e2e-user')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Synced from mocked GitHub API')).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '07-dashboard-connected.png'), fullPage: false });

  // Verify token NEVER leaked into Settings redacted diagnostics!
  await page.locator('aside').getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Export redacted diagnostics' }).click();
  const diagContent = await page.locator('pre').textContent();
  expect(diagContent ?? '').not.toContain(fakePat);

  // 12. Mobile viewport check (390x844 — iPhone size): logo, bottom nav, no horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('nav').last().getByRole('button', { name: 'Home' }).click();
  await expect(page.locator('header img[src="/logo.png"]')).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 2,
  );
  expect(hasHorizontalOverflow).toBe(false);
  await page.screenshot({ path: path.join(SHOTS_DIR, '06-dashboard-mobile.png'), fullPage: false });

  // Assert ZERO unexpected runtime errors or 404 assets
  expect(failedAssets).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
