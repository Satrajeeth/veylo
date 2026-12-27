<p align="center">
  <img src="docs/assets/veylo-logo.png" alt="Veylo logo" width="96" height="96" />
</p>

<h1 align="center">Veylo</h1>

<p align="center">
  An <strong>offline-first, lightweight, cross-platform</strong> developer productivity app that synchronizes GitHub issues, tasks, and Projects V2 automatically when internet connectivity is available.
</p>

- **Stack:** Tauri 2 · Svelte 5 · TypeScript · Vite · Tailwind CSS v4 · Rust
- **Local Storage:** SQLite (desktop & mobile) · IndexedDB + Dexie.js (Web / PWA)
- **Backend:** None required for native apps (direct GitHub REST + GraphQL API). Web/PWA works with zero backend using a fine-grained PAT, or with an optional stateless Cloudflare Worker (`worker/auth/`) solely for OAuth CORS exchange.
- **Target Platforms:** Web / PWA · macOS · Android · iOS (with Windows & Linux supported by the same codebase)
- **Measured Web/PWA Build:** **289 KB total** (`80.7 kB` gzipped JS + `4.6 kB` gzipped CSS)

## Quick Start

```bash
npm install
npm run dev        # local Web/PWA dev server (includes offline Demo sandbox)
npm run verify     # typecheck + 26 Vitest unit/integration tests + production build
```

## Documentation

- [System Architecture](docs/architecture.md) — final lightweight architecture, 18-table schema, transactional outbox, 3-way conflict resolution, security, and costs.
- [Implementation Plan & Tasks](docs/plan.md) — phased checklist across Phases 0–6.
- [Mobile & Auth Notes](docs/mobile-and-auth-notes.md) — minimum GitHub scopes, zero-backend auth matrix, and native verification steps.

## Project Tracking

Tracked on the linked GitHub Project board: [veylo](https://github.com/users/Satrajeeth/projects/2).

## Status

Core Web/PWA app, unified 18-table SQLite & Dexie storage layer, GitHub REST/GraphQL provider, persistent outbox queue, three-way conflict resolver, CLI/MCP server modules, optional stateless OAuth Worker, Tauri 2 native crate (`src-tauri/`), and GitHub Actions CI/release workflows are implemented and verified by automated tests. Native macOS/Android/iOS compilation and signing run via `.github/workflows/release.yml` or local native toolchains.
