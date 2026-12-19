export const runtime = "nodejs";

import { prisma } from "@/lib/prisma";
import crypto from "crypto";
import { cookies } from "next/headers";
import { existsSync } from "node:fs";
import path from "node:path";
import { lifecycleSessionBlocked } from '@/lib/accountDeletionVisibility';
import { readDeletionState } from '@/lib/accountDeletionLifecycle';

function accountErasureBlocked(userId: string) {
  const key = crypto.createHash("sha256").update(userId).digest("hex");
  return existsSync(path.join(process.cwd(), "storage", "account-erasure", `blocked-${key}`));
}

const SESSION_TTL_DAYS = 30;

// Keep this list broad + safe.
// Some environments set __Host- or __Secure- cookie prefixes.
const COOKIE_CANDIDATES = [
  "session",
  "sv_session",
  "__Host-session",
  "__Host-sv_session",
  "__Secure-session",
  "__Secure-sv_session",
  "sid",
  "token",
] as const;

function firstCookie(store: Awaited<ReturnType<typeof cookies>>, names: readonly string[]) {
  for (const n of names) {
    const v = store.get(n)?.value ?? null;
    if (v && String(v).trim()) return String(v).trim();
  }
  return null;
}

/* ============================================================
   CORE SESSION CREATION
============================================================ */
export async function createSession(userId: string) {
  return prisma.$transaction(async tx => {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',userId);
  if (accountErasureBlocked(userId)) throw new Error("ACCOUNT_DELETION_IN_PROGRESS");
  const deletion=await readDeletionState(userId,tx);
  if(lifecycleSessionBlocked(userId)||deletion&&['PENDING','RESTORING','PURGING','BLOCKED'].includes(deletion.status))throw new Error('ACCOUNT_DELETION_IN_PROGRESS');
  const token = crypto.randomBytes(32).toString("hex");

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + SESSION_TTL_DAYS);

  await tx.session.create({
    data: {
      token,
      userId,
      expiresAt,
    },
  });

  return { token, expiresAt };
  });
}

/* ============================================================
   SESSION NORMALIZATION (IMPORTANT)
   Ensures session.profile/handle/role are always populated.
============================================================ */
async function normalizeSession(session: any) {
  if (!session) return null;
  if (accountErasureBlocked(session.userId)||lifecycleSessionBlocked(session.userId)) return null;

  // If user exists but profile relation is missing, hydrate by userId
  if (session.user && !session.user.profile) {
    const p = await prisma.profile
      .findUnique({
        where: { userId: session.userId },
      })
      .catch(() => null);

    if (p) session.user.profile = p;
  }

  // Provide backward-compatible shortcuts used across routes
  session.profile = session.user?.profile || session.profile || null;
  session.handle = session.profile?.handle || session.handle || null;
  session.role = (session.profile?.role || session.role || "USER").toString().toUpperCase();

  return session;
}

/* ============================================================
   SESSION VALIDATION (DO NOT REMOVE)
============================================================ */
export async function validateSessionToken(token: string | null | undefined) {
  if (!token) return null;

  // Legacy databases can contain orphan sessions. Filter them before Prisma
  // hydrates its required User relation; an orphan is unauthenticated, not 500.
  const session = await prisma.session.findFirst({
    where: { token, user: { is: { id: { not: "" } } } },
    include: {
      user: {
        include: {
          profile: true,
        },
      },
    },
  });

  if (!session) return null;

  if (session.expiresAt < new Date()) {
    await prisma.session.deleteMany({ where: { token } });
    return null;
  }

  return normalizeSession(session);
}

/* ============================================================
   COOKIE HELPERS (APP ROUTER SAFE)
============================================================ */
export async function getSession() {
  const cookieStore = await cookies();
  const token = firstCookie(cookieStore, COOKIE_CANDIDATES);
  return validateSessionToken(token);
}

export async function getSessionFromCookies() {
  return getSession();
}

export async function destroySession() {
  const cookieStore = await cookies();
  const token = firstCookie(cookieStore, COOKIE_CANDIDATES);

  if (token) {
    await prisma.session.delete({ where: { token } }).catch(() => null);
  }

  // Delete all possible cookie names (prevents “ghost login”)
  for (const name of COOKIE_CANDIDATES) {
    try {
      cookieStore.delete(name);
    } catch {
      // ignore
    }
  }
}

/* ============================================================
   BACKWARD COMPAT (LOCKED)
============================================================ */
export async function createSessionForUser(userId: string) {
  return createSession(userId);
}
