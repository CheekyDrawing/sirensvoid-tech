# Astra historical backend

Recovered from the Astra PC retirement backup saved in September 2026. The backend file in that archive is dated 1 September; the recovery manifest records the individual source hashes. This is not the final deployed Astra version.

Included: `src/server.mjs`, its nine local companion modules, the visual-review helper, and the Nostr preview-upload helper. All literal relative module imports are present. Syntax and import-path checks do not establish runtime compatibility with today's external services.

## What is missing

- The matching dashboard assets and original dependency lockfile.
- The separate GIF maker, media processing workers, browser profiles, and SirensVoid API implementation expected by several workflows.
- The optional `community-games.mjs` script referenced by a workflow.
- Production state and configuration, intentionally excluded from this distribution.

The later local patch snapshots are incomplete and have not been combined into this older backend. Later reusable components are distributed separately at the repository root.

## Dependencies and restoration

The original code uses Node's SQLite API, `@nostr-dev-kit/ndk`, and dynamically loaded `playwright-core`. Historical manifest ranges found in a nearby September patch were `^3.0.3` for NDK and `^1.61.1` for Playwright Core. Those ranges are recorded as provenance, not as a verified installation recipe. Some workflows require FFmpeg, FFprobe, a browser, Ollama, external workers, or Tailscale.

There is deliberately no supported start command or dependency installation in the root test workflow. Before restoring this backend, supply the missing integrations and frontend, review its generated defaults, create fresh local configuration, and validate the workflows you intend to enable. The old site's public URLs remain historical references, not working service endpoints.

Direct execution is guarded by `ASTRA_RESTORE_ARCHIVED_RUNTIME=1`. This opt-in only unlocks the legacy entry point; it does not supply missing services or make a safe production deployment. When unlocked, the original server can create configuration/state, start background workers, and contact configured services. Do not point it at live accounts without reviewing those paths.

The preview-upload helper retains legacy deployment assumptions and also requires that opt-in. Its original host has been replaced by `ASTRA_PREVIEW_SSH_TARGET`; its filesystem ownership placeholder is `astra`. No upload was tested or performed.

See [provenance](../../docs/PROVENANCE.md) for the release-specific changes.
