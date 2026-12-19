# Recovery provenance

This collection combines a coherent historical Astra backend from the September PC retirement ZIP with independently extracted later components. It does not claim to be the final production deployment or a complete SirensVoid backup.

The source manifest records repository-relative origins for patch files and archive member names for recovered backend files. It includes SHA-256 hashes of the original bytes and of the distributed source. Original local paths, ZIP contents containing private state, and old Git history are not published.

## Distribution changes

- Text files use UTF-8 and LF line endings.
- The historical Astra entry point and preview uploader require `ASTRA_RESTORE_ARCHIVED_RUNTIME=1` before their original top-level work can run.
- A personal Windows logo path became `ASTRA_LOGO_PATH` with an application-local fallback.
- One hardcoded Discord category identifier was cleared.
- The preview uploader's historical SSH target became an environment setting; the original filesystem owner became the placeholder `astra`.
- The old unauthenticated status helper was omitted.
- Intake tests omit one integration test that extracts functions from a different October server snapshot. All standalone intake tests were retained. The removed integration is identified by name in the original private snapshot; it is not claimed as passing here.
- Documentation, the MIT license, root package metadata, and the syntax/import check script were added for this distribution.

The extracted publication, series, worker-health, and review modules and their tests otherwise preserve their recovered logic. Tests use synthetic data and injected request/review functions. No live publication, service recovery, real media processing, or source crawling is part of validation. The expanded release processes generated synthetic video fixtures only.

## Scope of checks

`npm test` runs extracted component tests, with explicit platform skips. `npm run check` checks JavaScript syntax, TypeScript/TSX transpilation diagnostics, and literal relative component imports. Historical unresolved relative imports are inventoried rather than represented as a supported application. The checks use the pinned development TypeScript compiler; they do not install or import the archived backend's third-party dependencies or certify the former service end to end. See `VALIDATION.md` for the separate Python and historical fixture checks.

## Expanded collection changes

- Catalogue identity cases and Linux file-lock cases were separated from the original integration suite. The lock fixture's import was localized, and its child processes use Node's built-in type stripping instead of an external `tsx` loader. The tests are marked as Linux-only.
- Six standalone worker/page deadline cases were retained from the October recovery suite. Cases that extract functions from an unbundled server were not represented as standalone coverage.
- React preview application aliases became relative imports. Its fixture harness now uses the root TypeScript dependency; 28 component and syntax checks were retained. Whole-composer comparison checks were omitted because their matching original tree is not bundled.
- Account operator entry points, the media-server entry point and historical backup script gained explicit restoration guards. The worker mock opts in only in its isolated VM. Original package paths in some account fixtures became normal dependency lookups or the configurable `SV_TEST_NODE_MODULES` prefix. Original application imports and missing dependencies remain visible.
- Private Tailscale addresses in recovered additions became loopback placeholders; an SSH username in an integration patch became `astra`. Sanitized patches are source references, not verified deployment artifacts.
- The matching November short-audio repair was applied to the October chunked-enhancement function. The optional status URL became `ASTRA_ENHANCE_STATUS_URL`. The short-audio fixture now imports the bundled module rather than an old worker directory.
- Local Form setup and launcher scripts honor `LOCAL3D_HOME`. A recovery experiment requires the explicit `LOCAL3D_REFERENCE_JOB` instead of retaining its original job ID. A test harness isolates API/progress tests from real outputs and models. Its original README survives as `RECOVERY-NOTES.md`; a distribution README and third-party notes were added.
- Source text uses UTF-8/LF. Source hashes in the manifest describe the local recovered bytes; distributed hashes describe the adapted files. Added documentation and test-runner glue are original distribution work.

Upstream reconstruction repositories, model weights, installed dependencies and generated media are not part of this Git repository. Their licenses are not replaced by the project's MIT license.
