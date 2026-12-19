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

The extracted publication, series, worker-health, and review modules and their tests otherwise preserve their recovered logic. Tests use synthetic data and injected request/review functions. No live publication, service recovery, media processing, or source crawling is part of validation.

## Scope of checks

`npm test` runs the extracted component tests. `npm run check` checks JavaScript syntax and literal relative import paths across the distributed source. It does not install or import the archived backend's third-party dependencies, exercise dynamic filesystem references, or certify the former service end to end.
