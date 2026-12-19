# Historical catalogue integrity and backup source

Preserved source includes the creator store, full-text/page-set identities, file transactions, publication-ledger SQL, story-publication logic, index integration, tests, and the original metadata snapshot script.

The snapshot script copies metadata and obtains a consistent SQLite backup, checks compressed output hashes, and has mount/capacity guards. It is Linux-specific and retains the original filesystem layout. Its top-level work requires `SV_RESTORE_ARCHIVED_RUNTIME=1`; configure and review all paths before enabling it. It does not back up the whole site, PostgreSQL database, or media collection. It was syntax-checked, not executed during packaging.

The original integrity and metadata tests depend on the old application tree and are retained as recovery material. Independently extracted identity and transaction components live under `components/` at the repository root. Their tests are separate from these historical integration suites. Missing dependencies and aliases are listed in the generated dependency inventory.
