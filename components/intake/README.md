# Intake ledger and queue updates

`intake-capacity.mjs` uses Node's built-in SQLite support to retain content identities and snapshots. It also provides optimistic queue merging, bounded response reading, and small batch plans.

- Call `trackPool(pool)` before editing a snapshot, then `mergePool(current, pool)` against the newest state. Conflicting item changes throw rather than silently overwriting another writer's decision. This merge helper does not provide a filesystem lock or an atomic persistence layer.
- Create `IntakeIdentityLedger(filename)` with a path in your application's own writable directory. Call `remember(items)` to record snapshots and `close()` when finished. `published(hash)` requires a recorded published identity, URL, and ID.
- `pictureBatchPlan` contains the original deployment's conservative batch limits. Its throughput target is a historical measurement goal, not a performance claim.

The bundled tests cover conflicts, independent updates, retained unfinished work, restart persistence, hashes, and oversized responses. One server-specific integration test stays outside this extracted component because its matching October server is not bundled here.
