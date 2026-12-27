# Cross-Platform Storage, Mobile & Authentication Notes

## Minimum GitHub permissions / scopes

| Scope / Permission | Why Veylo needs it |
| --- | --- |
| `repo` (or fine-grained `Issues: Read & write`, `Metadata: Read`, `Contents: Read`) | Pull & push issues, comments, labels, and PR metadata |
| `project` (Projects V2 Read & write) | Read & update Status / custom fields on Projects V2 boards |
| `read:org` | Discover organization repositories and Projects V2 |

## Zero-backend authentication matrix

| Platform | Recommended Auth | Backend Needed? |
| --- | --- | --- |
| macOS / Windows / Linux | GitHub OAuth Device Flow (`github.com/login/device/code`) or PAT | **No** |
| Android / iOS | GitHub OAuth Device Flow or PAT | **No** |
| Web / PWA (PAT mode) | Fine-grained GitHub PAT directly to `api.github.com` (CORS enabled) | **No** |
| Web / PWA (OAuth mode) | Device Flow via optional stateless `worker/auth/` Cloudflare Worker | Optional CORS proxy only (zero DB) |

## Mobile validation checklist (run in CI / macOS / Android hardware)

This repo includes the full Tauri 2 Rust crate (`src-tauri/`), SQLite adapter (`src/storage/sqlite.ts`), and release workflow (`.github/workflows/release.yml`). Because native mobile builds require toolchains not present on a minimal Linux CI node (`rustc`, Android NDK, macOS + Xcode), verify on target hardware/runners:

1. **Android:** `npx @tauri-apps/cli@2 android init && npx @tauri-apps/cli@2 android build --apk` — confirm SQLite row persistence across force-stop and replace `FallbackSecrets` with Android Keystore plugin (`tauri-plugin-stronghold` or dedicated Keystore plugin).
2. **iOS:** On macOS with Xcode: `npx @tauri-apps/cli@2 ios init && npx @tauri-apps/cli@2 ios build` — confirm Keychain plugin binding, signing profile, and background refresh behavior.
3. **macOS:** Build `.dmg`, verify Keychain read/write via `keyring` crate, confirm bundle size target (5–15 MB) and idle RAM (< 100 MB).
4. **Web / PWA:** Verify `navigator.storage.persist()` status banner and offline reload via `public/sw.js`.
