# Veylo

An **offline-first, lightweight, cross-platform** developer productivity application that synchronizes GitHub issues, tasks, and Projects V2 automatically when internet connectivity is available.

- **Stack:** Tauri 2 · Svelte · TypeScript · Vite · Tailwind CSS · Rust
- **Local Storage:** SQLite (desktop & mobile) · IndexedDB + Dexie.js (Web / PWA)
- **Backend:** None required for native apps (direct GitHub REST + GraphQL API). Web/PWA works with zero backend using a fine-grained PAT, or with an optional stateless Cloudflare Worker solely for OAuth CORS exchange.
- **Target Platforms:** Web / PWA · macOS · Android · iOS (with Windows & Linux supported by the same codebase)

## Documentation

- [System Architecture](docs/architecture.md) — final lightweight architecture, database schema, transactional outbox, 3-way conflict resolution, cross-platform tradeoffs, security, and cost breakdown.
- [Implementation Plan & Tasks](docs/plan.md) — phased checklist from foundation spikes through core sync engine, UI, cross-platform packaging, and post-MVP roadmap.

## Project Tracking

Tracked on the linked GitHub Project board: [veylo](https://github.com/users/Satrajeeth/projects/2).

## Status

Architecture and implementation plan complete. Next up: Phase 0 repository scaffold and cross-platform storage spike.
