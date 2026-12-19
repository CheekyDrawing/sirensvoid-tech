if (process.env.SV_RESTORE_ARCHIVED_RUNTIME !== "1") throw new Error("ARCHIVED_RUNTIME_DISABLED: read the archive README before restoring this integration.");
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { PrismaClient } from "./web/node_modules/@prisma/client/default.js";

const prisma = new PrismaClient();
const sessionAccessCache = new Map();

function appEnvSecret(name) {
  if (String(process.env[name] || "").trim()) return String(process.env[name]).trim();
  for (const file of ["/var/www/sirensvoid/web/.env.local", "/var/www/sirensvoid/web/.env"]) {
    try {
      const line = fs.readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((entry) => entry.trim().startsWith(`${name}=`));
      if (!line) continue;
      let value = line.slice(line.indexOf("=") + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (value && !/[\x00-\x20\x7f]/.test(value)) return value;
    } catch {}
  }
  return "";
}

const PORT = Number(process.env.SV_MEDIA_SERVER_PORT || 3100);
const HOST = String(process.env.SV_MEDIA_SERVER_HOST || "127.0.0.1").trim() || "127.0.0.1";
const MEDIA_SIGN_SECRET = process.env.MEDIA_SIGN_SECRET || "";
const ASTRA_BRIDGE_TOKEN = appEnvSecret("ASTRA_BRIDGE_TOKEN");
const AGE_COOKIE_SECRET = String(process.env.SV_AGE_COOKIE_SECRET || process.env.SV_AGE_SECRET || process.env.SESSION_SECRET || process.env.NEXTAUTH_SECRET || "").trim();
const AGE_STRICT_COUNTRIES = new Set(String(process.env.SV_AGE_STRICT_COUNTRIES || "GB,FR").split(/[,\s]+/).map((v) => v.trim().toUpperCase()).filter(Boolean));
const AGE_STRICT_REGIONS = new Set(String(process.env.SV_AGE_STRICT_REGIONS || "").split(/[,\s]+/).map((v) => v.trim().toUpperCase()).filter(Boolean));
const AGE_STRICT_ALL = String(process.env.SV_AGE_STRICT_ALL || "").trim() === "1";
const HOT_MEDIA_CACHE_ROOT = path.resolve(process.env.SV_HOT_MEDIA_CACHE_ROOT || "/var/cache/sirensvoid-hot-media");
const HOT_MEDIA_MAX_BYTES = Math.max(1, Number(process.env.SV_HOT_MEDIA_MAX_FILE_MB || 256)) * 1024 * 1024;
const HOT_MEDIA_MAX_TOTAL_BYTES = Math.max(64, Number(process.env.SV_HOT_MEDIA_MAX_TOTAL_MB || 768)) * 1024 * 1024;
const HOT_MEDIA_PRUNE_INTERVAL_MS = Math.max(60000, Number(process.env.SV_HOT_MEDIA_PRUNE_INTERVAL_MS || 300000));
const HOT_MEDIA_RANGE_WARM_DELAY_MS = Math.max(0, Number(process.env.SV_HOT_MEDIA_RANGE_WARM_DELAY_MS || 1500));
const SITE_MEDIA_ROOT = path.resolve(process.env.MEDIA_ROOT || "/mnt/svbox/sirensvoid/web/storage/media");
const UPLOAD_MEDIA_ROOT = path.resolve(path.join(process.env.UPLOADS_DIR || "/var/www/sirensvoid/uploads", "media"));
const VAULT_MEDIA_ROOT = path.resolve(process.env.SV_VAULT_MEDIA_DIR || "/mnt/svbox/sirensvoid/web/storage/vault-media");
const VAULT_INDEX = process.env.SV_VAULT_INDEX || "/var/www/sirensvoid/web/storage/sirens-vault/index.json";
const VAULT_PUBLIC_INDEX = process.env.SV_VAULT_PUBLIC_INDEX || "/var/www/sirensvoid/web/storage/sirens-vault/public-index.json";
const VAULT_DIRECT_INDEX = process.env.SV_VAULT_DIRECT_INDEX || "/var/www/sirensvoid/web/storage/sirens-vault/direct-index.json";
const VAULT_INTERACTIONS = process.env.SV_VAULT_INTERACTIONS || "/var/www/sirensvoid/web/storage/sirens-vault/interactions.json";
const VAULT_MEDIA_AUDIT = process.env.SV_VAULT_MEDIA_AUDIT || "/var/www/sirensvoid/web/storage/sirens-vault/health/media-audit-latest.json";
const CDN_MAP = process.env.SV_CDN_MAP_PATH || "/var/www/sirensvoid/web/storage/sirens-vault/cdn-map.json";
const CDN_DISABLED_FLAG = process.env.SV_CDN_DISABLED_FLAG || "/var/www/sirensvoid/web/storage/sirens-vault/cdn-disabled.flag";
const ROOTS = [
  [SITE_MEDIA_ROOT, "/__sv_media_internal/"],
  [VAULT_MEDIA_ROOT, "/__sv_vault_media_internal/"],
  [UPLOAD_MEDIA_ROOT, "/__sv_upload_media_internal/"],
  ["/var/www/sirensvoid/web/storage/media", ""],
  [HOT_MEDIA_CACHE_ROOT, "/__sv_hot_media_internal/"],
].map(([root, accel]) => [path.resolve(root), accel]);
const POSTER_CACHE = path.join(VAULT_MEDIA_ROOT, "_poster_cache");
const CONTACT_SHEET_CACHE = path.join(VAULT_MEDIA_ROOT, "_contact_sheet_cache");
const POSTER_BUILD_MAX_BYTES = Math.max(16, Number(process.env.SV_MEDIA_HELPER_POSTER_BUILD_MAX_MB || 512)) * 1024 * 1024;
const JSON_CACHE_TTL_MS = Number(process.env.SV_MEDIA_JSON_CACHE_TTL_MS || 60000);
const VAULT_RESPONSE_CACHE_TTL_MS = Number(process.env.SV_VAULT_RESPONSE_CACHE_TTL_MS || 30000);
const VAULT_RESPONSE_CACHE_CONTROL = process.env.SV_VAULT_RESPONSE_CACHE_CONTROL || "public, max-age=10, s-maxage=30, stale-while-revalidate=120";
const jsonCache = new Map();
const jsonRefreshInFlight = new Set();
const vaultResponseCache = new Map();
const negativeMediaCache = new Map();
let contactSheetEntryCache = { expiresAt: 0, names: [] };
let repairHiddenCache = { expiresAt: 0, ids: new Set() };
let hotCacheLastPrune = 0;
let hotCachePruneInFlight = false;

function mergeDirectVaultItems(items, directItems, repairHiddenIds) {
  if (!Array.isArray(directItems) || directItems.length === 0) return items;
  const map = new Map((items || []).map((item) => [String(item?.id || ""), item]));
  for (const item of directItems) {
    const id = String(item?.id || "").trim();
    if (!id || repairHiddenIds.has(id)) continue;
    if (String(item?.state || "ACTIVE").toUpperCase() !== "ACTIVE") continue;
    const existing = map.get(id) || {};
    map.set(id, {
      ...existing,
      ...item,
      state: item?.state || existing?.state || "ACTIVE",
      reviewState: item?.reviewState || existing?.reviewState || "NEW",
      categories: Array.from(new Set([
        ...(Array.isArray(existing?.categories) ? existing.categories : []),
        ...(Array.isArray(item?.categories) ? item.categories : []),
        "newmedia",
      ])),
      tags: Array.from(new Set([
        ...(Array.isArray(existing?.tags) ? existing.tags : []),
        ...(Array.isArray(item?.tags) ? item.tags : []),
        "newmedia",
      ])),
    });
  }
  return Array.from(map.values());
}

const CDN_BYPASS_COUNTRIES = new Set(String(process.env.SV_MEDIA_CDN_BYPASS_COUNTRIES || "AD,AL,AT,BA,BE,BG,BY,CH,CY,CZ,DE,DK,EE,ES,FI,FR,GB,GG,GI,GR,HR,HU,IE,IM,IS,IT,JE,LI,LT,LU,LV,MC,MD,ME,MK,MT,NL,NO,PL,PT,RO,RS,SE,SI,SK,SM,UA,VA,XK").split(/[\s,|]+/).map((v) => v.trim().toUpperCase()).filter(Boolean));

function envEnabled(name, fallback) {
  const raw = String(process.env[name] || "").trim().toLowerCase();
  if (!raw) return fallback;
  return !["0", "false", "off", "no"].includes(raw);
}

function cleanCountry(raw) {
  const next = String(raw || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(next) ? next : "";
}

function requestCountryCode(req) {
  const h = req.headers || {};
  for (const name of ["cdn-requestcountrycode", "cf-ipcountry", "x-vercel-ip-country", "cloudfront-viewer-country", "x-country-code", "x-country", "x-geo-country", "x-appengine-country", "x-forwarded-country"]) {
    const code = cleanCountry(h[name]);
    if (code) return code;
  }
  const language = String(h["accept-language"] || "").toLowerCase();
  const localeCountry = language.match(/(?:^|[,;\s])[a-z]{2,3}-([a-z]{2})(?:[,;\s]|$)/i)?.[1]?.toUpperCase() || "";
  return cleanCountry(localeCountry);
}

function requestRegionCode(req) {
  const h = req.headers || {};
  for (const name of ["x-vercel-ip-country-region", "cf-region-code", "cloudfront-viewer-country-region", "x-country-region", "x-region-code"]) {
    const next = String(h[name] || "").trim().toUpperCase();
    if (/^[A-Z0-9-]{1,12}$/.test(next)) return next;
  }
  return "";
}

function requestCookies(req) {
  const out = new Map();
  for (const part of String(req.headers?.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    try { out.set(part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())); } catch {}
  }
  return out;
}

function hasVerifiedAgeCookie(value) {
  const [rawExpiry, signature] = String(value || "").split(".", 2);
  const expires = Number(rawExpiry);
  if (!AGE_COOKIE_SECRET || !Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature || "")) return false;
  const expected = crypto.createHmac("sha256", AGE_COOKIE_SECRET).update(`verified-age:${expires}`).digest("hex");
  try { return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)); } catch { return false; }
}

async function requestHasAdultMediaAccess(req) {
  const cookies = requestCookies(req);
  const token = ["session", "sv_session", "__Host-session", "__Host-sv_session", "__Secure-session", "__Secure-sv_session"]
    .map((name) => String(cookies.get(name) || ""))
    .find((value) => value.length >= 20) || "";
  if (!token) return false;
  const now = Date.now();
  const cached = sessionAccessCache.get(token);
  if (cached && cached.checkedUntil > now) return cached.allowed;
  const row = await prisma.session.findUnique({ where: { token }, select: { expiresAt: true } }).catch(() => null);
  const allowed = Boolean(row?.expiresAt && new Date(row.expiresAt).getTime() > now);
  sessionAccessCache.set(token, { allowed, checkedUntil: now + 30000 });
  if (sessionAccessCache.size > 5000) {
    for (const [key, value] of sessionAccessCache) if (value.checkedUntil <= now) sessionAccessCache.delete(key);
  }
  return allowed;
}

function isAuthorizedAstraMediaProbe(req, url) {
  const isHeadProbe = req.method === "HEAD";
  const isPrewarmRequest = req.method === "GET"
    && String(req.headers?.["x-sv-prewarm"] || "") === "1"
    && url?.searchParams?.get("prewarm") === "1";
  if ((!isHeadProbe && !isPrewarmRequest) || !ASTRA_BRIDGE_TOKEN) return false;
  const authorization = String(req.headers?.authorization || "").trim();
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const supplied = bearer || String(req.headers?.["x-astra-token"] || req.headers?.["x-agent-key"] || "").trim();
  const left = Buffer.from(supplied);
  const right = Buffer.from(ASTRA_BRIDGE_TOKEN);
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function denyUnverifiedMedia(res, wantsPoster) {
  const headers = {
    "cache-control": "private, no-store, max-age=0",
    "x-robots-tag": "noindex, nofollow, noarchive, noimageindex",
    "vary": "Cookie, CF-IPCountry, X-Country-Code",
  };
  if (wantsPoster) {
    const body = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="100%" height="100%" fill="#090511"/><text x="50%" y="48%" text-anchor="middle" fill="white" font-family="Arial" font-size="36" font-weight="700">AGE VERIFICATION REQUIRED</text><text x="50%" y="58%" text-anchor="middle" fill="#ccc" font-family="Arial" font-size="22">Open SirensVoid to verify you are 18+</text></svg>`);
    res.writeHead(403, { ...headers, "content-type": "image/svg+xml; charset=utf-8", "content-length": String(body.length) });
    res.end(body);
    return;
  }
  const body = JSON.stringify({ ok: false, error: "AGE_ASSURANCE_REQUIRED", ageGate: "/age-gate" });
  res.writeHead(451, { ...headers, "content-type": "application/json; charset=utf-8", "content-length": String(Buffer.byteLength(body)) });
  res.end(body);
}

function shouldBypassCdn(req) {
  if (!envEnabled("SV_MEDIA_CDN_EU_BYPASS", true)) return false;
  const country = requestCountryCode(req);
  if (country) return CDN_BYPASS_COUNTRIES.has(country);
  return envEnabled("SV_MEDIA_CDN_BYPASS_UNKNOWN", true);
}

function shouldUseCdn(req) {
  // Public CDN objects cannot independently verify the age cookie. Keep adult
  // bytes behind this enforcement service until a token-validating private CDN
  // origin is deployed.
  return false;
  if (String(process.env.SV_MEDIA_CDN_REDIRECTS_DISABLED || "").trim() === "1") return false;
  if (String(process.env.SV_CDN_DISABLED || "").trim() === "1") return false;
  if (String(process.env.SV_USE_MEDIA_CDN || "").trim() === "0") return false;
  const enabled = String(process.env.SV_USE_MEDIA_CDN || process.env.SV_MEDIA_CDN_ENABLED || process.env.SV_MEDIA_CDN_REDIRECTS_ENABLED || "").trim().toLowerCase();
  if (enabled && !["1", "true", "yes", "on"].includes(enabled)) return false;
  try {
    const url = new URL(req?.url || "/", "http://media.local");
    if (url.searchParams.get("cdn") === "0") return false;
  } catch {}
  return !shouldBypassCdn(req);
}

function cdnPolicyCacheKey(req) {
  const country = requestCountryCode(req) || "unknown";
  return `${country}:${shouldBypassCdn(req) ? "origin" : "cdn"}`;
}

function safeId(raw) {
  const id = String(raw || "").trim();
  if (!id || id.length > 260 || id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) return "";
  if (/[\x00-\x1f\x7f]/.test(id)) return "";
  if (id !== path.basename(id)) return "";
  return id;
}

function safeLooseId(raw) {
  const id = String(raw || "").trim();
  if (!id || id.length > 260 || id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) return "";
  return id;
}

function typeFor(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".m4v") return "video/mp4";
  if (ext === ".m3u8") return "application/vnd.apple.mpegurl";
  if (ext === ".ts") return "video/mp2t";
  return "application/octet-stream";
}

function clampInt(input, low, high, fallback) {
  const value = Number(input);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(low, Math.min(high, Math.floor(value)));
}

function isVideo(id, mime) {
  return String(mime || "").toLowerCase().startsWith("video/") || /\.(mp4|webm|mov|m4v|m3u8|ts)$/i.test(String(id || ""));
}

function supportSecret() {
  return String(process.env.SIRENSVOID_SUPPORT_SHARED_SECRET || "").trim();
}

function isAuthorizedTranscodeSource(url) {
  const expected = supportSecret();
  if (!expected || url.searchParams.get("transcode_source") !== "1") return false;
  if (String(url.searchParams.get("token") || "") === expected) return true;
  const id = safeId(url.searchParams.get("id"));
  const expires = Number(url.searchParams.get("transcode_exp") || "0");
  const signature = String(url.searchParams.get("transcode_sig") || "");
  if (!id || !Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const wanted = crypto.createHmac("sha256", expected).update(`transcode:${id}.${expires}`).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(wanted));
  } catch {
    return false;
  }
}

function verifyMediaSig(mediaId, expires, sig) {
  if (!MEDIA_SIGN_SECRET) return false;
  if (!Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  if (!sig || !/^[a-f0-9]{64}$/i.test(String(sig))) return false;
  const expected = crypto.createHmac("sha256", MEDIA_SIGN_SECRET).update(`${mediaId}.${expires}`).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected));
  } catch {
    return false;
  }
}

function isGeneratedUploadOriginal(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|webm|mov|m4v)$/i.test(String(id || ""));
}

function serveTimePosterBuildsEnabled() {
  return envEnabled("SV_MEDIA_HELPER_POSTER_BUILDS", false);
}

function sendPosterPlaceholder(res) {
  const body = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#09090f"/><stop offset=".56" stop-color="#181126"/><stop offset="1" stop-color="#071d22"/></linearGradient><radialGradient id="r" cx=".72" cy=".18" r=".74"><stop stop-color="#22d3ee" stop-opacity=".22"/><stop offset=".58" stop-color="#ec4899" stop-opacity=".14"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs><rect width="960" height="540" fill="url(#g)"/><rect width="960" height="540" fill="url(#r)"/><circle cx="480" cy="270" r="78" fill="rgba(255,255,255,.12)" stroke="rgba(255,255,255,.34)" stroke-width="3"/><path d="M458 226v88l76-44z" fill="rgba(255,255,255,.88)"/><text x="480" y="392" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="34" font-weight="900" fill="rgba(255,255,255,.78)">SirensVoid</text></svg>`);
  res.writeHead(200, {
    "content-type": "image/svg+xml; charset=utf-8",
    "content-length": String(body.length),
    // A placeholder is temporary repair state. Never let it outlive the
    // thumbnail that the bounded repair worker creates a few minutes later.
    "cache-control": "private, no-store, max-age=0",
    "x-content-type-options": "nosniff",
    "x-sv-media-preview": "placeholder",
  });
  res.end(body);
}

async function findBrowserPlayback(id) {
  const safe = safeId(id);
  if (!safe || !isVideo(safe) || /-playback\.mp4$/i.test(safe) || /\.(m3u8|ts)$/i.test(safe)) return null;
  const playbackId = safe.replace(/\.[^.]+$/i, "-playback.mp4");
  return await findFile(playbackId);
}

function posterSourceIds(rawId) {
  const id = safeId(rawId);
  if (!id) return [];
  const ids = new Set([id]);
  const hlsBase = id.replace(/-hls-(?:master|[0-9a-z_-]+)\.m3u8$/i, "");
  if (hlsBase && hlsBase !== id) {
    ids.add(`${hlsBase}.mp4`);
    ids.add(`${hlsBase}.webm`);
    ids.add(`${hlsBase}.mov`);
    ids.add(`${hlsBase}.m4v`);
    ids.add(hlsBase);
  }
  const tsBase = id.replace(/-hls-[0-9a-z_-]+-\d+\.ts$/i, "");
  if (tsBase && tsBase !== id) ids.add(`${tsBase}.mp4`);
  return Array.from(ids);
}

function negativeCacheKey(kind, id) {
  return `${kind}:${id}`;
}

function negativeCached(kind, id) {
  const key = negativeCacheKey(kind, id);
  const until = Number(negativeMediaCache.get(key) || 0);
  if (until > Date.now()) return true;
  negativeMediaCache.delete(key);
  return false;
}

function rememberNegative(kind, id, ttlMs = 120000) {
  if (!id) return;
  negativeMediaCache.set(negativeCacheKey(kind, id), Date.now() + ttlMs);
  if (negativeMediaCache.size > 5000) {
    const now = Date.now();
    for (const [key, until] of negativeMediaCache) {
      if (until <= now || negativeMediaCache.size > 4000) negativeMediaCache.delete(key);
    }
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function readJsonCached(file, fallback) {
  const now = Date.now();
  const cached = jsonCache.get(file);
  if (cached && cached.expiresAt > now) return cached.value;
  if (cached?.value) {
    if (!jsonRefreshInFlight.has(file)) {
      jsonRefreshInFlight.add(file);
      (async () => {
        try {
          const stat = await fsp.stat(file);
          const value = JSON.parse(await fsp.readFile(file, "utf8"));
          jsonCache.set(file, { value, size: stat.size, mtimeMs: stat.mtimeMs, expiresAt: Date.now() + JSON_CACHE_TTL_MS });
        } catch {
          jsonCache.set(file, { ...cached, expiresAt: Date.now() + Math.min(JSON_CACHE_TTL_MS, 15000) });
        } finally {
          jsonRefreshInFlight.delete(file);
        }
      })();
    }
    return cached.value;
  }
  try {
    const stat = await fsp.stat(file);
    if (cached && cached.expiresAt > now && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return cached.value;
    }
    const value = JSON.parse(await fsp.readFile(file, "utf8"));
    jsonCache.set(file, { value, size: stat.size, mtimeMs: stat.mtimeMs, expiresAt: now + JSON_CACHE_TTL_MS });
    return value;
  } catch {
    if (cached?.value) return cached.value;
    return fallback;
  }
}

function repairAuditId(raw) {
  const value = typeof raw === "string"
    ? raw
    : String(raw?.id || raw?.mediaId || raw?.itemId || raw?.filename || raw?.file || raw?.path || raw?.sourcePath || "");
  const clean = path.basename(String(value || "").trim());
  if (!clean || clean.includes("..") || clean.includes("/") || clean.includes("\\") || clean.includes("\0")) return "";
  return clean;
}

function addRepairHiddenId(ids, raw) {
  const id = repairAuditId(raw);
  if (!id) return;
  ids.add(id);
  const base = id.replace(/-hls-master\.m3u8$/i, "").replace(/-(thumb|poster)\.(jpg|jpeg|png|webp)$/i, "");
  if (base && base !== id) {
    ids.add(base);
    for (const ext of [".mp4", ".webm", ".mov", ".m4v"]) ids.add(`${base}${ext}`);
  }
}

async function readRepairHiddenIds() {
  const now = Date.now();
  if (repairHiddenCache.expiresAt > now) return repairHiddenCache.ids;
  const ids = new Set();
  const audit = await readJson(VAULT_MEDIA_AUDIT, null);
  const samples = audit?.samples && typeof audit.samples === "object" ? audit.samples : {};
  for (const key of ["missingSource", "missingPoster", "missingHls", "failedHls", "failedPoster"]) {
    const rows = Array.isArray(samples?.[key]) ? samples[key] : [];
    for (const row of rows) addRepairHiddenId(ids, row);
  }
  repairHiddenCache = { expiresAt: now + 60000, ids };
  return ids;
}


async function cdnRedirectsDisabled() {
  if (String(process.env.SV_MEDIA_CDN_REDIRECTS_DISABLED || "").trim() === "1") return true;
  try { await fsp.stat(CDN_DISABLED_FLAG); return true; } catch { return false; }
}

async function cdnEntryFor(req, id) {
  if (!shouldUseCdn(req)) return null;
  if (await cdnRedirectsDisabled()) return null;
  const safe = safeId(id);
  if (!safe) return null;
  const map = await readJsonCached(CDN_MAP, { items: {} });
  const lookup = map?.items && typeof map.items === "object" ? map.items : map;
  const entry = lookup?.[safe];
  return entry?.url ? entry : null;
}

async function cdnUrlForRequest(req, id, wantsPoster) {
  const safe = safeId(id);
  if (!safe) return "";
  if (wantsPoster) {
    const base = safe.replace(/\.[^.]+$/g, "");
    for (const next of [`${base}-thumb.jpg`, `${base}-poster.jpg`]) {
      const entry = await cdnEntryFor(req, next);
      if (entry?.url) return String(entry.url);
    }
    return "";
  }
  const entry = await cdnEntryFor(req, safe);
  return entry?.url ? String(entry.url) : "";
}

function derivedUrl(id, suffix) {
  const base = String(id || "").replace(/\.[^.]+$/g, "");
  return base ? `/api/media/file?id=${encodeURIComponent(`${base}${suffix}`)}` : null;
}

function cdnUrlFromMapObject(cdnMap, id) {
  const safe = safeId(id);
  if (!safe) return "";
  const lookup = cdnMap?.items && typeof cdnMap.items === "object" ? cdnMap.items : cdnMap;
  return String(lookup?.[safe]?.url || "").trim();
}

function cdnDerivedFromMapObject(cdnMap, id, suffixes) {
  const base = String(id || "").replace(/\.[^.]+$/g, "");
  for (const suffix of suffixes) {
    const next = cdnUrlFromMapObject(cdnMap, `${base}${suffix}`);
    if (next) return next;
  }
  return "";
}

function newestSortStamp(item) {
  const ts = new Date(String(item?.createdAt || 0)).getTime();
  if (!Number.isFinite(ts)) return 0;
  const source = String(item?.source || "").toLowerCase();
  const ageMs = Date.now() - ts;
  const recentManualImport = source.startsWith("vault-link-import") && ageMs >= 0 && ageMs <= 2 * 60 * 60 * 1000;
  return recentManualImport ? ts + 3 * 60 * 60 * 1000 : ts;
}

function newestCompare(a, b) {
  return (newestSortStamp(b) - newestSortStamp(a)) || String(b?.createdAt || "").localeCompare(String(a?.createdAt || ""));
}

function looksSourceSpam(raw) {
  return /(only\s*fans|onlyfans|fansly|of\s*mega\s*links?|ofmegalinks?|mlhubof|mega|meaga|leak|leaks|leaked|leakz|telegram|t\.me|\btg\b|onlyshare|plugleak|gigafans|ofmdguide|joinus|visit\s+onlyshare)/i.test(String(raw || ""));
}

function cleanPublicTag(raw) {
  const tag = String(raw || "").trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_]+/g, "").slice(0, 32);
  if (!tag) return "";
  if (looksSourceSpam(tag)) return "";
  if (/(only|fans|ofmega|ofmegalinks|mlhubof|mega|meaga|leak|telegram|tme|tg|joinus|visit|more|source|ofdrop|ofleak|onlyshare|plugleak|gigafans|fansly|ofmdguide)/i.test(tag)) return "";
  if (/^\d+$/.test(tag) || /^\d{4}$/.test(tag)) return "";
  return tag;
}

function cleanPublicTags(list, id, mime) {
  const out = [];
  const seen = new Set();
  for (const raw of ["sirensvault", "vault", "vaultfeed", isVideo(id, mime) ? "videos" : "images", ...(Array.isArray(list) ? list : [])]) {
    const tag = cleanPublicTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function vaultItemToApi(item, cdnMap = {}, useCdn = true) {
  const id = String(item?.id || "");
  const mime = String(item?.mime || "");
  const video = isVideo(id, mime);
  const sourceSpam = looksSourceSpam([id, item?.filename, item?.title, item?.caption, ...(Array.isArray(item?.tags) ? item.tags : []), ...(Array.isArray(item?.links) ? item.links : [])].filter(Boolean).join(" "));
  const cdnUrl = useCdn ? (item?.cdnUrl || cdnUrlFromMapObject(cdnMap, id)) : "";
  const hlsManifestUrl = (useCdn ? (item?.cdnHlsManifestUrl || cdnDerivedFromMapObject(cdnMap, id, ["-hls-master.m3u8"])) : "") || (video ? derivedUrl(id, "-hls-master.m3u8") : null);
  const mappedPosterUrl = useCdn ? (item?.cdnPosterUrl || item?.cdnThumbUrl || cdnDerivedFromMapObject(cdnMap, id, ["-thumb.jpg", "-poster.jpg"])) : "";
  const posterUrl = video ? derivedUrl(id, "-thumb.jpg") : mappedPosterUrl || null;
  const media = {
    id,
    url: cdnUrl || `/api/media/file?id=${encodeURIComponent(id)}`,
    hlsManifestUrl,
    posterUrl,
    thumbUrl: posterUrl,
    mime,
    type: item?.kind || (video ? "video" : "image"),
  };
  return {
    id,
    href: cdnUrl || item?.url || media.url,
    createdAt: item?.createdAt || "",
    caption: sourceSpam ? "New media in Sirens Vault." : item?.caption || "",
    title: sourceSpam ? "Sirens Vault New Media" : item?.title || item?.caption || "Sirens Vault New Media",
    links: sourceSpam ? [] : Array.isArray(item?.links) ? item.links : [],
    provider: item?.provider || "",
    visionReviewedAt: item?.visionReviewedAt || "",
    visualStyle: item?.visualStyle || "",
    reviewState: item?.reviewState || "APPROVED",
    source: item?.source || "",
    submitterHandle: item?.submitterHandle || "",
    likeCount: 0,
    favoriteCount: 0,
    viewCount: 0,
    commentCount: 0,
    tags: cleanPublicTags(item?.tags, id, mime),
    categories: cleanPublicTags(item?.categories, id, mime).filter((tag) => !["sirensvault", "vault", "vaultfeed", "videos", "images"].includes(tag)),
    mediaCount: 1,
    creator: { handle: "vault", displayName: "Sirens Vault", avatarUrl: "", verified: false },
    lead: media,
    media: [media],
  };
}

async function handleHealth(_req, res) {
  sendJson(res, 200, {
    buildTag: process.env.BUILD_TAG || "media-edge",
    ok: true,
    status: "healthy",
    timestamp: new Date().toISOString(),
    app: { name: "SirensVoid", env: "production" },
    database: { connected: null, users: null, profiles: null, sessions: null },
    system: { locked: false, reason: null },
  }, "public, max-age=15, s-maxage=60, stale-while-revalidate=120");
}

async function handleSirensVault(req, res) {
  const url = new URL(req.url || "/", "http://media.local");
  const cdnAllowed = shouldUseCdn(req);
  const category = String(url.searchParams.get("category") || "all").trim().toLowerCase();
  const sort = String(url.searchParams.get("sort") || "newest").trim().toLowerCase();
  const responseKey = `${cdnPolicyCacheKey(req)}:${url.searchParams.toString()}`;
  const useResponseCache = category !== "newmedia" && sort !== "newmedia";
  const cachedResponse = useResponseCache ? vaultResponseCache.get(responseKey) : null;
  if (cachedResponse && cachedResponse.expiresAt > Date.now()) {
    res.writeHead(200, cachedResponse.headers);
    res.end(cachedResponse.body);
    return;
  }
  const take = clampInt(url.searchParams.get("take") || 72, 12, 180, 72);
  const offset = clampInt(url.searchParams.get("offset") || 0, 0, 5000, 0);
  let index = await readJsonCached(VAULT_PUBLIC_INDEX, { items: [] });
  if (!Array.isArray(index?.items) || index.items.length === 0) {
    index = await readJsonCached(VAULT_INDEX, { items: [] });
  }
  const directIndex = await readJsonCached(VAULT_DIRECT_INDEX, { items: [] });
  const interactions = await readJsonCached(VAULT_INTERACTIONS, {});
  const cdnMap = (!cdnAllowed || await cdnRedirectsDisabled()) ? { items: {} } : await readJsonCached(CDN_MAP, { items: {} });
  const repairHiddenIds = await readRepairHiddenIds();
  const comments = Array.isArray(interactions?.comments) ? interactions.comments : [];
  const commentCounts = new Map();
  for (const comment of comments) {
    if (String(comment?.state || "").toUpperCase() !== "ACTIVE") continue;
    const itemId = String(comment?.itemId || "");
    if (itemId) commentCounts.set(itemId, Number(commentCounts.get(itemId) || 0) + 1);
  }

  const rawItems = mergeDirectVaultItems(
    (Array.isArray(index?.items) ? index.items : [])
      .filter((item) => item?.state === "ACTIVE" && !repairHiddenIds.has(String(item?.id || ""))),
    Array.isArray(directIndex?.items) ? directIndex.items : [],
    repairHiddenIds
  );

  const likeCountFor = (id) => Array.isArray(interactions?.likes?.[id]) ? interactions.likes[id].length : 0;
  const favoriteCountFor = (id) => Array.isArray(interactions?.favorites?.[id]) ? interactions.favorites[id].length : 0;
  const viewCountFor = (id) => Math.max(0, Number(interactions?.views?.[id]?.total || 0));
  const commentCountFor = (id) => Number(commentCounts.get(id) || 0);
  const hydrateVaultItem = (item) => {
    const api = vaultItemToApi(item, cdnMap, cdnAllowed);
    api.likeCount = likeCountFor(api.id);
    api.favoriteCount = favoriteCountFor(api.id);
    api.viewCount = viewCountFor(api.id);
    api.commentCount = commentCountFor(api.id);
    return api;
  };

  const matchesCategory = (item, slug) => {
    const tags = Array.isArray(item?.tags) ? item.tags : [];
    const categories = Array.isArray(item?.categories) ? item.categories : [];
    const mime = String(item?.mime || "");
    if (slug === "all") return true;
    if (slug === "newmedia") return tags.includes("newmedia") || categories.includes("newmedia") || String(item?.reviewState || "").toUpperCase() === "NEW";
    if (slug === "real") return categories.includes("real") || tags.includes("real") || String(item?.visualStyle || "").toLowerCase() === "real";
    if (slug === "3dcartoon") {
      const style = String(item?.visualStyle || "").toLowerCase();
      return categories.includes("3dcartoon") || categories.includes("3d-cartoon") || tags.includes("3dcartoon") || tags.includes("3d") || style === "3dcartoon" || style === "3d-cartoon";
    }
    if (slug === "videos") return isVideo(item?.id, mime);
    if (slug === "images") return mime.toLowerCase().startsWith("image/");
    return categories.includes(slug) || tags.includes(slug);
  };

  const filteredRaw = rawItems.filter((item) => matchesCategory(item, category));
  const sortedRaw = filteredRaw.slice().sort((a, b) => {
    const aId = String(a?.id || "");
    const bId = String(b?.id || "");
    if (sort === "liked") return likeCountFor(bId) - likeCountFor(aId) || newestCompare(a, b);
    if (sort === "saved") return favoriteCountFor(bId) - favoriteCountFor(aId) || newestCompare(a, b);
    if (sort === "watched") return viewCountFor(bId) - viewCountFor(aId) || newestCompare(a, b);
    if (sort === "commented") return commentCountFor(bId) - commentCountFor(aId) || newestCompare(a, b);
    return newestCompare(a, b);
  });
  const items = sortedRaw.slice(offset, offset + take).map(hydrateVaultItem);
  const videoCount = rawItems.filter((item) => isVideo(item?.id, item?.mime)).length;
  const imageCount = rawItems.filter((item) => String(item?.mime || "").toLowerCase().startsWith("image/")).length;
  const newestRail = (category === "all" && sort === "newest" ? sortedRaw : rawItems.slice().sort(newestCompare))
    .slice(0, 6)
    .map((item) => String(item?.id || ""))
    .filter(Boolean);
  const categories = [
    { slug: "all", label: "All", count: rawItems.length, active: category === "all" },
    { slug: "newmedia", label: "New Media", count: rawItems.filter((item) => matchesCategory(item, "newmedia")).length, active: category === "newmedia" },
    { slug: "real", label: "Real", count: rawItems.filter((item) => matchesCategory(item, "real")).length, active: category === "real" },
    { slug: "3dcartoon", label: "3D / Cartoon", count: rawItems.filter((item) => matchesCategory(item, "3dcartoon")).length, active: category === "3dcartoon" },
    { slug: "videos", label: "Videos", count: videoCount, active: category === "videos" },
    { slug: "images", label: "Images", count: imageCount, active: category === "images" },
  ].filter((item) => item.slug === "all" || item.count > 0);

  const payload = {
    ok: true,
    category,
    sort,
    hero: {
      title: "Sirens Vault",
      strap: "The permanent archive for media you want to keep, while the Void still burns fast drops after 24 hours.",
      counts: {
        posts: rawItems.length,
        videos: videoCount,
        images: imageCount,
      },
    },
    rails: {
      newest: newestRail,
      liked: rawItems.slice(0, 6).map((item) => String(item?.id || "")).filter(Boolean),
      commented: rawItems.slice(0, 6).map((item) => String(item?.id || "")).filter(Boolean),
      saved: rawItems.slice(0, 6).map((item) => String(item?.id || "")).filter(Boolean),
      watched: rawItems.slice(0, 6).map((item) => String(item?.id || "")).filter(Boolean),
      trending: rawItems.slice(0, 6).map((item) => String(item?.id || "")).filter(Boolean),
    },
    categories,
    items,
    total: sortedRaw.length,
    offset,
    take,
    hasMore: offset + items.length < sortedRaw.length,
    repairHiddenCount: repairHiddenIds.size,
  };
  const body = Buffer.from(JSON.stringify(payload));
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": VAULT_RESPONSE_CACHE_CONTROL,
  };
  if (useResponseCache) vaultResponseCache.set(responseKey, { body, headers, expiresAt: Date.now() + VAULT_RESPONSE_CACHE_TTL_MS });
  if (vaultResponseCache.size > 100) {
    for (const [key, value] of vaultResponseCache) {
      if (value.expiresAt <= Date.now() || vaultResponseCache.size > 80) vaultResponseCache.delete(key);
    }
  }
  res.writeHead(200, headers);
  res.end(body);
}

async function handleVaultDropsPage(_req, res) {
  let index = await readJsonCached(VAULT_PUBLIC_INDEX, { items: [] });
  if (!Array.isArray(index?.items) || index.items.length === 0) {
    index = await readJsonCached(VAULT_INDEX, { items: [] });
  }
  const repairHiddenIds = await readRepairHiddenIds();
  const items = (Array.isArray(index?.items) ? index.items : []).filter((item) => item?.state === "ACTIVE" && !repairHiddenIds.has(String(item?.id || "")));
  const count = items.length;
  const videos = items.filter((item) => isVideo(item?.id, item?.mime)).length;
  const latest = items
    .slice()
    .sort((a, b) => String(b?.createdAt || "").localeCompare(String(a?.createdAt || "")))
    .slice(0, 24);
  const cards = latest.map((item) => {
    const id = String(item?.id || "");
    const title = String(item?.title || item?.caption || "Sirens Vault drop").replace(/[<>&"]/g, "");
    const href = `/sirens-vault/${encodeURIComponent(id)}`;
    const poster = `/api/media/file?id=${encodeURIComponent(id)}${isVideo(id, item?.mime) ? "&poster=1" : ""}`;
    return `<a class="card" href="${href}"><img src="${poster}" alt="" loading="lazy"><strong>${title}</strong></a>`;
  }).join("");
  const body = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Weekly Sirens Vault Drops</title>
<meta name="description" content="Browse recent Sirens Vault archive drops.">
<style>
body{margin:0;background:#050507;color:white;font-family:Arial,Helvetica,sans-serif}
main{max-width:1120px;margin:0 auto;padding:28px 16px 72px}
a{color:white}.hero{border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:20px;background:rgba(255,255,255,.05)}
h1{margin:8px 0 0;font-size:42px;line-height:1}.stats{display:flex;gap:14px;flex-wrap:wrap;color:rgba(255,255,255,.72);font-weight:900}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:18px}
.card{display:block;text-decoration:none;border:1px solid rgba(255,255,255,.1);border-radius:14px;overflow:hidden;background:rgba(255,255,255,.045)}
.card img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:#000}.card strong{display:block;padding:12px;font-size:14px;line-height:1.25}
</style></head><body><main>
<section class="hero"><div style="letter-spacing:.18em;text-transform:uppercase;color:rgba(255,255,255,.56);font-size:12px;font-weight:900">Sirens Vault archive</div>
<h1>Weekly Vault Drops</h1><p>Recent public Sirens Vault media and archive links.</p>
<div class="stats"><span>${count.toLocaleString("en-GB")} drops</span><span>${videos.toLocaleString("en-GB")} videos</span><a href="/sirens-vault">Open Sirens Vault</a></div></section>
<section class="grid">${cards}</section></main></body></html>`;
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "public, max-age=60, s-maxage=180, stale-while-revalidate=900",
  });
  res.end(body);
}

async function findFile(id) {
  if (negativeCached("file", id)) return null;
  for (const [root, accel] of ROOTS) {
    const full = path.resolve(root, id);
    const rel = path.relative(root, full);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const st = await fsp.stat(full).catch(() => null);
    if (st?.isFile()) return { full, root, accel, stat: st };
  }
  rememberNegative("file", id);
  return null;
}

async function findVaultFile(id) {
  if (negativeCached("vault", id)) return null;
  for (const [root, accel] of ROOTS) {
    if (!root.includes(`${path.sep}vault-media`)) continue;
    const full = path.resolve(root, id);
    const rel = path.relative(root, full);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const st = await fsp.stat(full).catch(() => null);
    if (st?.isFile()) return { full, root, accel, stat: st };
  }
  rememberNegative("vault", id);
  return null;
}

async function findPoster(id) {
  // The thumbnail repair worker writes new previews into the hot cache while
  // these long-lived media workers are running. Always check that cheap local
  // directory before consulting the negative cache, otherwise an earlier miss
  // can keep returning the SVG placeholder after the JPEG already exists.
  for (const sourceId of posterSourceIds(id)) {
    const base = sourceId
      .replace(/-hls-(?:master|[0-9a-z_-]+)\.m3u8$/i, "")
      .replace(/\.[^.]+$/g, "");
    for (const suffix of ["-thumb.jpg", "-poster.jpg", "-thumb.webp", "-poster.webp", "-thumb.png", "-poster.png"]) {
      const full = path.resolve(HOT_MEDIA_CACHE_ROOT, `${base}${suffix}`);
      const rel = path.relative(HOT_MEDIA_CACHE_ROOT, full);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      const stat = await fsp.stat(full).catch(() => null);
      if (stat?.isFile() && stat.size > 0) {
        negativeMediaCache.delete(negativeCacheKey("poster", id));
        negativeMediaCache.delete(negativeCacheKey("file", `${base}${suffix}`));
        return { full, root: HOT_MEDIA_CACHE_ROOT, accel: "/__sv_hot_media_internal/", stat };
      }
    }
  }
  if (negativeCached("poster", id)) return null;
  for (const sourceId of posterSourceIds(id)) {
    const base = sourceId
      .replace(/-hls-(?:master|[0-9a-z_-]+)\.m3u8$/i, "")
      .replace(/\.[^.]+$/g, "");
    for (const suffix of ["-thumb.jpg", "-poster.jpg", "-thumb.webp", "-poster.webp", "-thumb.png", "-poster.png"]) {
      const found = await findFile(`${base}${suffix}`);
      if (found) return found;
    }
  }
  rememberNegative("poster", id);
  return null;
}

function posterCacheName(mediaId, stat) {
  const keyObj = { v: 1, mediaId, size: stat.size, mtimeMs: stat.mtimeMs };
  const hash = crypto.createHash("sha256").update(JSON.stringify(keyObj)).digest("hex").slice(0, 16);
  return `${mediaId.replace(/[^a-zA-Z0-9._-]/g, "_")}_${hash}.jpg`;
}

function execFfmpeg(args, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stderr.on("data", (chunk) => {
      err += String(chunk || "");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error("ffmpeg poster timeout"));
      else if (code === 0) resolve();
      else reject(new Error(err.slice(-2000) || `ffmpeg exited with code ${code}`));
    });
  });
}

async function buildVideoPosterOnDemand(mediaId, source) {
  if (!source?.stat?.isFile?.() || !isVideo(mediaId)) return null;
  const outName = posterCacheName(mediaId, source.stat);
  const outAbs = path.join(POSTER_CACHE, outName);
  const cached = await fsp.stat(outAbs).catch(() => null);
  if (cached?.isFile?.() && cached.size > 0) {
    return { full: outAbs, root: VAULT_MEDIA_ROOT, accel: "/__sv_vault_media_internal/", stat: cached };
  }
  if (!serveTimePosterBuildsEnabled()) return null;
  if (source.stat.size > POSTER_BUILD_MAX_BYTES) return null;

  await fsp.mkdir(POSTER_CACHE, { recursive: true });
  const tmpAbs = `${outAbs}.tmp-${process.pid}-${Date.now()}.jpg`;
  try {
    await execFfmpeg([
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-ss", "00:00:01",
      "-i", source.full,
      "-frames:v", "1",
      "-vf", "scale=min(960\\,iw):-2:force_original_aspect_ratio=decrease",
      "-q:v", "3",
      tmpAbs,
    ]);
    const built = await fsp.stat(tmpAbs).catch(() => null);
    if (!built?.isFile?.() || built.size <= 0) return null;
    await fsp.rename(tmpAbs, outAbs).catch(async () => {
      await fsp.copyFile(tmpAbs, outAbs);
      await fsp.rm(tmpAbs, { force: true }).catch(() => {});
    });
    const outStat = await fsp.stat(outAbs).catch(() => null);
    if (outStat?.isFile?.() && outStat.size > 0) {
      return { full: outAbs, root: VAULT_MEDIA_ROOT, accel: "/__sv_vault_media_internal/", stat: outStat };
    }
  } catch {
  } finally {
    await fsp.rm(tmpAbs, { force: true }).catch(() => {});
  }
  return null;
}

async function findContactSheet(id) {
  const rawId = safeLooseId(id);
  if (!rawId) return null;
  const safeBase = rawId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const now = Date.now();
  if (contactSheetEntryCache.expiresAt <= now) {
    const names = await fsp.readdir(CONTACT_SHEET_CACHE).catch(() => []);
    contactSheetEntryCache = {
      expiresAt: Date.now() + Number(process.env.SV_CONTACT_SHEET_DIR_CACHE_TTL_MS || 60000),
      names: Array.isArray(names) ? names.filter((name) => typeof name === "string" && name.endsWith(".jpg")) : [],
    };
  }
  let best = null;
  for (const name of contactSheetEntryCache.names) {
    if (!name.startsWith(`${safeBase}_sheet_`)) continue;
    const full = path.join(CONTACT_SHEET_CACHE, name);
    const stat = await fsp.stat(full).catch(() => null);
    if (!stat?.isFile() || stat.size <= 0) continue;
    if (!best || stat.mtimeMs > best.stat.mtimeMs) best = { full, root: CONTACT_SHEET_CACHE, accel: "", stat };
  }
  return best;
}

function sendJson(res, status, payload, cacheControl = "no-store") {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": cacheControl,
  });
  res.end(body);
}


function hotCacheCandidates(found, mediaId) {
  const ext = path.extname(found.full).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12) || ".bin";
  const keys = [];
  const stableId = safeId(mediaId) || path.basename(found.full);
  const mediaIdPath = hotMediaIdCachePath(stableId);
  keys.push(
    crypto
      .createHash("sha256")
      .update(JSON.stringify({ v: 1, srcAbs: found.full, mediaId: stableId, size: found.stat.size, mtimeMs: found.stat.mtimeMs }))
      .digest("hex")
      .slice(0, 24)
  );
  keys.push(Buffer.from(String(found.full || "")).toString("base64url").slice(0, 96));
  keys.push(Buffer.from(`${found.full}|${found.stat.size}|${found.stat.mtimeMs}`).toString("base64url").slice(0, 80));
  return Array.from(new Set([
    mediaIdPath,
    ...keys.filter(Boolean).map((key) => path.join(HOT_MEDIA_CACHE_ROOT, `${key}${ext}`)),
  ].filter(Boolean)));
}

function hotMediaIdCachePath(mediaId) {
  const id = safeId(mediaId);
  if (!id) return "";
  const ext = path.extname(id).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12) || ".bin";
  const key = crypto.createHash("sha256").update(id).digest("hex").slice(0, 32);
  return path.join(HOT_MEDIA_CACHE_ROOT, `media-${key}${ext}`);
}

async function hotCacheMatchesMediaKind(full, mediaId) {
  const expectedType = typeFor(mediaId);
  if (!expectedType.startsWith("video/") && !expectedType.startsWith("image/")) return true;

  let handle = null;
  try {
    handle = await fsp.open(full, "r");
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

    if (expectedType.startsWith("video/") && looksImage) return false;
    if (expectedType.startsWith("image/") && isMp4) return false;
    return true;
  } catch {
    return true;
  } finally {
    await handle?.close?.().catch(() => {});
  }
}

async function resolveHotMediaIdCache(mediaId) {
  const full = hotMediaIdCachePath(mediaId);
  const stat = full ? await fsp.stat(full).catch(() => null) : null;
  if (!stat?.isFile?.() || stat.size <= 0) return null;
  if (!(await hotCacheMatchesMediaKind(full, mediaId))) {
    await fsp.rm(full, { force: true }).catch(() => {});
    return null;
  }
  return { full, root: HOT_MEDIA_CACHE_ROOT, accel: "/__sv_hot_media_internal/", stat };
}

async function pruneHotMediaCache() {
  if (!HOT_MEDIA_MAX_TOTAL_BYTES) return;
  const entries = await fsp.readdir(HOT_MEDIA_CACHE_ROOT, { withFileTypes: true }).catch(() => []);
  const files = [];
  let total = 0;
  const now = Date.now();

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    // This directory also holds repaired poster/thumb sidecars and the repair
    // queue/state. Only disposable hashed playback copies belong to this LRU.
    // Removing repair outputs here made the background worker recreate them
    // indefinitely and could erase the queue that tracks outstanding work.
    if (!/^media-[a-f0-9]{32}\./i.test(entry.name)) continue;
    const full = path.join(HOT_MEDIA_CACHE_ROOT, entry.name);
    const stat = await fsp.stat(full).catch(() => null);
    if (!stat?.isFile?.()) continue;
    if (entry.name.endsWith(".lock") || entry.name.includes(".tmp-")) {
      if (now - stat.mtimeMs > 15 * 60 * 1000) await fsp.rm(full, { force: true }).catch(() => {});
      continue;
    }
    total += stat.size;
    files.push({ full, size: stat.size, lastUse: stat.atimeMs || stat.mtimeMs });
  }

  if (total <= HOT_MEDIA_MAX_TOTAL_BYTES) return;

  const target = Math.floor(HOT_MEDIA_MAX_TOTAL_BYTES * 0.8);
  files.sort((a, b) => a.lastUse - b.lastUse);
  for (const file of files) {
    if (total <= target) break;
    await fsp.rm(file.full, { force: true }).catch(() => {});
    total -= file.size;
  }
}

function scheduleHotMediaCachePrune(force = false) {
  if (hotCachePruneInFlight) return;
  const now = Date.now();
  if (!force && now - hotCacheLastPrune < HOT_MEDIA_PRUNE_INTERVAL_MS) return;
  hotCacheLastPrune = now;
  hotCachePruneInFlight = true;
  pruneHotMediaCache()
    .catch(() => {})
    .finally(() => {
      hotCachePruneInFlight = false;
    });
}

function spawnHotCacheCopy(src, out, expectedSize) {
  const code = `
const fs = require("fs/promises");
const path = require("path");
(async () => {
  const [src, out, expectedRaw] = process.argv.slice(1);
  const expectedSize = Number(expectedRaw || 0);
  if (!src || !out || !Number.isFinite(expectedSize) || expectedSize <= 0) return;
  const existing = await fs.stat(out).catch(() => null);
  if (existing && existing.isFile && existing.isFile() && existing.size === expectedSize) return;
  await fs.mkdir(path.dirname(out), { recursive: true });
  const lock = out + ".lock";
  let fd = null;
  let tmp = "";
  try {
    fd = await fs.open(lock, "wx");
  } catch {
    return;
  }
  try {
    tmp = out + ".tmp-" + process.pid + "-" + Date.now();
    await fs.copyFile(src, tmp);
    const tmpSt = await fs.stat(tmp).catch(() => null);
    if (tmpSt && tmpSt.isFile && tmpSt.isFile() && tmpSt.size === expectedSize) {
      await fs.rename(tmp, out);
      tmp = "";
    }
  } finally {
    if (fd) await fd.close().catch(() => {});
    await fs.rm(lock, { force: true }).catch(() => {});
    if (tmp) await fs.rm(tmp, { force: true }).catch(() => {});
  }
})().catch(() => {});
`;

  try {
    const child = spawn(process.execPath, ["-e", code, src, out, String(expectedSize)], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {}
}

async function tryHotCache(found, mediaId, options = {}) {
  if (!found?.stat?.isFile?.() || !Number.isFinite(found.stat.size) || found.stat.size <= 0 || found.stat.size > HOT_MEDIA_MAX_BYTES) return found;
  if (!found.accel) return found;

  const candidates = hotCacheCandidates(found, mediaId);
  for (const out of candidates) {
    const cached = await fsp.stat(out).catch(() => null);
    if (cached?.isFile?.() && cached.size === found.stat.size) {
      if (out !== candidates[0] && candidates[0]) spawnHotCacheCopy(out, candidates[0], found.stat.size);
      return { full: out, root: HOT_MEDIA_CACHE_ROOT, accel: "/__sv_hot_media_internal/", stat: cached };
    }
  }

  if (found.root === HOT_MEDIA_CACHE_ROOT || found.full.startsWith(HOT_MEDIA_CACHE_ROOT + path.sep)) {
    if (candidates[0] && candidates[0] !== found.full) spawnHotCacheCopy(found.full, candidates[0], found.stat.size);
    return found;
  }

  if (options.warm !== false && candidates[0]) {
    await fsp.mkdir(HOT_MEDIA_CACHE_ROOT, { recursive: true }).catch(() => {});
    scheduleHotMediaCachePrune();
    spawnHotCacheCopy(found.full, candidates[0], found.stat.size);
  }
  return found;
}

function shouldWarmHotCache(found) {
  return Boolean(
    found?.stat?.isFile?.()
    && Number.isFinite(found.stat.size)
    && found.stat.size > 0
    && found.stat.size <= HOT_MEDIA_MAX_BYTES
    && found.accel
    && found.root !== HOT_MEDIA_CACHE_ROOT
    && !found.full.startsWith(HOT_MEDIA_CACHE_ROOT + path.sep)
  );
}

function warmHotCacheSoon(found, mediaId) {
  if (!shouldWarmHotCache(found)) return;
  setTimeout(() => {
    tryHotCache(found, mediaId, { warm: true }).catch(() => {});
  }, HOT_MEDIA_RANGE_WARM_DELAY_MS);
}

function accelPath(found) {
  if (!found.accel) return "";
  const rel = path.relative(found.root, found.full).split(path.sep).map(encodeURIComponent).join("/");
  return `${found.accel}${rel}`;
}

async function sendFile(req, res, found, contentType, mediaId = "") {
  const isRangeRequest = Boolean(req.headers.range);
  const coldFound = found;
  found = await tryHotCache(found, mediaId, { warm: !isRangeRequest });
  if (isRangeRequest && found === coldFound) warmHotCacheSoon(coldFound, mediaId);
  const common = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=31536000, immutable",
    "content-disposition": "inline",
    "x-content-type-options": "nosniff",
    // Public feed media is deliberately embeddable by Nostr, Bluesky, Reddit
    // and Discord clients. Protected originals never reach this lightweight
    // public-media worker, so allowing cross-origin rendering here does not
    // weaken the site's private-media access checks.
    "cross-origin-resource-policy": "cross-origin",
    "access-control-allow-origin": "*",
  };

  const accel = accelPath(found);
  if (accel) {
    // Let Nginx own byte-range video serving so Node never holds deleted hot-cache files open.
    res.writeHead(200, { ...common, "content-length": String(found.stat.size), "x-accel-redirect": accel });
    res.end();
    return;
  }

  const range = String(req.headers.range || "");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416);
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Number(match[2]) : found.stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= found.stat.size) {
      res.writeHead(416);
      res.end();
      return;
    }
    res.writeHead(206, {
      ...common,
      "content-range": `bytes ${start}-${end}/${found.stat.size}`,
      "content-length": String(end - start + 1),
    });
    const stream = fs.createReadStream(found.full, { start, end });
    const closeStream = () => {
      try { stream.destroy(); } catch {}
    };
    res.on("close", closeStream);
    res.on("error", closeStream);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { ...common, "content-length": String(found.stat.size) });
  const stream = fs.createReadStream(found.full);
  const closeStream = () => {
    try { stream.destroy(); } catch {}
  };
  res.on("close", closeStream);
  res.on("error", closeStream);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

async function handle(req, res) {
  try {
    const url = new URL(req.url || "/", "http://media.local");
    if (url.pathname === "/api/health") {
      await handleHealth(req, res);
      return;
    }
    if (url.pathname === "/api/sirens-vault") {
      await handleSirensVault(req, res);
      return;
    }
    if (url.pathname === "/vault-drops") {
      await handleVaultDropsPage(req, res);
      return;
    }
    if (url.pathname === "/api/media/contact-sheet") {
      const id = safeLooseId(url.searchParams.get("id"));
      const found = id ? await findContactSheet(id) : null;
      if (!found) {
        res.writeHead(404, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=120, stale-while-revalidate=600",
          "x-content-type-options": "nosniff",
        });
        res.end(JSON.stringify({ ok: false, error: "CONTACT_SHEET_NOT_READY" }));
        return;
      }
      await sendFile(req, res, found, "image/jpeg", id);
      return;
    }
    if (url.pathname !== "/api/media/file") {
      sendJson(res, 404, { ok: false, error: "NOT_FOUND" });
      return;
    }
    const id = safeId(url.searchParams.get("id"));
    if (!id) {
      sendJson(res, 400, { ok: false, error: "BAD_ID" });
      return;
    }
    const sig = String(url.searchParams.get("sig") || "");
    const exp = Number(url.searchParams.get("exp") || "0");
    if (sig && !verifyMediaSig(id, exp, sig)) {
      sendJson(res, 403, { ok: false, error: "BAD_MEDIA_SIGNATURE" });
      return;
    }

    const wantsPoster = url.searchParams.get("poster") === "1";
    const authorizedTranscodeSource = isAuthorizedTranscodeSource(url);
    if (!authorizedTranscodeSource && !isAuthorizedAstraMediaProbe(req, url) && !(await requestHasAdultMediaAccess(req))) {
      denyUnverifiedMedia(res, wantsPoster);
      return;
    }
    const cdnUrl = wantsPoster ? "" : await cdnUrlForRequest(req, id, false);
    if (cdnUrl) {
      res.writeHead(302, {
        location: cdnUrl,
        "cache-control": "public, max-age=300, stale-while-revalidate=3600",
        "x-sv-media-origin": "cdn-map",
      });
      res.end();
      return;
    }
    let found = null;
    if (!wantsPoster && !authorizedTranscodeSource) {
      found = await resolveHotMediaIdCache(id);
    }
    if (!found && wantsPoster) {
      found = await findPoster(id);
    }
    if (!found && wantsPoster && isVideo(id)) {
      let source = null;
      for (const sourceId of posterSourceIds(id)) {
        source = await findBrowserPlayback(sourceId) || await findVaultFile(sourceId) || await findFile(sourceId);
        if (source) break;
      }
      found = await buildVideoPosterOnDemand(id, source).catch(() => null);
    }
    if (!found && !wantsPoster && !authorizedTranscodeSource) {
      found = await findVaultFile(id);
    }
    if (!found && !wantsPoster && !authorizedTranscodeSource) {
      found = await findBrowserPlayback(id);
      if (!found && isGeneratedUploadOriginal(id)) {
        sendJson(res, 425, { ok: false, error: "MEDIA_PROCESSING", detail: "Compressed playback is not ready yet." });
        return;
      }
    }
    if (!found && !wantsPoster) {
      found = await findFile(id);
    }
    if (!found) {
      if (wantsPoster) {
        sendPosterPlaceholder(res);
        return;
      }
      sendJson(res, 404, { ok: false, error: "NOT_FOUND" });
      return;
    }

    if (!wantsPoster && url.searchParams.get("prewarm") === "1") {
      const hot = await tryHotCache(found, id, { warm: true }).catch(() => null);
      res.writeHead(hot?.root === HOT_MEDIA_CACHE_ROOT ? 204 : 202, {
        "cache-control": "private, no-store, max-age=0",
        "x-sv-media-prewarm": hot?.root === HOT_MEDIA_CACHE_ROOT ? "hit" : "queued",
      });
      res.end();
      return;
    }

    if (!wantsPoster && !authorizedTranscodeSource && isVideo(id) && !/-playback\.mp4$/i.test(id) && !found.full.includes(`${path.sep}vault-media${path.sep}`) && path.basename(found.full) === id) {
      sendJson(res, 425, { ok: false, error: "MEDIA_PROCESSING", detail: "Compressed playback is not ready yet." });
      return;
    }

    if (path.extname(found.full).toLowerCase() === ".m3u8") {
      const text = await fsp.readFile(found.full, "utf8");
      const body = text
        .split(/\r?\n/g)
        .map((line) => {
          const raw = line.trim();
          if (!raw || raw.startsWith("#") || raw.startsWith("/") || /^https?:\/\//i.test(raw)) return line;
          const next = safeId(raw);
          return next ? `/api/media/file?id=${encodeURIComponent(next)}` : line;
        })
        .join("\n");
      res.writeHead(200, {
        "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        "content-length": Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    const responseType = wantsPoster ? typeFor(found.full) : typeFor(id);
    const cacheMediaId = wantsPoster ? path.basename(found.full) : id;
    await sendFile(req, res, found, responseType, cacheMediaId);
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message || error || "SERVER_ERROR") });
  }
}

http.createServer((req, res) => {
  handle(req, res);
}).listen(PORT, HOST, () => {
  scheduleHotMediaCachePrune(true);
  const pruneTimer = setInterval(() => scheduleHotMediaCachePrune(true), HOT_MEDIA_PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();
  console.log(`sv-media-server listening on ${HOST}:${PORT}`);
});
