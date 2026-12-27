# Veylo — Final System Architecture

> An offline-first, cross-platform developer productivity application that synchronizes GitHub tasks, issues, and Projects V2 automatically when internet connectivity is available.

Veylo targets **Web / PWA, macOS, Android, and iOS** (plus Windows and Linux with no extra codebase) while staying **lightweight** and requiring **no mandatory backend**.

## 1. Framework decision (why Tauri 2 over Flutter)

Since Veylo is primarily forms, tables, Kanban boards, and background synchronization, it does not need a dedicated rendering engine or a bundled Chromium runtime.

| Feature             | Flutter        | Electron         | Tauri 2 *(selected)* |
| ------------------- | -------------- | ---------------- | -------------------- |
| Application size    | Moderate       | Large            | Small                |
| RAM consumption     | Moderate       | High             | Generally low        |
| Rendering           | Flutter engine | Bundled Chromium | System WebView       |
| macOS               | Yes            | Yes              | Yes                  |
| Android             | Yes            | No               | Yes                  |
| iOS                 | Yes            | No               | Yes                  |
| Windows / Linux     | Yes            | Yes              | Yes                  |
| Website / PWA       | Yes            | Separate build   | Shared web frontend  |
| Native capabilities | Excellent      | Good             | Good                 |

**Trade-off to validate early:** Tauri 2's mobile ecosystem is less mature than Flutter's. Secure storage, SQLite integration, and background execution must be validated on Android and iOS during Phase 0 before committing to full UI work.

---

## 2. Final technology stack

| Component              | Technology                                                          |
| ---------------------- | ------------------------------------------------------------------- |
| Application framework  | Tauri 2                                                             |
| Frontend               | Svelte + TypeScript                                                 |
| Build tool             | Vite                                                                |
| Styling                | Tailwind CSS                                                        |
| Native backend         | Rust                                                                |
| Native database        | SQLite (macOS, Android, iOS, Windows, Linux)                        |
| Browser database       | IndexedDB + Dexie.js (Web / PWA)                                    |
| Synchronization engine | Shared TypeScript module                                            |
| GitHub integration     | REST API + GraphQL API                                              |
| HTTP client            | Fetch API / Tauri HTTP plugin                                       |
| State management       | Svelte stores                                                       |
| Authentication (native)| GitHub OAuth Device Flow (+ optional PAT fallback)                  |
| Authentication (web)   | Zero-backend fine-grained PAT, or optional stateless OAuth Worker   |
| Secure storage         | OS Keychain / Keystore via Rust plugin (native); Web Crypto/session |
| Network monitoring     | Browser/OS online events + GitHub API reachability probe            |
| Website                | Progressive Web App (PWA)                                           |
| Web hosting            | Cloudflare Pages                                                    |
| CI/CD                  | GitHub Actions                                                      |
| Mandatory backend      | **None** (optional stateless Cloudflare Worker only for Web OAuth)  |

---

## 3. High-level system architecture

```mermaid
flowchart TB
    subgraph Clients["Shared Svelte + TypeScript Frontend"]
        MAC["macOS (Tauri 2)"]
        IOS["iOS (Tauri 2)"]
        AND["Android (Tauri 2)"]
        WEB["Web / PWA"]
    end

    subgraph UI["UI Modules"]
        VIEWS["Dashboard · Issues · Projects · Kanban · Subtasks · Sync Queue · Settings"]
    end

    subgraph Core["Shared Application Core (TypeScript)"]
        LOGIC["Domain Logic & Stores"]
        SYNC["Sync Engine: Push · Pull · Retry · Rate Limiter · Network Monitor"]
        CONFLICT["Three-Way Conflict Resolution"]
        OUTBOX["Persistent Outbox Queue"]
        PROV["Provider Abstraction (GitHub V1 · GitLab/Azure Future)"]
    end

    subgraph Storage["Storage Abstraction"]
        SQLITE["Native: Rust + SQLite (Desktop & Mobile)"]
        IDB["Browser: IndexedDB + Dexie.js (Web / PWA)"]
    end

    GH["GitHub Cloud (REST API + GraphQL API)"]
    WORKER["Optional Stateless Cloudflare Worker (Web OAuth CORS only)"]

    Clients --> UI --> LOGIC
    LOGIC --> Storage
    LOGIC --> OUTBOX
    OUTBOX --> SYNC
    SYNC --> CONFLICT
    SYNC --> PROV
    SYNC --> Storage
    PROV -->|"Direct HTTPS (native & Web PAT)"| GH
    PROV -.->|"Optional Web OAuth exchange"| WORKER -.-> GH
```

---

## 4. Core architectural principles

| Principle            | Implementation                                                    |
| -------------------- | ----------------------------------------------------------------- |
| Local-first          | Every screen reads from the local database                        |
| Offline-first        | All supported operations work without internet after initial sync |
| Optimistic updates   | UI reflects changes immediately                                   |
| Persistent queue     | Pending changes survive app termination and device restarts       |
| Eventual consistency | Local and remote data converge after successful synchronization   |
| Provider independent | GitHub V1 behind contracts; GitLab / Azure DevOps pluggable later |
| Privacy first        | Data stored locally on the user's device                          |
| No mandatory backend | Native apps communicate directly with GitHub                      |

> **Rule:** Even when the user is online, every write goes to the local database first—never directly from the UI to GitHub. Online and offline behavior must share the exact same code path.

---

## 5. Write operation flow

Example: user drags a task from **To Do → In Progress** on the Kanban board.

```mermaid
flowchart TD
    A["User changes task status (Kanban drag & drop)"] --> B["Begin local DB transaction"]
    B --> C["Update local task + insert outbox operation (atomic)"]
    C --> D["Update UI immediately with pending-sync indicator"]
    D --> E{"Check GitHub connectivity"}
    E -->|"Online"| F["Execute GitHub mutation"]
    F --> G{"Remote confirmed?"}
    G -->|"Yes"| H["Update remote metadata & mark synced"]
    G -->|"Ambiguous / transient error"| I["Reconcile / schedule exponential backoff"]
    E -->|"Offline"| J["Retain operation in persistent queue"]
    J --> K["Wait for connectivity / app resume"]
    K --> E
```

---

## 6. Database architecture

Both **SQLite** (native) and **IndexedDB + Dexie.js** (Web/PWA) implement the same logical schema through `src/storage/interface.ts`.

| Table                  | Purpose                                        |
| ---------------------- | ---------------------------------------------- |
| `accounts`             | Connected GitHub accounts                      |
| `repositories`         | Repository metadata and sync selection state   |
| `projects`             | GitHub Projects V2                             |
| `project_fields`       | Status, priority, iteration, and custom fields |
| `project_items`        | Issues, PRs, and draft project items           |
| `project_field_values` | Values assigned to project items               |
| `issues`               | Issue details                                  |
| `issue_relationships`  | Subtasks and parent issues                     |
| `comments`             | Issue comments                                 |
| `labels`               | Repository labels                              |
| `users`                | Assignees and contributors                     |
| `issue_assignees`      | Task assignments                               |
| `attachments`          | Cached attachment metadata and local file refs |
| `outbox_operations`    | Pending remote mutations                       |
| `sync_checkpoints`     | Last successful synchronization cursors        |
| `sync_conflicts`       | Conflicting local and remote changes           |
| `sync_logs`            | Synchronization history (never contains secrets)|
| `settings`             | Application preferences                        |

### Entity invariants

- Every synchronized entity stores:
  - `local_id` (UUID, generated client-side)
  - `remote_id` (nullable until first remote sync)
  - `account_id` (strict account isolation)
  - `remote_updated_at` (ISO timestamp from GitHub)
  - `sync_state` (`synced` | `pending` | `syncing` | `conflict` | `error`)
- Client-generated `local_id` UUIDs let users create issues, subtasks, and comments while offline before GitHub assigns an issue number or node ID.

---

## 7. Synchronization queue design

Example `outbox_operations` record:

```json
{
  "operation_id": "uuid",
  "provider": "github",
  "account_id": "account-01",
  "entity_type": "project_item",
  "entity_id": "local-uuid",
  "operation": "UPDATE_STATUS",
  "payload": {
    "status": "In Progress"
  },
  "base_remote_value": "Todo",
  "state": "PENDING",
  "retry_count": 0,
  "depends_on": [],
  "created_at": "timestamp",
  "next_retry_at": null
}
```

### Queue lifecycle requirements

1. **Ordering:** Preserve causal order per entity and across parent/child operations.
2. **Dependency management:** Creating an issue offline and subsequently adding a comment or moving it in a project must link `depends_on` so the child runs only after the parent's `remote_id` is resolved.
3. **Queue compression (coalescing):** Repeated edits to the same field while offline (e.g., changing priority 5 times) collapse into the latest effective mutation while preserving the original `base_remote_value`.
4. **Exponential backoff:** Transient network or 5xx errors reschedule with exponential backoff + jitter; rate limits honor `Retry-After` / `x-ratelimit-reset`.
5. **Crash recovery:** On startup, operations left in `IN_FLIGHT` / `SYNCING` are reset safely for reconciliation.
6. **Duplicate prevention:** GitHub does not guarantee idempotency for every mutation, so ambiguous creation failures (e.g., timeout after POST) must check remote state before retrying creation.

---

## 8. Conflict resolution

Conflicts are detected with a **three-way comparison** between:
- **Base value** (`base_remote_value` captured when the offline edit started)
- **Local value** (user's pending change)
- **Remote value** (latest fetched from GitHub)

| Scenario                       | Resolution                 |
| ------------------------------ | -------------------------- |
| Only local value changed       | Push local change          |
| Only remote value changed      | Accept remote change       |
| Different fields changed       | Automatically merge        |
| Same field changed differently | Flag and ask user to resolve |
| Both changed to same value     | Mark synchronized          |
| Remote issue deleted           | Flag conflict              |
| Permission revoked (401/403)   | Pause affected operations  |

> **Rule:** Never silently overwrite another developer's conflicting change.

---

## 9. Synchronization strategy

### Event triggers

| Trigger                      | Action                             |
| ---------------------------- | ---------------------------------- |
| First login                  | Initial full synchronization (scoped to selected repos/projects) |
| Application launch           | Incremental synchronization        |
| Internet restored            | Immediately process pending outbox |
| User modifies data           | Schedule immediate synchronization |
| Every 5 min while active     | Lightweight incremental refresh    |
| Manual refresh               | Force synchronization              |
| Rate limit exceeded          | Pause until reset time permitted   |
| Authentication expired       | Pause & request reauthentication   |

### Resource-aware behavior

| Application state  | Behavior                                                   |
| ------------------ | ---------------------------------------------------------- |
| Offline            | No continuous API requests                                 |
| Internet restored  | Immediately attempt pending operations                     |
| Online and active  | Synchronize changes as they happen                         |
| Online and idle    | Periodic lightweight refresh                               |
| Desktop minimized  | Background synchronization (menu bar / tray)               |
| Mobile suspended   | OS-managed background execution                            |
| Browser closed     | Resume when reopened (unless browser background sync runs) |
| No pending changes | Sync worker sleeps                                         |
| Rate limited       | Wait until requests are permitted                          |

Use pagination, incremental `since` / cursor checkpoints, batched GraphQL queries, and conditional HTTP caching (ETags / `If-None-Match`) to stay well within GitHub API quotas.

---

## 10. Cross-platform capabilities & limitations

| Capability              | macOS (Desktop)  | Android    | iOS        | Web / PWA         |
| ----------------------- | ---------------- | ---------- | ---------- | ----------------- |
| Offline task viewing    | Yes              | Yes        | Yes        | Yes               |
| Offline editing         | Yes              | Yes        | Yes        | Yes               |
| Persistent queue        | Yes (SQLite)     | Yes (SQLite) | Yes (SQLite) | Yes (IndexedDB)\* |
| Sync while app is open  | Yes              | Yes        | Yes        | Yes               |
| Background sync         | Yes, tray/worker | Restricted | Restricted | Browser dependent |
| Menu bar integration    | Yes              | No         | No         | No                |
| Installable application | Yes              | Yes (APK)  | Yes        | Yes (PWA)         |

*\*Browser storage can be evicted by the OS/browser; call `navigator.storage.persist()` and warn users when persistence is not granted.*

### Web / PWA authentication note (zero-backend nuance)

- **Native apps (macOS, Android, iOS):** Communicate directly with GitHub using **GitHub OAuth Device Flow** (or optional fine-grained PAT). Zero backend required.
- **Web / PWA:**
  - **Zero-backend option:** User supplies a fine-grained GitHub Personal Access Token (PAT) directly. GitHub REST & GraphQL APIs support CORS with bearer tokens, so **no backend or proxy is required at all**.
  - **Optional OAuth option:** Because GitHub's OAuth token endpoints block browser CORS, supporting "Sign in with GitHub" on the web requires a tiny, stateless **Cloudflare Worker** (`worker/auth/`) that performs only the OAuth token exchange—no database, no task storage, no user data retention.

---

## 11. Performance targets

These are **engineering targets**, not measured benchmarks. Measure them during CI/packaging in Phase 5.

| Metric                  | Target                         |
| ----------------------- | ------------------------------ |
| macOS installer         | 5–15 MB                        |
| Android APK             | 5–20 MB (architecture-dependent) |
| Desktop idle RAM        | Under 100 MB (incl. WebView)   |
| Cold startup            | Under 2 s                      |
| Local task updates      | Under 50 ms (no network wait)  |
| Initial running cost    | ₹0 within free-tier limits     |

---

## 12. Deliberately avoided complexity

- Microservices or a dedicated backend server
- Docker dependencies for end users
- PostgreSQL, Redis, or RabbitMQ
- Electron or bundled Chromium
- GitHub CLI as a runtime dependency
- Constant background polling when offline or idle
- Unnecessary frontend libraries
- Automatically downloading every repository and attachment

---

## 13. Repository structure

```plaintext
veylo/
├── src/
│   ├── components/           # Shared UI components
│   ├── pages/                # Route / view screens
│   ├── features/
│   │   ├── auth/
│   │   ├── dashboard/
│   │   ├── repositories/
│   │   ├── projects/
│   │   ├── issues/
│   │   ├── comments/
│   │   ├── kanban/
│   │   └── settings/
│   ├── core/
│   │   ├── sync/             # Pull/push workers, scheduler, rate limiter
│   │   ├── queue/            # Outbox engine, dependency graph, coalescing, retry
│   │   ├── conflicts/        # Three-way diff & resolution engine
│   │   ├── connectivity/     # Online detection & reachability probe
│   │   └── providers/
│   │       ├── contracts/    # Provider-agnostic interfaces
│   │       └── github/       # REST + GraphQL implementation
│   ├── storage/
│   │   ├── interface.ts      # Unified StorageAdapter contract
│   │   ├── migrations/       # Versioned schema migrations
│   │   ├── sqlite.ts         # Native adapter (Tauri 2 + SQLite)
│   │   └── indexeddb.ts      # Browser adapter (Dexie.js)
│   └── stores/               # Svelte reactive stores
├── src-tauri/
│   ├── src/
│   ├── capabilities/
│   └── Cargo.toml
├── worker/
│   └── auth/                 # Optional stateless Cloudflare Worker (Web OAuth only)
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── docs/
│   ├── architecture.md
│   └── plan.md
├── .github/workflows/
└── package.json
```

---

## 14. Security architecture

| Area                 | Implementation                                 |
| -------------------- | ---------------------------------------------- |
| Authentication       | GitHub OAuth Device Flow (native) / PAT / optional Web OAuth Worker |
| Native token storage | macOS Keychain, Android Keystore, iOS Keychain |
| Web authentication   | Session-scoped or encrypted local storage; explicit logout |
| API communication    | HTTPS only                                     |
| Permissions          | Minimum required GitHub scopes / fine-grained permissions |
| Account isolation    | All DB records scoped by `account_id`          |
| Logout               | Remove credentials and optionally wipe cached data |
| Sensitive local data | OS disk/keychain protections; optional encryption where needed |
| Logging              | Strictly redact / never log access tokens or auth headers |

---

## 15. Infrastructure and running costs

| Component                   | Cost                           |
| --------------------------- | ------------------------------ |
| Tauri 2 / Svelte / Rust     | ₹0                             |
| SQLite / Dexie.js           | ₹0                             |
| GitHub API                  | ₹0 within API limits           |
| Cloudflare Pages            | ₹0 within free tier            |
| Cloudflare Worker (optional)| ₹0 within free tier            |
| GitHub Actions              | ₹0 within applicable allowance |
| macOS personal installation | ₹0                             |
| Android APK sideloading     | ₹0                             |
| Web / PWA installation      | ₹0                             |
| Mandatory VPS / backend     | Not required                   |
| **Initial running cost**    | **₹0 within free-tier limits** |

*Domain registration and optional app store fees (Apple Developer Program / Google Play Console) are excluded.*

---

## 16. Final architecture decisions

| Decision                 | Selected approach                              |
| ------------------------ | ---------------------------------------------- |
| Single codebase          | Tauri 2 + Svelte + TypeScript + Rust           |
| Application architecture | Modular, local-first, offline-first            |
| Local database           | SQLite (native) + IndexedDB / Dexie.js (web)   |
| GitHub communication     | Direct REST + GraphQL API                      |
| Synchronization pattern  | Persistent transactional outbox                |
| Data consistency         | Eventual consistency                           |
| Conflict handling        | Three-way merge                                |
| Backend                  | None required (optional stateless Web OAuth worker) |
| Remote source of truth   | GitHub                                         |
| UI source of truth       | Local database                                 |
| Distribution             | Web/PWA, macOS app, Android APK, iOS app       |
| Future extensibility     | Provider-based abstraction                     |

> **Build order principle:** Build and prove the **storage layer + synchronization engine** before building the complete UI. First milestone: download a GitHub project, go offline, create/modify tasks, restart the app, reconnect, and verify every pending change converges cleanly.

---

## Appendix — Earlier alternative considered

An initial architecture draft evaluated **Flutter + Riverpod + Drift (SQLite / SQLite WASM) + Dio** across all platforms. It was superseded by **Tauri 2 + Svelte + TypeScript + Rust** to prioritize smaller binaries, lower idle RAM, system WebView rendering, and a single shared web frontend for the PWA. Revisit Flutter only if Phase 0 mobile validation reveals blocking limitations with Tauri 2 on iOS or Android.
