CREATE TABLE IF NOT EXISTS "AccountDeletionLifecycle" (
 "userId" TEXT PRIMARY KEY,
 "profileId" TEXT NOT NULL,
 "emailKey" TEXT NOT NULL,
 "status" TEXT NOT NULL CHECK ("status" IN ('PENDING','RESTORING','REACTIVATED','PURGING','COMPLETE','BLOCKED')),
 "requestedAt" TIMESTAMPTZ NOT NULL,
 "deleteAfter" TIMESTAMPTZ NOT NULL,
 "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
 "completedAt" TIMESTAMPTZ,
 "previousProfileJson" TEXT NOT NULL,
 "postsJson" TEXT NOT NULL,
 "mediaIdsJson" TEXT NOT NULL,
 "ticketId" TEXT,
 "error" TEXT
);
CREATE INDEX IF NOT EXISTS "AccountDeletionLifecycle_due" ON "AccountDeletionLifecycle" ("status","deleteAfter");
ALTER TABLE "AccountDeletionLifecycle" ADD COLUMN IF NOT EXISTS "emailKey" TEXT;
ALTER TABLE "AccountDeletionLifecycle" ALTER COLUMN "emailKey" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "AccountDeletionLifecycle_reserved_email" ON "AccountDeletionLifecycle" ("emailKey") WHERE status IN ('PENDING','RESTORING','PURGING','BLOCKED');
