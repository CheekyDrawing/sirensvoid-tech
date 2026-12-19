# Historical account deletion and recovery integration

This archive preserves the October implementation of a 30-day account recovery window, immediate session revocation and visibility controls, verified-login recovery, due-job claiming, and a ticket-bound erasure worker. It includes database schema, API/UI/auth changes, catalogue visibility integration, and original fixture suites.

It is not a standalone account-management library. Original Next.js application aliases, Prisma models, support/ticket modules, indexing modules, and some filesystem conventions are not present as a complete application. See the generated dependency inventory. Do not treat preserved source as a certification that all copies, provider records or backups are deleted.

The three `sv-*.ts` operator entry points require `SV_RESTORE_ARCHIVED_RUNTIME=1` before their own top-level work is enabled. Their imported application modules are still resolved and evaluated by the runtime. Restore and review the full application before importing them; the guard is not a sandbox. No operator service or erasure operation was run during packaging.

The session suite and mocked lifecycle-worker suite were rerun successfully during recovery. The worker fixture explicitly opts into the guard only inside its isolated mocked VM; database operations, mail/ticket operations, and child-process execution are mocked. The larger lifecycle fixture suite also needs `better-sqlite3`. Its dependency prefix can be set with `SV_TEST_NODE_MODULES` (including its trailing path separator). The API suite needs Next.js. The PostgreSQL suite expects the original application database adapter. Those larger suites have not been run for this release.

Original TypeScript test harness paths were made package-relative where possible. The source retains historical domain names and application paths as integration references, not active service instructions.
