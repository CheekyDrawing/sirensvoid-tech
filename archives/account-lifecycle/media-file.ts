import {areaThreadParty} from '@/lib/area-chat-store.mjs';
import {areaChatProfile} from '@/lib/vipAreaChat';
import { NextRequest, NextResponse } from "next/server";
import { createReadStream } from "fs";
import { Readable } from "stream";
import { promises as fsp } from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import sharp from "sharp";
import { prisma } from "@/lib/prisma";
import { shouldUseCdnForRequest } from "@/lib/cdnPolicy";
import { verifyMediaSig } from "@/lib/media-sign";
import { tryBuildWatermarkedImage } from "@/lib/mediaWatermark";
import { requestHasAdultMediaAccess } from "@/lib/ageGate";
import { readSirensVaultLookupItem } from "@/lib/sirensVaultFastIndex";
import { getVipLoungeAccess, isVipCatalogRecord, isVipMediaId } from "@/lib/vipAccess";
import { isVipMediaRequest } from "@/lib/vipMediaPolicy";
import { deletionMediaHidden } from '@/lib/accountDeletionVisibility';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeRoot(raw: string) {
  const next = String(raw || "").trim();
  return next.endsWith("/") ? next.slice(0, -1) : next;
}

// Temporary site copy root used by Void / feed posts.
function resolveSiteMediaRoot() {
  const mediaRoot = String(process.env.MEDIA_ROOT || "").trim();
  if (mediaRoot) return mediaRoot;
  const uploadsDir = String(process.env.UPLOADS_DIR || "").trim();
  if (uploadsDir) return uploadsDir.replace(/\/$/, "") + "/media";
  return "/var/www/sirensvoid/uploads/media";
}

function resolveUploadMediaRoot() {
  const uploadsDir = String(process.env.UPLOADS_DIR || "").trim();
  if (uploadsDir) return uploadsDir.replace(/\/$/, "") + "/media";
  return "/var/www/sirensvoid/uploads/media";
}

// Permanent Sirens Vault archive root. Public route can fall back here when the site copy burns out.
function resolveVaultMediaRoot() {
  const mediaRoot = String(process.env.SV_VAULT_MEDIA_DIR || "").trim();
  if (mediaRoot) return mediaRoot;
  return "/mnt/svbox/sirensvoid/web/storage/vault-media";
}

const UPLOAD_MEDIA_ROOT = normalizeRoot(resolveUploadMediaRoot());
const SITE_MEDIA_ROOT = normalizeRoot(resolveSiteMediaRoot());
const VAULT_MEDIA_ROOT = normalizeRoot(resolveVaultMediaRoot());
const MEDIA_ROOT = SITE_MEDIA_ROOT;

// Where we store generated watermarked files (served through /api/media/file)
const WM_CACHE_ROOT = path.join(SITE_MEDIA_ROOT || VAULT_MEDIA_ROOT, "_wm_cache");
const POSTER_CACHE_ROOT = path.join(SITE_MEDIA_ROOT || VAULT_MEDIA_ROOT, "_poster_cache");
const CONTACT_SHEET_CACHE_ROOT = path.join(SITE_MEDIA_ROOT || VAULT_MEDIA_ROOT, "_contact_sheet_cache");
const PUBLIC_MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";
const HOT_MEDIA_CACHE_ROOT = normalizeRoot(String(process.env.SV_HOT_MEDIA_CACHE_ROOT || "/var/cache/sirensvoid-hot-media"));
const HOT_MEDIA_MAX_BYTES = Math.max(1, Number(process.env.SV_HOT_MEDIA_MAX_FILE_MB || 256)) * 1024 * 1024;
const CDN_MAP_PATH = String(process.env.SV_CDN_MAP_PATH || "/var/www/sirensvoid/web/storage/sirens-vault/cdn-map.json");
const CDN_DISABLED_FLAG = String(process.env.SV_CDN_DISABLED_FLAG || "/var/www/sirensvoid/web/storage/sirens-vault/cdn-disabled.flag");
// Poster generation runs on the helper and writes deterministic sidecars into
// the shared Vault. Reading those small JPEGs is safe and avoids request-time
// ffmpeg work (or a generic placeholder) on every public web worker.
const REMOTE_POSTER_SIDECARS_ENABLED = String(process.env.SV_MEDIA_REMOTE_POSTER_SIDECARS ?? "1").trim() !== "0";
const REQUEST_TIME_PREVIEW_BUILDS_ENABLED = String(process.env.SV_ALLOW_REQUEST_TIME_PREVIEW_BUILDS || "").trim() === "1";
const MISSING_POSTER_QUEUE_PATH = String(
  process.env.SV_MISSING_POSTER_QUEUE_PATH || path.join(HOT_MEDIA_CACHE_ROOT, "missing-posters.ndjson")
);

// Small in-memory cache: mediaId -> resolved absolute path
const RESOLVED_PATH_CACHE = new Map<string, string>();
const RESOLVED_PATH_CACHE_MAX = 2000;
let CDN_MAP_CACHE: { expiresAt: number; map: Record<string, any> } = { expiresAt: 0, map: {} };
const PLAYBACK_ID_CACHE_TTL_MS = Number(process.env.SV_MEDIA_PLAYBACK_ID_CACHE_MS || 60_000);
const PLAYBACK_ID_CACHE_MAX = 2000;
const PLAYBACK_ID_CACHE = new Map<string, { expiresAt: number; value: string }>();
const MEDIA_ACCESS_POLICY_PUBLIC_TTL_MS = Math.max(60_000, Number(process.env.SV_MEDIA_ACCESS_POLICY_PUBLIC_CACHE_MS || 6 * 60 * 60_000));
const MEDIA_ACCESS_POLICY_PROTECTED_TTL_MS = Math.max(5_000, Number(process.env.SV_MEDIA_ACCESS_POLICY_PROTECTED_CACHE_MS || 30_000));
const HOT_MEDIA_WARM_MAX_ACTIVE = Math.max(1, Math.min(8, Number(process.env.SV_HOT_MEDIA_WARM_MAX_ACTIVE || 2)));
const HOT_MEDIA_WARM_ACTIVE_TTL_MS = Math.max(60_000, Number(process.env.SV_HOT_MEDIA_WARM_ACTIVE_TTL_MS || 10 * 60_000));
const globalMediaFile = globalThis as any;
const HOT_MEDIA_WARM_ACTIVE: Map<string, number> = globalMediaFile.__svHotMediaWarmActive || new Map();
globalMediaFile.__svHotMediaWarmActive = HOT_MEDIA_WARM_ACTIVE;
const MEDIA_ACCESS_POLICY_CACHE: Map<string, { expiresAt: number; value: any }> = globalMediaFile.__svMediaAccessPolicyCache || new Map();
globalMediaFile.__svMediaAccessPolicyCache = MEDIA_ACCESS_POLICY_CACHE;
const MISSING_POSTER_QUEUE_IDS: Set<string> = globalMediaFile.__svMissingPosterQueueIds || new Set();
globalMediaFile.__svMissingPosterQueueIds = MISSING_POSTER_QUEUE_IDS;
const CDN_POSTER_HEALTH_CACHE: Map<string, { expiresAt: number; ok: boolean }> =
  globalMediaFile.__svCdnPosterHealthCache || new Map();
globalMediaFile.__svCdnPosterHealthCache = CDN_POSTER_HEALTH_CACHE;

async function cdnRedirectsDisabled() {
  if (String(process.env.SV_MEDIA_CDN_REDIRECTS_DISABLED || "").trim() === "1") return true;
  try { await fsp.stat(CDN_DISABLED_FLAG); return true; } catch { return false; }
}

async function readCdnMap() {
  const now = Date.now();
  if (CDN_MAP_CACHE.expiresAt > now) return CDN_MAP_CACHE.map;
  try {
    const parsed = JSON.parse(await fsp.readFile(CDN_MAP_PATH, "utf8"));
    CDN_MAP_CACHE = { expiresAt: now + 30_000, map: parsed && typeof parsed === "object" ? parsed : {} };
  } catch {
    CDN_MAP_CACHE = { expiresAt: now + 30_000, map: {} };
  }
  return CDN_MAP_CACHE.map;
}

async function cdnUrlForRequest(req: NextRequest, id: string, wantsPoster: boolean) {
  // Public CDN objects do not enforce the verified-age cookie.
  return "";
  if (!shouldUseCdnForRequest(req)) return "";
  if (await cdnRedirectsDisabled()) return "";
  const rawMap = await readCdnMap();
  const map = rawMap?.items && typeof rawMap.items === "object" ? rawMap.items : rawMap;
  if (wantsPoster) {
    const base = String(id || "").replace(/\.[^.]+$/, "");
    for (const candidate of [`${base}-thumb.jpg`, `${base}-poster.jpg`]) {
      const entry = map[candidate];
      if (entry?.url) return String(entry.url);
    }
    return "";
  }
  const direct = map[id];
  if (direct?.url) return String(direct.url);
  return "";
}

async function cdnPosterUrlLooksUsable(rawUrl: string) {
  const value = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(value)) return false;
  const now = Date.now();
  const cached = CDN_POSTER_HEALTH_CACHE.get(value);
  if (cached && cached.expiresAt > now) return cached.ok;

  let ok = false;
  try {
    const res = await fetch(value, {
      method: "HEAD",
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(900),
    });
    ok = res.status >= 200 && res.status < 400 && String(res.headers.get("content-type") || "").toLowerCase().startsWith("image/");
  } catch {
    ok = false;
  }

  CDN_POSTER_HEALTH_CACHE.set(value, { expiresAt: now + (ok ? 5 * 60_000 : 60_000), ok });
  if (CDN_POSTER_HEALTH_CACHE.size > 1000) CDN_POSTER_HEALTH_CACHE.clear();
  return ok;
}

function encodeInternalPathPart(raw: string) {
  return String(raw || "")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function accelRedirectForAbs(absPath: string) {
  const full = path.resolve(String(absPath || ""));
  const roots = [
    { root: path.resolve(UPLOAD_MEDIA_ROOT), prefix: "/__sv_upload_media_internal/" },
    { root: path.resolve(SITE_MEDIA_ROOT), prefix: "/__sv_media_internal/" },
    { root: path.resolve(VAULT_MEDIA_ROOT), prefix: "/__sv_vault_media_internal/" },
    { root: path.resolve(HOT_MEDIA_CACHE_ROOT), prefix: "/__sv_hot_media_internal/" },
  ];

  for (const item of roots) {
    if (full === item.root || full.startsWith(item.root + path.sep)) {
      const rel = path.relative(item.root, full).split(path.sep).join("/");
      return item.prefix + encodeInternalPathPart(rel);
    }
  }

  return "";
}

function isInsideRoot(absPath: string, root: string) {
  const full = path.resolve(String(absPath || ""));
  const base = path.resolve(String(root || ""));
  return full === base || full.startsWith(base + path.sep);
}

function nodeStreamToWeb(stream: Readable) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const cleanup = () => {
        stream.off("data", onData);
        stream.off("end", onEnd);
        stream.off("close", onEnd);
        stream.off("error", onError);
      };
      const safeClose = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {}
      };
      const onEnd = () => safeClose();
      const onError = (error: any) => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.error(error);
        } catch {}
      };
      const onData = (chunk: any) => {
        if (closed) return;
        try {
          controller.enqueue(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        } catch {
          closed = true;
          cleanup();
          stream.destroy();
        }
      };

      stream.on("data", onData);
      stream.once("end", onEnd);
      stream.once("close", onEnd);
      stream.once("error", onError);
    },
    cancel() {
      try {
        stream.destroy();
      } catch {}
    },
  });
}

function safeId(raw: string | null): string | null {
  if (!raw) return null;
  const id = String(raw).trim();
  if (!id) return null;
  if (id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) return null;
  if (id !== path.basename(id)) return null;
  if (id.length > 240) return null;
  if (/[\x00-\x1f\x7f]/.test(id)) return null;
  return id;
}

function queueMissingPosterRepair(mediaId: string) {
  const id = safeId(mediaId);
  if (!id || MISSING_POSTER_QUEUE_IDS.has(id)) return;
  MISSING_POSTER_QUEUE_IDS.add(id);
  if (MISSING_POSTER_QUEUE_IDS.size > 2000) MISSING_POSTER_QUEUE_IDS.clear();

  const timer = setTimeout(() => {
    const line = JSON.stringify({ id, at: new Date().toISOString(), reason: "poster-missing" }) + "\n";
    void fsp.mkdir(path.dirname(MISSING_POSTER_QUEUE_PATH), { recursive: true })
      .then(() => fsp.appendFile(MISSING_POSTER_QUEUE_PATH, line, "utf8"))
      .catch(() => null);
  }, 0);
  try {
    timer.unref?.();
  } catch {}
}

function contentTypeFor(name: string): string {
  const ext = (name.split(".").pop() || "").toLowerCase();
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "m3u8":
      return "application/vnd.apple.mpegurl";
    case "ts":
      return "video/mp2t";
    case "mov":
      return "video/quicktime";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
    case "aac":
      return "audio/mp4";
    case "oga":
    case "ogg":
      return "audio/ogg";
    case "wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

function isImageType(ct: string) {
  return ct.startsWith("image/");
}

function isVideoType(ct: string) {
  return ct.startsWith("video/");
}

function clampInt(n: any, lo: number, hi: number, def: number) {
  const x = Number(n);
  if (!Number.isFinite(x)) return def;
  return Math.max(lo, Math.min(hi, Math.round(x)));
}

function serveTimeMediaBuildsEnabled() {
  return String(process.env.SV_MAIN_SERVE_TIME_MEDIA_BUILDS || "").trim() === "1";
}

function canBuildServeTimePreview(mediaId: string) {
  return serveTimeMediaBuildsEnabled() && REQUEST_TIME_PREVIEW_BUILDS_ENABLED;
}

function hasActiveBadge(prof: any): boolean {
  return true;
}

function parseExpiryMs(v: any) {
  const ms = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function supportSecret() {
  return String(process.env.SIRENSVOID_SUPPORT_SHARED_SECRET || "").trim();
}

function isAuthorizedTranscodeSourceRequest(req: NextRequest, url: URL) {
  const expected = supportSecret();
  if (!expected) return false;
  const headerSecret = String(req.headers.get("x-sirensvoid-support-secret") || "").trim();
  if (headerSecret && headerSecret === expected) return true;
  if (url.searchParams.get("transcode_source") !== "1") return false;
  if (String(url.searchParams.get("token") || "") === expected) return true;
  const id = safeId(url.searchParams.get("id"));
  const expires = Number(url.searchParams.get("transcode_exp") || "0");
  const signature = String(url.searchParams.get("transcode_sig") || "");
  if (!id || !Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const wanted = crypto.createHmac("sha256", expected).update(`transcode:${id}.${expires}`).digest("hex");
  const left = Buffer.from(signature);
  const right = Buffer.from(wanted);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function isAuthorizedAstraMediaProbe(req: NextRequest) {
  // Astra only needs to prove that a canonical media object exists before it
  // promotes the corresponding SirensVoid page. Keep this bypass HEAD-only so
  // the bridge credential cannot be used to retrieve adult media bytes.
  if (req.method !== "HEAD") return false;
  const expected = String(process.env.ASTRA_BRIDGE_TOKEN || "").trim();
  if (!expected) return false;
  const authorization = String(req.headers.get("authorization") || "").trim();
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const supplied = bearer || String(req.headers.get("x-astra-token") || req.headers.get("x-agent-key") || "").trim();
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function hasValidMediaSignature(url: URL, mediaId: string) {
  const exp = Number(url.searchParams.get("exp") || "0");
  const sig = String(url.searchParams.get("sig") || "");
  return Number.isFinite(exp) && Boolean(sig) && verifyMediaSig(mediaId, exp, sig);
}

function isGeneratedUploadOriginal(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|webm|mov|m4v)$/i.test(String(id || ""));
}

function parseMediaDataJson(raw: any) {
  try {
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function generatedUploadOriginalIsReady(mediaId: string): Promise<boolean> {
  const id = safeId(mediaId);
  if (!id || !isGeneratedUploadOriginal(id)) return false;

  const media = await (prisma as any).media?.findUnique?.({
    where: { id } as any,
    select: { dataJson: true } as any,
  }).catch(() => null);
  const data = parseMediaDataJson(media?.dataJson);
  const status = String(data?.processingStatus || "").trim().toLowerCase();
  const delivery = String(data?.helperTranscode?.delivery || "").trim().toLowerCase();
  const playbackId = idFromMediaUrl(data?.playbackUrl || data?.cdnPlaybackUrl);
  if (playbackId) return false;
  if (status !== "ready") return false;

  return (
    delivery === "not-smaller" ||
    delivery === "skipped" ||
    Boolean(data?.helperTranscode?.updatedAt && Number(data?.helperTranscode?.originalBytes || 0) > 0)
  );
}

async function viewerProfileIdForRequest(req: NextRequest): Promise<string | null> {
  const token =
    req.cookies.get("session")?.value ||
    req.cookies.get("sv_session")?.value ||
    req.cookies.get("__Host-session")?.value ||
    req.cookies.get("__Host-sv_session")?.value ||
    req.cookies.get("__Secure-session")?.value ||
    req.cookies.get("__Secure-sv_session")?.value ||
    "";
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { token },
    select: { userId: true, expiresAt: true, user: { select: { profile: { select: { id: true } } } } } as any,
  } as any).catch(() => null);
  if (!session?.userId || parseExpiryMs((session as any).expiresAt) <= Date.now()) return null;
  return String((session as any)?.user?.profile?.id || "").trim() || null;
}

function idFromMediaUrl(raw: any) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s, "https://sirensvoid.local");
    if (u.pathname === "/api/media/file") return safeId(u.searchParams.get("id")) || "";
  } catch {}
  const match = s.match(/(?:\?|&)id=([^&#]+)/);
  if (match) return safeId(decodeURIComponent(match[1] || "")) || "";
  return "";
}

function hlsParentCandidates(id: string) {
  const match = String(id || "").match(/^(.*)-hls-(?:master|.+?)\.(?:m3u8|ts)$/i);
  const base = safeId(match?.[1] || "");
  return base ? [base, `${base}.mp4`, `${base}.webm`, `${base}.mov`] : [];
}

async function mediaAccessPolicy(mediaId: string) {
  const id = safeId(mediaId);
  if (!id) return { protected: true, reason: "bad_id", ownerProfileId: "" };

  const cached = MEDIA_ACCESS_POLICY_CACHE.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const remember = (value: any) => {
    const reason = String(value?.reason || "");
    // Fast-index membership can change as moderation/repair runs, and an
    // unknown result may only be a transient shard/DB miss. Never retain
    // either decision for the normal six-hour public-media window.
    const shortLivedDecision = reason === "unknown_public" || reason === "public_vault_fast_index";
    const ttl = value?.protected || shortLivedDecision
      ? MEDIA_ACCESS_POLICY_PROTECTED_TTL_MS
      : MEDIA_ACCESS_POLICY_PUBLIC_TTL_MS;
    MEDIA_ACCESS_POLICY_CACHE.set(id, { expiresAt: Date.now() + ttl, value });
    if (MEDIA_ACCESS_POLICY_CACHE.size > 5000) {
      for (const [key, entry] of MEDIA_ACCESS_POLICY_CACHE) {
        if (!entry?.expiresAt || entry.expiresAt <= Date.now() || MEDIA_ACCESS_POLICY_CACHE.size > 4000) {
          MEDIA_ACCESS_POLICY_CACHE.delete(key);
        }
      }
    }
    return value;
  };

  if (id.startsWith("wm_logo_")) return remember({ protected: false, reason: "watermark_logo", ownerProfileId: "" });
  if (/-hls-(?:master|[a-z0-9_-]+)\.m3u8$/i.test(id) || /\.ts$/i.test(id)) {
    return remember({ protected: false, reason: "hls_child", ownerProfileId: "" });
  }

  const media = await prisma.media.findUnique({
    where: { id },
    select: {
      profileId: true,
      post: { select: { profileId: true, visibility: true, state: true, expiresAt: true } },
    } as any,
  } as any).catch(() => null);

  if (media?.post) {
    const visibility = String((media as any).post.visibility || "").toUpperCase();
    const state = String((media as any).post.state || "").toUpperCase();
    const isPublic = ["FREE", "PUBLIC"].includes(visibility) && (!state || state === "ACTIVE");
    return remember({
      protected: !isPublic,
      reason: isPublic ? "public_post" : "private_post",
      ownerProfileId: String((media as any).post.profileId || (media as any).profileId || ""),
    });
  }

  // Some upload/import flows store the public file name in Media.url/dataJson while
  // Media.id is an internal row id. Resolve that before falling through to Vault,
  // otherwise public profile posts can be mistaken for private vault files.
  const postMediaByUrl = await prisma.media.findFirst({
    where: {
      OR: [
        { url: { contains: id } as any },
        { dataJson: { contains: id } as any },
      ],
      postId: { not: null } as any,
    } as any,
    select: {
      profileId: true,
      post: { select: { profileId: true, visibility: true, state: true, expiresAt: true } },
    } as any,
  } as any).catch(() => null);

  if (postMediaByUrl?.post) {
    const visibility = String((postMediaByUrl as any).post.visibility || "").toUpperCase();
    const state = String((postMediaByUrl as any).post.state || "").toUpperCase();
    const isPublic = ["FREE", "PUBLIC"].includes(visibility) && (!state || state === "ACTIVE");
    return remember({
      protected: !isPublic,
      reason: isPublic ? "public_post_url" : "private_post_url",
      ownerProfileId: String((postMediaByUrl as any).post.profileId || (postMediaByUrl as any).profileId || ""),
    });
  }

  const chatRef = await prisma.chatMessage.findFirst({
    where: {
      mediaUrl: { contains: id } as any,
      expiresAt: { gt: new Date() },
    } as any,
    select: { threadId: true, senderProfileId: true } as any,
  } as any).catch(() => null);
  if (chatRef?.threadId) {
    return remember({
      protected: true,
      reason: "chat_media",
      ownerProfileId: String((chatRef as any).senderProfileId || ""),
      threadId: String((chatRef as any).threadId || ""),
    });
  }

  const vault = await prisma.vaultItem.findFirst({
    where: {
      isDeleted: false,
      OR: [
        { filename: id },
        { path: { contains: id } as any },
      ],
    } as any,
    select: { profileId: true, isPublic: true } as any,
  } as any).catch(() => null);
  if (vault) {
    return remember({
      protected: !Boolean((vault as any).isPublic),
      reason: Boolean((vault as any).isPublic) ? "public_vault" : "private_vault",
      ownerProfileId: String((vault as any).profileId || ""),
    });
  }

  // New feeder drops enter the append-only public Vault overlay before the
  // slower Prisma catalogue is reconciled. Its exact-ID lookup shard contains
  // only active public Vault entries, so it is the authoritative fast fallback.
  const fastVaultItem = await readSirensVaultLookupItem(id).catch(() => null);
  if (fastVaultItem) {
    return remember({ protected: false, reason: "public_vault_fast_index", ownerProfileId: "" });
  }

  return remember({ protected: false, reason: "unknown_public", ownerProfileId: "" });
}

const EXPLICIT_PUBLIC_MEDIA_POLICY_REASONS = new Set([
  "public_post",
  "public_post_url",
  "public_vault",
  "public_vault_fast_index",
]);

function isExplicitlyPublicMediaPolicy(policy: any) {
  return (
    policy?.protected === false &&
    EXPLICIT_PUBLIC_MEDIA_POLICY_REASONS.has(String(policy?.reason || ""))
  );
}

async function canViewerAccessProtectedMedia(viewerProfileId: string, policy: any) {
  if (!viewerProfileId) return false;
  const admin = await prisma.profile.findUnique({
    where: { id: viewerProfileId },
    select: { role: true } as any,
  }).catch(() => null);
  const role = String((admin as any)?.role || "").toUpperCase();
  if (["ADMIN", "OWNER", "ROOT", "SUPERADMIN", "FOUNDER"].includes(role)) return true;
  if (policy.ownerProfileId && String(policy.ownerProfileId) === String(viewerProfileId)) return true;
  if(areaThreadParty(policy.threadId)){try{return Boolean(await areaChatProfile(policy.threadId,[viewerProfileId]));}catch{return false;}}
  if (policy.threadId) {
    const member = await prisma.chatMember.findUnique({
      where: { threadId_profileId: { threadId: String(policy.threadId), profileId: viewerProfileId } },
      select: { id: true },
    }).catch(() => null);
    return Boolean(member?.id);
  }
  return true;
}

async function canPrewarmMediaRequest(req: NextRequest, mediaId: string, trustedSignedRequest: boolean, authorizedTranscodeSource: boolean) {
  if (trustedSignedRequest || authorizedTranscodeSource) return true;
  const policy = await mediaAccessPolicy(mediaId).catch(() => null);
  if (!policy?.protected) return true;
  const viewerProfileId = await viewerProfileIdForRequest(req);
  if (!viewerProfileId) return false;
  return canViewerAccessProtectedMedia(viewerProfileId, policy);
}

async function enforceMediaSignature(req: NextRequest, mediaId: string) {
  if (String(process.env.SV_MEDIA_SIGNING_DISABLED || "").trim() === "1") return null;
  const policy = await mediaAccessPolicy(mediaId);
  if (!policy.protected) return null;

  const url = new URL(req.url);
  const exp = Number(url.searchParams.get("exp") || "0");
  const sig = String(url.searchParams.get("sig") || "");

  // Chat/group APIs only hand signed media URLs to authorized viewers. Media
  // element requests can be cookie-fragile in browsers/WebViews, so a valid
  // short-lived signature must be enough to read the file.
  if (Number.isFinite(exp) && sig && verifyMediaSig(mediaId, exp, sig)) {
    return null;
  }

  const viewerProfileId = await viewerProfileIdForRequest(req);
  if (!viewerProfileId) return NextResponse.json({ ok: false, error: "MEDIA_AUTH_REQUIRED" }, { status: 401 });
  if (!(await canViewerAccessProtectedMedia(viewerProfileId, policy))) {
    return NextResponse.json({ ok: false, error: "MEDIA_FORBIDDEN" }, { status: 403 });
  }

  if (!Number.isFinite(exp) || !sig || !verifyMediaSig(mediaId, exp, sig)) {
    return NextResponse.json({ ok: false, error: "MEDIA_SIGNATURE_REQUIRED", reason: policy.reason }, { status: 403 });
  }
  return null;
}

function localPathFromPublicUrl(u: string): string | null {
  const s = String(u || "").trim();
  if (!s) return null;

  try {
    const url = new URL(s, "http://local");
    const id = safeId(url.searchParams.get("id"));
    if (url.pathname === "/api/media/file" && id) {
      return path.join(SITE_MEDIA_ROOT, id);
    }
  } catch {}

  return null;
}

function svgTextOverlay(text: string, fontSize: number, opacity01: number) {
  const safe = String(text || "").slice(0, 64).replace(/[<>&"]/g, "");
  const fs = Math.max(10, Math.min(72, Math.round(fontSize)));
  const padX = Math.max(8, Math.round(fs * 0.6));
  const padY = Math.max(6, Math.round(fs * 0.45));
  const width = Math.max(200, Math.round(safe.length * fs * 0.65) + padX * 2);
  const height = Math.max(40, Math.round(fs * 1.6) + padY * 2);

  const alpha = Math.max(0, Math.min(1, opacity01));
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <filter id="shadow" x="-50%" y="-50%" width="200%" height="200%">
      <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="black" flood-opacity="0.55"/>
    </filter>
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" fill="rgba(0,0,0,0)"/>
  <text x="${padX}" y="${Math.round(height * 0.68)}"
        font-family="Arial, Helvetica, sans-serif"
        font-size="${fs}"
        font-weight="700"
        fill="rgba(255,255,255,${alpha})"
        filter="url(#shadow)">${safe}</text>
</svg>`;
  return Buffer.from(svg);
}

function normalizeBase(base: string): string {
  if (!base) return process.cwd();
  return path.isAbsolute(base) ? base : path.join(process.cwd(), base);
}

async function findFileByName(filename: string, roots: string[], maxDepth = 6, maxEntries = 20000) {
  const deny = new Set(["node_modules", ".next", ".git", "_archive_sv", "prisma"]);
  let scanned = 0;

  type Q = { dir: string; depth: number };
  const q: Q[] = [];

  for (const r of roots) q.push({ dir: r, depth: 0 });

  while (q.length) {
    const cur = q.shift()!;
    if (cur.depth > maxDepth) continue;

    let ents: any[] = [];
    try {
      ents = await fsp.readdir(cur.dir, { withFileTypes: true } as any);
    } catch {
      continue;
    }

    for (const ent of ents) {
      scanned++;
      if (scanned > maxEntries) return null;

      const name = String(ent.name || "");
      if (!name) continue;

      if (ent.isDirectory?.()) {
        if (deny.has(name)) continue;
        q.push({ dir: path.join(cur.dir, name), depth: cur.depth + 1 });
        continue;
      }

      if (ent.isFile?.() && name === filename) {
        return path.join(cur.dir, name);
      }
    }
  }

  return null;
}

function rememberResolvedMediaPath(mediaId: string, fp: string) {
  RESOLVED_PATH_CACHE.set(mediaId, fp);
  if (RESOLVED_PATH_CACHE.size > RESOLVED_PATH_CACHE_MAX) {
    RESOLVED_PATH_CACHE.clear();
    RESOLVED_PATH_CACHE.set(mediaId, fp);
  }
  return fp;
}

async function resolveMediaAbsPath(mediaId: string): Promise<string | null> {
  const cached = RESOLVED_PATH_CACHE.get(mediaId);
  if (cached) {
    const st = await fsp.stat(cached).catch(() => null);
    if (st?.isFile()) return cached;
    RESOLVED_PATH_CACHE.delete(mediaId);
  }

  const fastBases = [
    normalizeBase(SITE_MEDIA_ROOT),
    normalizeBase(HOT_MEDIA_CACHE_ROOT),
  ];

  for (const b of fastBases) {
    const cand = path.join(b, mediaId);
    const st = await fsp.stat(cand).catch(() => null);
    if (st?.isFile()) {
      return rememberResolvedMediaPath(mediaId, cand);
    }
  }

  const hotIdCache = hotMediaIdCachePath(mediaId);
  if (hotIdCache) {
    const st = await fsp.stat(hotIdCache).catch(() => null);
    if (st?.isFile() && st.size > 0) return rememberResolvedMediaPath(mediaId, hotIdCache);
  }

  const vaultCand = path.join(normalizeBase(VAULT_MEDIA_ROOT), mediaId);
  const vaultSt = await fsp.stat(vaultCand).catch(() => null);
  if (vaultSt?.isFile()) return rememberResolvedMediaPath(mediaId, vaultCand);

  // Last resort only searches local roots. Recursing through the remote Vault
  // mount can block video playback while a storage scan is busy.
  const found = await findFileByName(mediaId, [
    normalizeBase(SITE_MEDIA_ROOT),
    normalizeBase(HOT_MEDIA_CACHE_ROOT),
  ], 2, 5000);

  if (found) {
    return rememberResolvedMediaPath(mediaId, found);
  }

  return null;
}

async function resolveDirectMediaAbsPath(
  mediaId: string,
  options: { includeVault?: boolean } = {}
): Promise<string | null> {
  const includeVault = options.includeVault !== false;
  const cached = RESOLVED_PATH_CACHE.get(mediaId);
  if (cached) {
    const st = await fsp.stat(cached).catch(() => null);
    if (st?.isFile() && (includeVault || !isInsideRoot(cached, VAULT_MEDIA_ROOT))) return cached;
    RESOLVED_PATH_CACHE.delete(mediaId);
  }

  const bases = [
    normalizeBase(SITE_MEDIA_ROOT),
    normalizeBase(HOT_MEDIA_CACHE_ROOT),
    ...(includeVault ? [normalizeBase(VAULT_MEDIA_ROOT)] : []),
  ];

  for (const b of bases) {
    const cand = path.join(b, mediaId);
    const st = await fsp.stat(cand).catch(() => null);
    if (st?.isFile()) {
      RESOLVED_PATH_CACHE.set(mediaId, cand);
      if (RESOLVED_PATH_CACHE.size > RESOLVED_PATH_CACHE_MAX) {
        RESOLVED_PATH_CACHE.clear();
        RESOLVED_PATH_CACHE.set(mediaId, cand);
      }
      return cand;
    }
  }

  return null;
}

function sidecarPreviewIds(mediaIds: string[], preferredKinds: Array<"poster" | "thumb"> = ["poster", "thumb"]) {
  const exts = [".jpg", ".jpeg", ".png", ".webp"];
  const seen = new Set<string>();
  const out: string[] = [];

  const push = (value: string) => {
    const id = safeId(value);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };

  for (const rawId of mediaIds) {
    const id = safeId(rawId);
    if (!id) continue;
    if (isImageType(contentTypeFor(id))) push(id);

    const exactBase = id.replace(/\.[^.]+$/i, "");
    const sourceBase = exactBase.replace(/-playback$/i, "");
    const bases = Array.from(new Set([exactBase, sourceBase].filter(Boolean)));

    for (const base of bases) {
      for (const kind of preferredKinds) {
        for (const ext of exts) push(`${base}-${kind}${ext}`);
      }
    }
  }

  return out;
}

async function resolvePreviewSidecar(
  mediaIds: string[],
  preferredKinds: Array<"poster" | "thumb"> = ["poster", "thumb"],
  options: { includeVault?: boolean } = {}
) {
  for (const candidate of sidecarPreviewIds(mediaIds, preferredKinds)) {
    const type = contentTypeFor(candidate);
    if (!isImageType(type)) continue;
    const fp = await resolveDirectMediaAbsPath(candidate, options);
    const st = fp ? await fsp.stat(fp).catch(() => null) : null;
    if (st?.isFile() && st.size > 0) return { fp, st, type };
  }

  return null;
}

async function serveImageFile(fp: string, type: string, st?: any, directStream = false) {
  const fileSt = st || (await fsp.stat(fp).catch(() => null));
  if (!fileSt?.isFile() || fileSt.size <= 0) return null;

  // VIP responses cross a Node entitlement gateway before reaching Nginx.
  // Send the JPEG bytes through that gateway; an empty X-Accel response with a
  // nonzero Content-Length is truncated by Node before Nginx can follow it.
  const accel = directStream ? "" : accelRedirectForAbs(fp);
  if (accel) {
    return new NextResponse(null, {
      status: 200,
      headers: {
        "X-Accel-Redirect": accel,
        "Content-Type": type,
        "Content-Length": String(fileSt.size),
        "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
      },
    });
  }

  const stream = createReadStream(fp);
  return new NextResponse(nodeStreamToWeb(stream), {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(fileSt.size),
      "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
    },
  });
}

function previewPlaceholderResponse(video = false) {
  const svg = video
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#111827"/><stop offset=".54" stop-color="#0f172a"/><stop offset="1" stop-color="#312e81"/></linearGradient><radialGradient id="r" cx=".72" cy=".18" r=".74"><stop stop-color="#22d3ee" stop-opacity=".28"/><stop offset=".62" stop-color="#ec4899" stop-opacity=".10"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs><rect width="960" height="540" fill="url(#g)"/><rect width="960" height="540" fill="url(#r)"/><circle cx="480" cy="270" r="76" fill="rgba(255,255,255,.12)" stroke="rgba(255,255,255,.34)" stroke-width="3"/><path d="M458 226v88l76-44z" fill="rgba(255,255,255,.86)"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#111827"/><stop offset=".55" stop-color="#18181b"/><stop offset="1" stop-color="#164e63"/></linearGradient></defs><rect width="960" height="540" fill="url(#g)"/><rect x="336" y="188" width="288" height="164" rx="26" fill="rgba(255,255,255,.10)" stroke="rgba(255,255,255,.30)" stroke-width="3"/><circle cx="410" cy="246" r="25" fill="rgba(255,255,255,.52)"/><path d="M356 330l78-78 56 52 42-36 72 62z" fill="rgba(255,255,255,.46)"/></svg>`;
  const body = Buffer.from(svg);
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Length": String(body.length),
      // A placeholder is temporary repair state, never durable media. Caching
      // it made a repaired poster remain blank in browsers and intermediary
      // caches long after the JPEG sidecar existed.
      "Cache-Control": "private, no-store, max-age=0",
      "x-sv-media-preview": "placeholder",
    },
  });
}

function statNumber(value: any) {
  return typeof value === "bigint" ? Number(value) : Number(value || 0);
}

async function browserSafePlaybackIdFor(mediaId: string): Promise<string> {
  const id = safeId(mediaId);
  if (!id || /-playback\.mp4$/i.test(id) || /\.(m3u8|ts)$/i.test(id)) return "";
  if (!isVideoType(contentTypeFor(id))) return "";

  const now = Date.now();
  const cached = PLAYBACK_ID_CACHE.get(id);
  if (cached && cached.expiresAt > now) return cached.value;

  const remember = (value: string) => {
    PLAYBACK_ID_CACHE.set(id, { expiresAt: now + PLAYBACK_ID_CACHE_TTL_MS, value });
    if (PLAYBACK_ID_CACHE.size > PLAYBACK_ID_CACHE_MAX) PLAYBACK_ID_CACHE.clear();
    return value;
  };

  if (await resolveHotMediaIdCache(id).catch(() => null)) return remember("");

  const candidates: string[] = [];
  candidates.push(id.replace(/\.[^.]+$/i, "-playback.mp4"));

  const media = await (prisma as any).media?.findUnique?.({
    where: { id } as any,
    select: { dataJson: true } as any,
  }).catch(() => null);

  try {
    const data = media?.dataJson ? JSON.parse(String(media.dataJson)) : {};
      const playbackId = idFromMediaUrl(data?.playbackUrl || data?.cdnPlaybackUrl);
      if (playbackId) candidates.push(playbackId);
  } catch {}

  for (const candidate of Array.from(new Set(candidates))) {
    if (!candidate || candidate === id) continue;
    const fp = await resolveDirectMediaAbsPath(candidate);
    const st = fp ? await fsp.stat(fp).catch(() => null) : null;
    if (st?.isFile() && st.size > 0) return remember(candidate);
  }

  return remember("");
}

async function sourceVideoIdForHlsPoster(mediaId: string): Promise<string> {
  const id = safeId(mediaId);
  if (!id || !/-hls-(?:master|[a-z0-9_-]+)\.m3u8$/i.test(id)) return "";
  const base = id.replace(/-hls-(?:master|[a-z0-9_-]+)\.m3u8$/i, "");
  for (const ext of [".mp4", ".webm", ".mov", ".m4v"]) {
    const candidate = safeId(`${base}${ext}`);
    if (!candidate) continue;
    const fp = await resolveDirectMediaAbsPath(candidate);
    if (fp) return candidate;
  }
  return "";
}


function hotMediaCachePaths(srcAbs: string, mediaId: string, st: any) {
  const ext = path.extname(mediaId).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12);
  const mediaIdPath = hotMediaIdCachePath(mediaId);
  const stableKey = crypto
    .createHash("sha256")
    .update(JSON.stringify({
      v: 2,
      mediaId,
      size: st.size,
      mtimeSec: Math.floor(Number(st.mtimeMs || 0) / 1000),
    }))
    .digest("hex")
    .slice(0, 24);
  const hashKey = crypto
    .createHash("sha256")
    .update(JSON.stringify({ v: 1, srcAbs, mediaId, size: st.size, mtimeMs: st.mtimeMs }))
    .digest("hex")
    .slice(0, 24);
  const legacyKey = Buffer.from(String(srcAbs || "")).toString("base64url").slice(0, 96);
  return Array.from(new Set([
    mediaIdPath,
    path.join(HOT_MEDIA_CACHE_ROOT, `${stableKey}${ext || ".bin"}`),
    path.join(HOT_MEDIA_CACHE_ROOT, `${hashKey}${ext || ".bin"}`),
    legacyKey ? path.join(HOT_MEDIA_CACHE_ROOT, `${legacyKey}${ext || ".bin"}`) : "",
  ].filter(Boolean)));
}

function hotMediaIdCachePath(mediaId: string) {
  const id = safeId(mediaId);
  if (!id || !HOT_MEDIA_CACHE_ROOT) return "";
  const ext = path.extname(id).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12) || ".bin";
  const key = crypto.createHash("sha256").update(id).digest("hex").slice(0, 32);
  return path.join(HOT_MEDIA_CACHE_ROOT, `media-${key}${ext}`);
}

async function hotCacheMatchesMediaKind(fp: string, mediaId: string) {
  const expectedType = contentTypeFor(mediaId);
  if (!isVideoType(expectedType) && !isImageType(expectedType)) return true;

  let handle: Awaited<ReturnType<typeof fsp.open>> | null = null;
  try {
    handle = await fsp.open(fp, "r");
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead < 4) return true;

    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const head4 = buffer.subarray(0, 4).toString("ascii");
    const isGif = head4 === "GIF8";
    const isWebp = buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    const isMp4 = bytesRead >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp";
    const looksImage = isJpeg || isPng || isGif || isWebp;

    if (isVideoType(expectedType) && looksImage) return false;
    if (isImageType(expectedType) && isMp4) return false;
    return true;
  } catch {
    return true;
  } finally {
    await handle?.close?.().catch(() => null);
  }
}

async function resolveHotMediaIdCache(mediaId: string) {
  const fp = hotMediaIdCachePath(mediaId);
  const st = fp ? await fsp.stat(fp).catch(() => null) : null;
  if (!st?.isFile?.() || st.size <= 0) return null;
  if (!(await hotCacheMatchesMediaKind(fp, mediaId))) {
    await fsp.rm(fp, { force: true }).catch(() => null);
    return null;
  }
  return { fp, st };
}

function pruneHotMediaWarmActive(now = Date.now()) {
  for (const [key, expiresAt] of HOT_MEDIA_WARM_ACTIVE.entries()) {
    if (!expiresAt || expiresAt <= now) HOT_MEDIA_WARM_ACTIVE.delete(key);
  }
}

function spawnHotMediaWarm(srcAbs: string, outAbs: string, expectedSize: number) {
  const now = Date.now();
  pruneHotMediaWarmActive(now);
  if (HOT_MEDIA_WARM_ACTIVE.has(outAbs) || HOT_MEDIA_WARM_ACTIVE.size >= HOT_MEDIA_WARM_MAX_ACTIVE) return;
  HOT_MEDIA_WARM_ACTIVE.set(outAbs, now + HOT_MEDIA_WARM_ACTIVE_TTL_MS);

  const code = `
const fs = require("fs/promises");
const path = require("path");
(async () => {
  const [srcAbs, outAbs, expectedRaw] = process.argv.slice(1);
  const expectedSize = Number(expectedRaw || 0);
  if (!srcAbs || !outAbs || !Number.isFinite(expectedSize) || expectedSize <= 0) return;
  const existing = await fs.stat(outAbs).catch(() => null);
  if (existing && existing.isFile && existing.isFile() && existing.size === expectedSize) return;
  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  const lockAbs = outAbs + ".lock";
  let lock = null;
  let tmpAbs = "";
  try {
    lock = await fs.open(lockAbs, "wx");
  } catch {
    return;
  }
  try {
    tmpAbs = outAbs + ".tmp-" + process.pid + "-" + Date.now();
    await fs.copyFile(srcAbs, tmpAbs);
    const st = await fs.stat(tmpAbs).catch(() => null);
    if (st && st.isFile && st.isFile() && st.size === expectedSize) {
      await fs.rename(tmpAbs, outAbs);
      tmpAbs = "";
    }
  } finally {
    if (lock) await lock.close().catch(() => {});
    await fs.rm(lockAbs, { force: true }).catch(() => {});
    if (tmpAbs) await fs.rm(tmpAbs, { force: true }).catch(() => {});
  }
})().catch(() => {});
`;

  try {
    const child = spawn(process.execPath, ["-e", code, srcAbs, outAbs, String(expectedSize)], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    HOT_MEDIA_WARM_ACTIVE.delete(outAbs);
    return;
  }

  const timer = setTimeout(() => HOT_MEDIA_WARM_ACTIVE.delete(outAbs), HOT_MEDIA_WARM_ACTIVE_TTL_MS);
  try {
    timer.unref?.();
  } catch {}
}

async function tryHotCacheMedia(srcAbs: string, mediaId: string, st: any, options: { warm?: boolean } = {}): Promise<string | null> {
  if (!st?.isFile?.() || !Number.isFinite(st.size) || st.size <= 0 || st.size > HOT_MEDIA_MAX_BYTES) return null;
  if (!HOT_MEDIA_CACHE_ROOT) return null;

  const candidates = hotMediaCachePaths(srcAbs, mediaId, st);
  for (const candidate of candidates) {
    const cached = await fsp.stat(candidate).catch(() => null);
    if (cached?.isFile?.() && cached.size === st.size) {
      if (candidate !== candidates[0] && candidates[0]) spawnHotMediaWarm(candidate, candidates[0], st.size);
      return candidate;
    }
  }
  if (!options.warm) return null;

  await fsp.mkdir(HOT_MEDIA_CACHE_ROOT, { recursive: true }).catch(() => null);
  if (candidates[0] && candidates[0] !== srcAbs) spawnHotMediaWarm(srcAbs, candidates[0], st.size);
  return null;
}

function warmHotCacheMediaSoon(srcAbs: string, mediaId: string, st: any, delayMs = 2500) {
  const timer = setTimeout(() => {
    void tryHotCacheMedia(srcAbs, mediaId, st, { warm: true }).catch(() => null);
  }, Math.max(0, delayMs));
  try {
    timer.unref?.();
  } catch {}
}

async function execFfmpeg(args: string[], timeoutMs = 30_000) {
  return await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", ["-nostdin", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {}
    }, Math.max(1000, timeoutMs));
    child.stderr.on("data", (chunk) => {
      err += String(chunk || "");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(err || `ffmpeg exited with code ${code}`));
    });
  });
}

async function buildVideoPoster(params: {
  srcAbs: string;
  mediaId: string;
  mediaStatSize: number;
  mediaStatMtimeMs: number;
}) {
  const { srcAbs, mediaId, mediaStatSize, mediaStatMtimeMs } = params;
  const keyObj = {
    v: 1,
    mediaId,
    size: mediaStatSize,
    mtimeMs: mediaStatMtimeMs,
  };
  const hash = crypto.createHash("sha256").update(JSON.stringify(keyObj)).digest("hex").slice(0, 16);
  const outName = `${mediaId.replace(/[^a-zA-Z0-9._-]/g, "_")}_${hash}.jpg`;
  const outAbs = path.join(POSTER_CACHE_ROOT, outName);

  const cached = await fsp.stat(outAbs).catch(() => null);
  if (cached?.isFile() && cached.size > 0) return outAbs;
  if (!canBuildServeTimePreview(mediaId)) return null;

  await fsp.mkdir(POSTER_CACHE_ROOT, { recursive: true });
  await execFfmpeg([
    "-y",
    "-ss",
    "00:00:04",
    "-i",
    srcAbs,
    "-frames:v",
    "1",
    "-vf",
    "scale='min(960,iw)':-2:force_original_aspect_ratio=decrease",
    "-q:v",
    "3",
    "-update",
    "1",
    outAbs,
  ]);

  const built = await fsp.stat(outAbs).catch(() => null);
  return built?.isFile() ? outAbs : null;
}

async function buildImagePoster(params: {
  srcAbs: string;
  mediaId: string;
  mediaStatSize: number;
  mediaStatMtimeMs: number;
}) {
  const { srcAbs, mediaId, mediaStatSize, mediaStatMtimeMs } = params;
  const keyObj = {
    v: 1,
    kind: "image-poster",
    mediaId,
    size: mediaStatSize,
    mtimeMs: mediaStatMtimeMs,
  };
  const hash = crypto.createHash("sha256").update(JSON.stringify(keyObj)).digest("hex").slice(0, 16);
  const outName = `${mediaId.replace(/[^a-zA-Z0-9._-]/g, "_")}_${hash}_imageposter.jpg`;
  const outAbs = path.join(POSTER_CACHE_ROOT, outName);

  const cached = await fsp.stat(outAbs).catch(() => null);
  if (cached?.isFile() && cached.size > 0) return outAbs;
  if (!canBuildServeTimePreview(mediaId)) return null;

  await fsp.mkdir(POSTER_CACHE_ROOT, { recursive: true });
  const tmpAbs = `${outAbs}.tmp-${process.pid}-${Date.now()}`;
  try {
    await sharp(srcAbs, { failOn: 'none', animated: false, limitInputPixels: 12000 * 12000 })
      .rotate()
      .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toFile(tmpAbs);
    const built = await fsp.stat(tmpAbs).catch(() => null);
    if (built?.isFile() && built.size > 0) {
      await fsp.rename(tmpAbs, outAbs);
      return outAbs;
    }
  } finally {
    await fsp.rm(tmpAbs, { force: true }).catch(() => {});
  }

  return null;
}

async function buildVideoContactSheet(params: {
  srcAbs: string;
  mediaId: string;
  mediaStatSize: number;
  mediaStatMtimeMs: number;
}) {
  const { srcAbs, mediaId, mediaStatSize, mediaStatMtimeMs } = params;
  const keyObj = { v: 2, mediaId, size: mediaStatSize, mtimeMs: mediaStatMtimeMs, layout: "smart-3x3-320x400" };
  const hash = crypto.createHash("sha256").update(JSON.stringify(keyObj)).digest("hex").slice(0, 16);
  const outName = mediaId.replace(/[^a-zA-Z0-9._-]/g, "_") + "_sheet_" + hash + ".jpg";
  const outAbs = path.join(CONTACT_SHEET_CACHE_ROOT, outName);

  const cached = await fsp.stat(outAbs).catch(() => null);
  if (cached?.isFile() && cached.size > 0) return outAbs;
  if (!canBuildServeTimePreview(mediaId)) return null;

  await fsp.mkdir(CONTACT_SHEET_CACHE_ROOT, { recursive: true });
  await execFfmpeg([
    "-y",
    "-i",
    srcAbs,
    "-vf",
    "fps=1/8,scale=320:400:force_original_aspect_ratio=increase,crop=320:400,tile=3x3",
    "-frames:v",
    "1",
    "-q:v",
    "3",
    outAbs,
  ]);

  const built = await fsp.stat(outAbs).catch(() => null);
  return built?.isFile() && built.size > 0 ? outAbs : null;
}


async function serveMedia(req: NextRequest) {
  try {
    const url = new URL(req.url);
    let id = safeId(url.searchParams.get("id"));
    if (!id) return NextResponse.json({ ok: false, error: "BAD_ID" }, { status: 400 });
    const requestedId = id;
    const vipProtected = await isVipMediaRequest(requestedId);
    if (vipProtected) {
      const access = await getVipLoungeAccess(req);
      if (!access.allowed) {
        return NextResponse.json({ ok: false, error: access.authenticated ? "VIP_SUPPORTER_REQUIRED" : "UNAUTH" }, {
          status: access.authenticated ? 403 : 401,
          headers: { "Cache-Control": "private, no-store", "Vary": "Cookie, Authorization, x-agent-key" },
        });
      }
    }

    const isHead = req.method === "HEAD";
    const range = req.headers.get("range");
    let type = contentTypeFor(id);
    const wantsPoster = url.searchParams.get("poster") === "1";
    const wantsContactSheet = url.searchParams.get("contact") === "1";
    const wantsPrewarm = url.searchParams.get("prewarm") === "1";
    const authorizedTranscodeSource = isAuthorizedTranscodeSourceRequest(req, url);
    const trustedSignedRequest = hasValidMediaSignature(url, requestedId);
    const isPublicProfileAvatar = /^avatar_[a-zA-Z0-9._-]+$/i.test(requestedId);

    // A signature protects against ID guessing; it is not age assurance. Never
    // disclose adult originals or previews merely because a URL was shared.
    if (!isPublicProfileAvatar && !authorizedTranscodeSource && !isAuthorizedAstraMediaProbe(req) && !(await requestHasAdultMediaAccess(req))) {
      const headers = {
        "Cache-Control": "private, no-store, max-age=0",
        "X-Robots-Tag": "noindex, nofollow, noarchive, noimageindex",
        "Vary": "Cookie, CF-IPCountry, X-Country-Code",
      };
      if (wantsPoster || wantsContactSheet) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><rect width="960" height="540" fill="#090511"/><radialGradient id="g"><stop stop-color="#7020a0" stop-opacity=".55"/><stop offset="1" stop-color="#090511"/></radialGradient><rect width="960" height="540" fill="url(#g)"/><text x="480" y="250" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="38" font-weight="700">AGE VERIFICATION REQUIRED</text><text x="480" y="305" text-anchor="middle" fill="#ddd" font-family="system-ui,sans-serif" font-size="22">Open SirensVoid to verify you are 18+</text></svg>`;
        return new NextResponse(svg, { status: 403, headers: { ...headers, "Content-Type": "image/svg+xml; charset=utf-8" } });
      }
      return NextResponse.json(
        { ok: false, error: "AGE_ASSURANCE_REQUIRED", ageGate: `/age-gate?returnTo=${encodeURIComponent(`${url.pathname}${url.search}`)}` },
        { status: 451, headers },
      );
    }

    // Poster requests are the hottest path on the Vault landing page. Resolve
    // the lightweight sidecar before touching the source video, querying for a
    // playback replacement, or walking the remote archive. When a sidecar is
    // missing, return a non-cacheable placeholder immediately and let the
    // bounded repair worker create it. A single missing poster must never hold
    // a browser connection (or an entire category rail) open on remote I/O.
    if (wantsPoster && isVideoType(type) && !isHead) {
      const earlySidecar = await resolvePreviewSidecar([requestedId], ["poster", "thumb"], {
        includeVault: REMOTE_POSTER_SIDECARS_ENABLED,
      }).catch(() => null);
      const earlyResponse = earlySidecar
        ? await serveImageFile(earlySidecar.fp, earlySidecar.type, earlySidecar.st, vipProtected).catch(() => null)
        : null;
      if (earlyResponse) return earlyResponse;
      queueMissingPosterRepair(requestedId);
      return previewPlaceholderResponse(true);
    }

    // Watermark defaults ON for images. Public query flags must not bypass normal media watermarking.
    const wmDisabled = id.startsWith("wm_logo_");
    const frame916 = url.searchParams.get("ar") === "916";
    const wantsWm = isImageType(type) && !range && !wmDisabled;
    const canUseHotIdCache =
      isVideoType(type) && !wantsPoster && !wantsContactSheet && !wantsWm && !authorizedTranscodeSource;
    const hotByRequest = canUseHotIdCache ? await resolveHotMediaIdCache(requestedId).catch(() => null) : null;

    if (wantsPoster && /\.m3u8$/i.test(id)) {
      const sourceId = await sourceVideoIdForHlsPoster(id);
      if (sourceId) {
        id = sourceId;
        type = contentTypeFor(id);
      }
    }

    if (!hotByRequest && isVideoType(type) && !authorizedTranscodeSource && isGeneratedUploadOriginal(id)) {
      const playbackId = id.replace(/\.[^.]+$/i, "-playback.mp4");
      const playbackFp = await resolveDirectMediaAbsPath(playbackId);
      if (playbackFp) {
        id = playbackId;
        type = contentTypeFor(id);
      }
    } else if (!hotByRequest && isVideoType(type)) {
      const playbackId = await browserSafePlaybackIdFor(id);
      if (playbackId) {
        id = playbackId;
        type = contentTypeFor(id);
      }
    }

    if (!wantsPrewarm && !wantsPoster && !wantsContactSheet && !wantsWm) {
      const cdnUrl = vipProtected ? "" : await cdnUrlForRequest(req, id, false);
      if (cdnUrl) {
        return NextResponse.redirect(cdnUrl, {
          status: 302,
          headers: {
            "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
            "x-sv-media-origin": "cdn-map",
          },
        });
      }
    }

    let fp = "";
    let st = null as Awaited<ReturnType<typeof fsp.stat>> | null;
    const hotById = canUseHotIdCache && id !== requestedId ? await resolveHotMediaIdCache(id).catch(() => null) : null;
    const hotDirect = hotByRequest || hotById;
    const hotDirectCanBypassProcessing =
      Boolean(hotDirect) &&
      (
        trustedSignedRequest ||
        authorizedTranscodeSource ||
        isExplicitlyPublicMediaPolicy(await mediaAccessPolicy(requestedId).catch(() => null))
      );
    if (hotDirect) {
      fp = hotDirect.fp;
      st = hotDirect.st;
      rememberResolvedMediaPath(id, fp);
      if (requestedId !== id) rememberResolvedMediaPath(requestedId, fp);
    } else {
      fp = await resolveMediaAbsPath(id);
      if (!fp) return NextResponse.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
      st = await fsp.stat(fp).catch(() => null);
    }
    if (!st || !st.isFile()) return NextResponse.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });

    if (
      // A validated ID-cache hit is a complete local playback source only when
      // the caller is trusted/signed or the access policy explicitly marks it public.
      !hotDirectCanBypassProcessing &&
      !wantsPoster &&
      !wantsContactSheet &&
      isVideoType(type) &&
      id === requestedId &&
      !/-playback\.mp4$/i.test(id) &&
      !isGeneratedUploadOriginal(id) &&
      !isInsideRoot(fp, VAULT_MEDIA_ROOT) &&
      !authorizedTranscodeSource
    ) {
      return NextResponse.json(
        { ok: false, error: "MEDIA_PROCESSING", detail: "Compressed playback is not ready yet." },
        {
          status: 425,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            "Retry-After": "15",
          },
        }
      );
    }

    if (!wantsPrewarm && !isInsideRoot(fp, VAULT_MEDIA_ROOT) && !authorizedTranscodeSource && !trustedSignedRequest) {
      const denied = await enforceMediaSignature(req, requestedId);
      if (denied) return denied;
    }

    if (wantsPrewarm) {
      if (!(await canPrewarmMediaRequest(req, requestedId, trustedSignedRequest, authorizedTranscodeSource))) {
        return NextResponse.json({ ok: false, error: "UNSIGNED_PREWARM" }, { status: 403 });
      }
      if (isVideoType(type) && !wantsPoster && !wantsContactSheet && !wantsWm) {
        const hotFp = await tryHotCacheMedia(fp, id, st, { warm: false }).catch(() => null);
        const requestedHotFp = requestedId !== id
          ? await tryHotCacheMedia(fp, requestedId, st, { warm: false }).catch(() => null)
          : hotFp;
        if (hotFp) rememberResolvedMediaPath(id, hotFp);
        if (requestedHotFp) rememberResolvedMediaPath(requestedId, requestedHotFp);
        if (!hotFp) warmHotCacheMediaSoon(fp, id, st, 0);
        if (requestedId !== id && !requestedHotFp) warmHotCacheMediaSoon(fp, requestedId, st, 0);
        const isHit = Boolean(hotFp && requestedHotFp);
        return new NextResponse(null, {
          status: isHit ? 204 : 202,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            "x-sv-media-prewarm": isHit ? "hit" : "queued",
          },
        });
      }
      return new NextResponse(null, {
        status: 204,
        headers: { "Cache-Control": "private, no-store, max-age=0", "x-sv-media-prewarm": "skipped" },
      });
    }

    if (isHead) {
      const isPreview = wantsPoster || wantsContactSheet;
      const accel = accelRedirectForAbs(fp);
      return new NextResponse(null, {
        status: 200,
        headers: {
          ...(accel && !isPreview ? { "X-Accel-Redirect": accel } : {}),
          "Content-Type": isPreview ? "image/jpeg" : type,
          ...(!isPreview ? { "Content-Length": String(st.size), "Accept-Ranges": "bytes" } : {}),
          "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
          "x-sv-media-head": isPreview ? "source-exists-preview-skipped" : "source-exists",
        },
      });
    }

    if (wantsPoster && isVideoType(type)) {
      const sidecar = await resolvePreviewSidecar([requestedId, id], ["poster", "thumb"], {
        includeVault: REMOTE_POSTER_SIDECARS_ENABLED,
      }).catch(() => null);
      const sidecarResponse = sidecar ? await serveImageFile(sidecar.fp, sidecar.type, sidecar.st, vipProtected).catch(() => null) : null;
      if (sidecarResponse) return sidecarResponse;

      const cdnPoster = vipProtected ? "" : (await cdnUrlForRequest(req, requestedId, true).catch(() => "")) ||
        (id !== requestedId ? await cdnUrlForRequest(req, id, true).catch(() => "") : "");
      if (cdnPoster && await cdnPosterUrlLooksUsable(cdnPoster).catch(() => false)) {
        return NextResponse.redirect(cdnPoster, {
          status: 302,
          headers: {
            "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
            "x-sv-media-origin": "cdn-poster-map",
          },
        });
      }
      if (cdnPoster) queueMissingPosterRepair(id);

      const poster = await buildVideoPoster({
        srcAbs: fp,
        mediaId: id,
        mediaStatSize: statNumber(st.size),
        mediaStatMtimeMs: statNumber(st.mtimeMs),
      }).catch(() => null);

      if (!poster) {
        queueMissingPosterRepair(id);
        return previewPlaceholderResponse(true);
      }

      const posterSt = await fsp.stat(poster).catch(() => null);
      if (!posterSt?.isFile()) {
        queueMissingPosterRepair(id);
        return previewPlaceholderResponse(true);
      }

      return (await serveImageFile(poster, "image/jpeg", posterSt, vipProtected)) || previewPlaceholderResponse(true);
    }

    if (wantsPoster && isImageType(type)) {
      // Helper-generated, bounded thumbnails avoid sending multi-megabyte
      // originals to every category card. Keep the existing cached builder as
      // a fallback for deployments that allow serve-time preview generation.
      const sidecar = await resolvePreviewSidecar([requestedId, id], ["thumb", "poster"], {
        includeVault: REMOTE_POSTER_SIDECARS_ENABLED,
      }).catch(() => null);
      const sidecarResponse = sidecar ? await serveImageFile(sidecar.fp, sidecar.type, sidecar.st, vipProtected).catch(() => null) : null;
      if (sidecarResponse) return sidecarResponse;
      const poster = await buildImagePoster({
        srcAbs: fp,
        mediaId: id,
        mediaStatSize: statNumber(st.size),
        mediaStatMtimeMs: statNumber(st.mtimeMs),
      }).catch(() => null);

      if (!poster) {
        return NextResponse.json({ ok: false, error: "POSTER_NOT_FOUND" }, { status: 404 });
      }

      const posterSt = await fsp.stat(poster).catch(() => null);
      if (!posterSt?.isFile()) {
        return NextResponse.json({ ok: false, error: "POSTER_NOT_FOUND" }, { status: 404 });
      }

      const accel = accelRedirectForAbs(poster);
      if (accel) {
        return new NextResponse(null, {
          status: 200,
          headers: {
            "X-Accel-Redirect": accel,
            "Content-Type": "image/jpeg",
            "Content-Length": String(posterSt.size),
            "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
          },
        });
      }

      const stream = createReadStream(poster);
      return new NextResponse(nodeStreamToWeb(stream), {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": String(posterSt.size),
          "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
        },
      });
    }

    if (wantsContactSheet && isVideoType(type) && !range) {
      const sheet = await buildVideoContactSheet({
        srcAbs: fp,
        mediaId: id,
        mediaStatSize: statNumber(st.size),
        mediaStatMtimeMs: statNumber(st.mtimeMs),
      }).catch(() => null);

      if (!sheet) {
        return NextResponse.json({ ok: false, error: "CONTACT_SHEET_NOT_FOUND" }, { status: 404 });
      }

      const sheetSt = await fsp.stat(sheet).catch(() => null);
      if (!sheetSt?.isFile()) {
        return NextResponse.json({ ok: false, error: "CONTACT_SHEET_NOT_FOUND" }, { status: 404 });
      }

      const accel = accelRedirectForAbs(sheet);
      if (accel) {
        return new NextResponse(null, {
          status: 200,
          headers: {
            "X-Accel-Redirect": accel,
            "Content-Type": "image/jpeg",
            "Content-Length": String(sheetSt.size),
            "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
          },
        });
      }

      const stream = createReadStream(sheet);
      return new NextResponse(nodeStreamToWeb(stream), {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": String(sheetSt.size),
          "Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
        },
      });
    }

    // Watermarked image output
    if (wantsWm) {
      const built = await tryBuildWatermarkedImage({
        srcAbs: fp,
        mediaId: id,
        mediaStatSize: statNumber(st.size),
        mediaStatMtimeMs: statNumber(st.mtimeMs),
        frame916,
      }).catch(() => null);

      if (built?.outAbs) {
        const outSt = await fsp.stat(built.outAbs).catch(() => null);
        if (outSt?.isFile()) {
          const outType = built.outExt === "png" ? "image/png" : built.outExt === "webp" ? "image/webp" : "image/jpeg";
          const stream = createReadStream(built.outAbs);
          // IMPORTANT: watermark depends on profile settings -> DO NOT CACHE
          return new NextResponse(nodeStreamToWeb(stream), {
            status: 200,
            headers: {
              "Content-Type": outType,
              "Content-Length": String(outSt.size),
              "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate",
              Pragma: "no-cache",
              Expires: "0",
            },
          });
        }
      }
    }

    // Original behaviour (also handles range for video/audio)
    // Video playback asks for byte ranges first. Warm the local hot cache in the
    // background there too, but never wait for a full remote media copy.
    const hotFp = !wantsWm ? await tryHotCacheMedia(fp, id, st, { warm: !range }).catch(() => null) : null;
    const requestedHotFp = !wantsWm && requestedId !== id
      ? await tryHotCacheMedia(fp, requestedId, st, { warm: !range }).catch(() => null)
      : null;
    if (hotFp) rememberResolvedMediaPath(id, hotFp);
    if (requestedHotFp) rememberResolvedMediaPath(requestedId, requestedHotFp);
    if (range && !hotFp && !wantsWm) warmHotCacheMediaSoon(fp, id, st);
    if (range && requestedId !== id && !requestedHotFp && !wantsWm) warmHotCacheMediaSoon(fp, requestedId, st);
    const serveFp = requestedHotFp || hotFp || fp;
    const serveSt = await fsp.stat(serveFp).catch(() => null);
    if (!serveSt?.isFile()) return NextResponse.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });

    // Images can gain a watermark after background processing or settings changes.
    // Do not let an accelerated, immutable original hide that newer result.
    const originalCacheControl = wantsWm ? "private, no-store, max-age=0" : PUBLIC_MEDIA_CACHE_CONTROL;
    const accel = wantsWm ? null : accelRedirectForAbs(serveFp);
    if (accel) {
      return new NextResponse(null, {
        status: 200,
        headers: {
          "X-Accel-Redirect": accel,
          "Content-Type": type,
          "Content-Length": String(serveSt.size),
          "Cache-Control": originalCacheControl,
          "Accept-Ranges": "bytes",
        },
      });
    }

    if (range) {
      const m = range.match(/bytes=(\d*)-(\d*)/);
      if (!m) return new NextResponse(null, { status: 416 });

      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : Math.max(0, serveSt.size - 1);

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= serveSt.size) {
        return new NextResponse(null, { status: 416 });
      }

      const stream = createReadStream(serveFp, { start, end });
      return new NextResponse(nodeStreamToWeb(stream), {
        status: 206,
        headers: {
          "Content-Type": type,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${serveSt.size}`,
          "Content-Length": String(end - start + 1),
          "Cache-Control": originalCacheControl,
        },
      });
    }

    const stream = createReadStream(serveFp);
    return new NextResponse(nodeStreamToWeb(stream), {
      status: 200,
      headers: {
        "Content-Type": type,
        "Content-Length": String(serveSt.size),
        "Cache-Control": originalCacheControl,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: `SERVER_ERROR:${String(e?.message || e)}` }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const requestedId=safeId(new URL(req.url).searchParams.get('id'));
  if(requestedId&&deletionMediaHidden(requestedId))return NextResponse.json({ok:false,error:'NOT_FOUND'},{status:404,headers:{'Cache-Control':'private, no-store'}});
  const response = await serveMedia(req);
  const id = safeId(new URL(req.url).searchParams.get("id"));
  const vip = id ? await isVipMediaRequest(id).catch(() => true) : false;
  if (vip) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("Vary", "Cookie, Authorization, x-agent-key");
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return response;
}

export async function HEAD(req: NextRequest) {
  return GET(req);
}
