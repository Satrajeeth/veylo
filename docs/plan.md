# Veylo — Implementation Plan & Tasks

> **Guiding rule:** Prove **storage + sync reliability** before building the full UI, and validate **Tauri 2 mobile (Android + iOS)** early in Phase 0.
>
> **Target platforms:** Web / PWA · macOS · Android · iOS (Windows/Linux enabled by Tauri 2 later with no extra codebase).
>
> **Zero-backend constraint:** Native apps talk directly to GitHub. Web/PWA works with zero backend via a fine-grained PAT; an optional stateless Cloudflare Worker (`worker/auth/`) is only needed if browser-based OAuth login is wanted later.

## Overview & Priority Matrix

| Phase | Goal                                     | Priority | Milestone Gate                                             |
| ----- | ---------------------------------------- | -------- | ---------------------------------------------------------- |
| 0     | Foundation & Cross-Platform Spike        | P0       | App boots on Web, macOS, Android, iOS with storage + token check |
| 1     | Local Database & Transactional Outbox    | P0       | 18-table schema + atomic writes pass unit tests on SQLite & Dexie |
| 2     | GitHub Provider & Sync Engine (Core)     | P0       | Offline edit → restart → reconnect → converges with zero data loss |
| 3     | Core Offline-First UI (MVP)              | P0       | Auth, Issues, Projects V2, Sync Queue & Conflict UI usable |
| 4     | Kanban, Task Depth & Rich Local UX       | P1       | Drag-and-drop Kanban, subtasks, comments, selective sync   |
| 5     | Cross-Platform Packaging, PWA & CI/CD    | P1       | Installable Web/PWA, macOS app, Android APK, iOS build     |
| 6     | Post-MVP Expansion                       | P2 / P3  | Multi-account, PRs, CLI, local MCP, GitLab/Azure, device sync |

---

## Phase 0 — Foundation & Cross-Platform Spike (P0)

### 0.1 Repository Scaffold & Tooling
- [ ] Initialize `package.json`, Vite, Svelte, TypeScript (strict mode), and Tailwind CSS
- [ ] Initialize Tauri 2 project under `src-tauri/` with Rust toolchain config and minimal capabilities
- [ ] Create directory structure from [architecture.md](architecture.md#13-repository-structure) (`src/core/`, `src/storage/`, `src/features/`, `src/stores/`, `tests/`)
- [ ] Configure linting, formatting, and test runner (Vitest, ESLint, Prettier, `cargo fmt`, `cargo clippy`)
- [ ] Add `.gitignore` covering `node_modules/`, `dist/`, `src-tauri/target/`, `.env*`, keystores, and local DB files
- [ ] Add basic CI workflow (`.github/workflows/ci.yml`) running typecheck, unit tests, and Rust checks on PRs

### 0.2 Storage Abstraction & Cross-Platform Mobile Spike
- [ ] Define `src/storage/interface.ts` (`StorageAdapter` with transactions, CRUD, and migration hooks)
- [ ] Integrate SQLite for native targets via Tauri 2 (`src/storage/sqlite.ts`)
- [ ] Integrate IndexedDB + Dexie.js for Web/PWA (`src/storage/indexeddb.ts`)
- [ ] Verify native secure storage (macOS Keychain, Android Keystore, iOS Keychain) via a minimal read/write smoke test
- [ ] **Go/No-Go Spike:** Confirm a minimal Tauri 2 shell builds and persists one row + one secret on:
  - [ ] Web / PWA (Chrome/Safari/Firefox)
  - [ ] macOS
  - [ ] Android (emulator or device)
  - [ ] iOS (simulator or device; document Apple signing requirement)
- [ ] Document any Tauri 2 mobile caveats discovered (background execution limits, WebView quirks, secure storage plugin behavior) in `docs/`

### 0.3 Authentication Strategy Spike (No Backend)
- [ ] Verify GitHub OAuth Device Flow directly from native app (no client secret required)
- [ ] Verify fine-grained PAT auth directly from Web/PWA against GitHub REST & GraphQL CORS headers
- [ ] Record minimum required GitHub scopes / fine-grained permissions (`repo`, `project`, `read:org`, etc.)
- [ ] Ensure a strict token-redaction helper is used by all HTTP/logging utilities from day one

---

## Phase 1 — Local Database & Persistent Outbox (P0)

### 1.1 Schema & Migrations
- [ ] Create versioned migration runner under `src/storage/migrations/`
- [ ] Implement all 18 logical tables across both **SQLite** and **IndexedDB / Dexie.js**:
  - [ ] `accounts`, `repositories`, `projects`, `project_fields`, `project_items`, `project_field_values`
  - [ ] `issues`, `issue_relationships`, `comments`, `labels`, `users`, `issue_assignees`, `attachments`
  - [ ] `outbox_operations`, `sync_checkpoints`, `sync_conflicts`, `sync_logs`, `settings`
- [ ] Enforce entity invariants: `local_id` (UUID), `remote_id` (nullable), `account_id`, `remote_updated_at`, `sync_state`
- [ ] Add indexes for common queries (`account_id`, `repo_id`, `project_id`, `sync_state`, outbox `state + next_retry_at`)

### 1.2 Atomic Transactional Writes & Account Isolation
- [ ] Build repository helpers that always execute `(entity write + outbox_operations insert)` in a single DB transaction
- [ ] Implement UUID generation and `local_id -> remote_id` mapping helper (rewrites references in dependent outbox records when parent syncs)
- [ ] Enforce `account_id` scoping on every read/write query
- [ ] Add unit tests verifying rollback when either write fails, crash recovery from `SYNCING` state, and parity between SQLite and Dexie adapters

---

## Phase 2 — GitHub Provider & Synchronization Engine (P0)

### 2.1 Provider Abstraction Contracts
- [ ] Define provider-agnostic interfaces in `src/core/providers/contracts/` (auth, repos, issues, comments, labels, users, projects, mutations)
- [ ] Keep GitHub-specific node IDs, GraphQL queries, and REST payloads strictly inside `src/core/providers/github/`

### 2.2 GitHub REST & GraphQL Client
- [ ] Implement HTTP wrapper (Fetch / Tauri HTTP plugin) with HTTPS-only enforcement, timeout handling, and secret-redacting error logging
- [ ] Implement rate-limit header parser (`x-ratelimit-remaining`, `x-ratelimit-reset`, `Retry-After`)
- [ ] Implement conditional requests (`ETag` / `If-None-Match`) and pagination helpers (REST `Link` headers + GraphQL cursors)
- [ ] Implement read operations: accounts/viewer, repositories, Projects V2 + fields + items + values, issues, comments, labels, assignees
- [ ] Implement write mutations: create/update/close/reopen issue, add/edit comment, update labels/assignees, update Projects V2 item status/custom fields

### 2.3 Persistent Outbox Queue Engine
- [ ] Implement `outbox_operations` state machine (`PENDING`, `IN_FLIGHT`, `SYNCED`, `CONFLICT`, `PAUSED`, `FAILED`)
- [ ] Implement dependency resolution (`depends_on`) so e.g. comment/status updates wait for offline issue creation
- [ ] Implement queue compression / coalescing (collapse repeated edits to the same field while preserving original `base_remote_value`)
- [ ] Implement exponential backoff with jitter and persistent `next_retry_at`
- [ ] Implement startup crash recovery (reconcile stuck `IN_FLIGHT` records)
- [ ] Implement duplicate-operation prevention for ambiguous creation timeouts (reconcile remote state before retrying POST/mutation)
- [ ] Write thorough unit & simulated-network tests (flaky network, 429 rate limit, 401/403 revoked, app crash mid-flight)

### 2.4 Pull / Push Workers & Three-Way Conflict Resolution
- [ ] Build connectivity monitor (`src/core/connectivity/`): OS/browser online events + lightweight GitHub API reachability probe
- [ ] Build resource-aware sync scheduler: sleep when offline/idle/queue empty; flush immediately on write or reconnect; 5-min incremental refresh while active
- [ ] Build Pull worker using `sync_checkpoints` and batched GraphQL queries
- [ ] Build Push worker driving outbox queue in topological dependency order
- [ ] Implement three-way conflict detector (`base_remote_value` vs `local` vs `remote`) covering all 7 matrix scenarios:
  - [ ] Local-only change → push
  - [ ] Remote-only change → accept remote
  - [ ] Distinct fields changed → auto-merge
  - [ ] Same field changed differently → create `sync_conflicts` entry for user
  - [ ] Both changed to same value → mark synced
  - [ ] Remote issue deleted → flag conflict
  - [ ] Permission revoked (401/403) → pause affected operations
- [ ] **Core Prototype Gate:** Run end-to-end test: sync GitHub project → go offline → create/edit/move items + add comment → restart app → reconnect → verify 100% convergence & zero duplicates

---

## Phase 3 — Core Offline-First UI / MVP (P0)

### 3.1 App Shell & Reactive Stores
- [ ] Build Svelte stores backed exclusively by local DB subscriptions (never direct network reads)
- [ ] Build responsive app shell (desktop sidebar, mobile bottom nav, keyboard shortcut support)
- [ ] Create lightweight design tokens & dark/light theme support (minimal bundle footprint)
- [ ] Add global sync status indicator (Online / Offline / Syncing / Pending count / Rate-limited / Conflicts)

### 3.2 Authentication & Account Setup
- [ ] Native GitHub OAuth Device Flow screen (display code, copy, open browser, poll cleanly with cancel)
- [ ] Fine-grained PAT entry screen (works on both native and zero-backend Web/PWA)
- [ ] Logout flow removing credentials with optional prompt to wipe cached local data

### 3.3 Issues, Projects V2 & Dashboard
- [ ] Dashboard: assigned tasks, pending outbox count, conflicts needing resolution, last sync timestamp
- [ ] Issues list with fast local search, filters (repo, state, label, assignee, sync state), and sort
- [ ] Issue detail view: edit title/body/state/labels/assignees offline with immediate optimistic update & pending badge
- [ ] Offline issue creation form (generates `local_id`, shows temporary pending badge until GitHub assigns `#number`)
- [ ] Projects V2 view: list projects, view items, edit Status & custom fields offline

### 3.4 Sync Queue, Logs & Conflict Resolution UI
- [ ] Pending sync queue inspector (view queued ops, dependency links, retries, pause/retry/discard)
- [ ] Sync history logs view (safe, redacted diagnostics)
- [ ] Conflict resolution modal showing 3-way diff (Base / Yours / GitHub) with actions: Keep Local, Accept Remote, Manual Merge

---

## Phase 4 — Kanban, Task Depth & Rich Local UX (P1)

### 4.1 Kanban Board
- [ ] Column layout driven by GitHub Project V2 Status field options
- [ ] Drag-and-drop task movement triggering atomic local DB update + outbox operation (works offline & online identically)
- [ ] Touch-friendly interaction on Android / iOS / mobile web
- [ ] Card badges for priority, labels, assignees, pending sync, and conflict state

### 4.2 Comments, Subtasks & Selective Sync
- [ ] Comments thread view + offline create/edit (linked via `depends_on` to offline parent issue)
- [ ] Subtasks / parent issue relationships (`issue_relationships`)
- [ ] Repository & project selector for selective sync (never download all repos automatically)
- [ ] Attachment metadata cache + on-demand download (no eager bulk downloads)
- [ ] Settings page: sync interval, cache size/clear local data, Web storage persistence status, safe diagnostic export

---

## Phase 5 — Cross-Platform Packaging, PWA & CI/CD (P1)

### 5.1 Web / PWA
- [ ] Add web app manifest, icons, and service worker for offline app-shell caching
- [ ] Call `navigator.storage.persist()` and show gentle warning if browser storage may be evicted
- [ ] Deploy static build to Cloudflare Pages (₹0 free tier)
- [ ] *(Optional — only if browser OAuth login is wanted in addition to PAT)* Build & deploy stateless `worker/auth/` Cloudflare Worker for OAuth token exchange with zero DB/storage

### 5.2 macOS Desktop
- [ ] Configure macOS bundle metadata, icons, and entitlements in `src-tauri/`
- [ ] Add menu bar / system tray integration with quick status & background sync while minimized
- [ ] Measure binary size (target 5–15 MB), idle RAM (target < 100 MB), cold startup (< 2 s), and local write (< 50 ms)

### 5.3 Android & iOS Mobile
- [ ] Configure Android build (icons, permissions, Keystore plugin, APK sideloading artifact; target 5–20 MB)
- [ ] Configure iOS build (Bundle ID, icons, Keychain plugin, background task registration, signing docs)
- [ ] Document and test OS-suspended resume sync behavior on both Android and iOS

### 5.4 Release Automation (GitHub Actions)
- [ ] Add release workflow building Web/PWA, macOS (`.dmg`), Android (`.apk`), and iOS build (on `macos-latest` runner; optional Windows/Linux targets)
- [ ] Run automated bundle-size & test gates on every release tag

---

## Phase 6 — Post-MVP Roadmap (P2 / P3)

### P2
- [ ] Multiple GitHub accounts (personal + org, strict DB isolation, account switcher)
- [ ] Pull requests view & supported offline/online operations
- [ ] Terminal CLI (`veylo`) reusing the shared core/sync/storage modules
- [ ] Local MCP server exposing local tasks & outbox for AI coding agents

### P3
- [ ] Additional providers behind `src/core/providers/contracts/` (GitLab, Azure DevOps)
- [ ] Optional local-only preferences & unsent drafts sync across devices (without mandatory central backend)
