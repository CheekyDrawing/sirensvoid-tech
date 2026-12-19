import crypto from "node:crypto";
import fs from "fs/promises";
import path from "node:path";
import { deletionMediaHidden, withoutDeletionMedia } from '@/lib/accountDeletionVisibility';
import { markVipInventoryDeleted } from "./vipInventory";
import { buildVaultTaxonomy, normalizeVaultAttribution, normalizeVaultSearchTags, VAULT_PRIMARY_CATEGORIES, vaultCatalogValues } from "@/lib/vaultCatalog";

type FastSnapshot = {
  version: number;
  generatedAt: string;
  sourceMtimeMs?: number;
  total: number;
  videos: number;
  images: number;
  limitedTo: number;
  rails: Record<string, string[]>;
  categories: Array<{ slug: string; label: string; blurb: string; count: number; active?: boolean }>;
  items: any[];
};

// Keep the hot request snapshot genuinely small. Deep browsing and search use
// the SQLite catalogue; shipping thousands of fully decorated rows here made
// every PM2 worker repeatedly parse a ~13 MB file as new media arrived.
const API_SNAPSHOT_ITEMS = Math.max(600, Number(process.env.SV_VAULT_API_SNAPSHOT_ITEMS || 900));
const API_LONGEST_CANDIDATE_ITEMS = Math.max(200, Number(process.env.SV_VAULT_LONGEST_CANDIDATE_ITEMS || 300));
const FAST_INDEX_CACHE_TTL_MS = Number(process.env.SV_VAULT_FAST_INDEX_CACHE_TTL_MS || 60_000);
const FAST_INDEX_READ_TIMEOUT_MS = Math.max(250, Number(process.env.SV_VAULT_FAST_INDEX_READ_TIMEOUT_MS || 1200));
const LOOKUP_SHARD_CACHE_TTL_MS = Number(process.env.SV_VAULT_LOOKUP_SHARD_CACHE_TTL_MS || 5 * 60_000);
const VAULT_MEDIA_VERSION = "20260605-gif-playback";

const CATEGORY_META = [
  { slug: "latest", label: "Latest", blurb: "The newest Vault drops." },
  { slug: "real-people", label: "Real People", blurb: "Live-action adult performers and real-person media." },
  { slug: "solo", label: "Solo", blurb: "Solo performers, masturbation, and toy-play media." },
  { slug: "anal", label: "Anal", blurb: "Anal-focused adult scenes and media." },
  { slug: "group", label: "Group Sex", blurb: "Threesomes, gangbangs, orgies, and group scenes." },
  { slug: "gay", label: "Gay", blurb: "Men-only and male-on-male Vault media." },
  { slug: "lesbian", label: "Lesbian", blurb: "Women-only and female-on-female Vault media." },
  { slug: "3d-sfm", label: "3D / SFM", blurb: "3D renders, SFM, Blender, and CGI adult media." },
  { slug: "hentai-anime", label: "Hentai & Anime", blurb: "Anime and hentai-styled adult media." },
  { slug: "cartoon", label: "Cartoon", blurb: "Western cartoon and toon-styled adult media." },
  { slug: "comics-manga", label: "Comics & Manga", blurb: "Adult comics, manga, doujin, and illustrated sequences." },
  { slug: "trans", label: "Trans", blurb: "Adult trans performer and trans-character media." },
  { slug: "cum-finishes", label: "Cum & Finishes", blurb: "Finish-focused adult media." },
  { slug: "videos", label: "Videos", blurb: "Longer clips, scenes, and moving drops." },
  { slug: "images", label: "Pics", blurb: "Image sets, stills, and galleries." },
];

let snapshotCache: { expiresAt: number; mtimeMs: number; value: FastSnapshot } | null = null;
const shardCache = new Map<string, { expiresAt: number; mtimeMs: number; items: any[] }>();

function nowIso() {
  return new Date().toISOString();
}

function indexPathDefault() {
  if (process.platform === "win32") return path.join(process.cwd(), "storage", "sirens-vault", "index.json");
  return "/var/www/sirensvoid/web/storage/sirens-vault/index.json";
}

function publicIndexPath() {
  return String(
    process.env.SV_VAULT_PUBLIC_INDEX_PATH ||
      path.join(path.dirname(String(process.env.SV_VAULT_INDEX_PATH || indexPathDefault())), "public-index.json")
  );
}

function fastRoot() {
  return path.dirname(publicIndexPath());
}

function fastSnapshotPath() {
  return path.join(fastRoot(), "api-fast-snapshot.json");
}

function canonicalCountsPath() {
  return path.join(fastRoot(), "health", "vault-counts.json");
}

function mediaAuditPath() {
  return path.join(fastRoot(), "health", "media-audit-latest.json");
}

function clientAppHealthPath() {
  return path.join(fastRoot(), "health", "client-app-health-latest.json");
}

function fastOverlayPath() {
  return path.join(fastRoot(), "fast-overlay.jsonl");
}

function lookupShardDir() {
  return path.join(fastRoot(), "lookup-shards");
}

function clean(raw: any, max = 400) {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanTag(raw: any) {
  return String(raw || "")
    .toLowerCase()
    .replace(/^[@#]+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function safeMediaId(raw: any) {
  const id = String(raw || "").trim();
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..") || id.includes("\0")) return "";
  return id.slice(0, 240);
}

function addRepairId(ids: Set<string>, raw: any) {
  const value = typeof raw === "string" ? raw : String(raw?.id || raw?.mediaId || raw?.itemId || raw?.filename || raw?.file || raw?.path || raw?.sourcePath || "");
  const id = path.basename(String(value || "").trim());
  if (!safeMediaId(id)) return;
  ids.add(id);
  const base = id.replace(/-hls-master\.m3u8$/i, "").replace(/-(thumb|poster)\.(jpg|jpeg|png|webp)$/i, "");
  if (base && base !== id) {
    ids.add(base);
    for (const ext of [".mp4", ".webm", ".mov", ".m4v"]) ids.add(`${base}${ext}`);
  }
}

async function readRepairHiddenIds() {
  const ids = new Set<string>();
  try {
    const parsed = JSON.parse(await fs.readFile(mediaAuditPath(), "utf8"));
    for (const key of ["missingSource", "failedPoster"]) {
      for (const row of Array.isArray(parsed?.samples?.[key]) ? parsed.samples[key] : []) addRepairId(ids, row);
    }
  } catch {}
  try {
    const parsed = JSON.parse(await fs.readFile(clientAppHealthPath(), "utf8"));
    for (const row of Array.isArray(parsed?.quarantineIds) ? parsed.quarantineIds : []) addRepairId(ids, row);
  } catch {}
  return ids;
}

type CanonicalVaultCounts = {
  ok: true;
  generatedAt: string;
  source: string;
  posts: number;
  total: number;
  vaultItems: number;
  videos: number;
  images: number;
};

function validCounts(raw: any): CanonicalVaultCounts | null {
  const posts = Math.max(0, Number(raw?.posts ?? raw?.total ?? raw?.vaultItems ?? 0));
  const videos = Math.max(0, Number(raw?.videos || 0));
  const images = Math.max(0, Number(raw?.images || 0));
  if (!Number.isFinite(posts) || !Number.isFinite(videos) || !Number.isFinite(images) || posts <= 0) return null;
  return { ok: true, generatedAt: clean(raw?.generatedAt || nowIso(), 60), source: clean(raw?.source || "canonical-counts", 60), posts, total: posts, vaultItems: posts, videos, images };
}

async function writeCanonicalCounts(generatedAt: string, total: number, videos: number, images: number, source: string) {
  const payload: CanonicalVaultCounts = { ok: true, generatedAt, source, posts: total, total, vaultItems: total, videos, images };
  await atomicWrite(canonicalCountsPath(), `${JSON.stringify(payload)}\n`);
  return payload;
}

export async function readSirensVaultCanonicalCounts() {
  const [stored, snapshot] = await Promise.all([
    fs.readFile(canonicalCountsPath(), "utf8").then((raw) => validCounts(JSON.parse(raw))).catch(() => null),
    readSirensVaultApiSnapshot().then((raw) => validCounts(raw)).catch(() => null),
  ]);
  if (stored && snapshot) return snapshot.total > stored.total ? snapshot : stored;
  return stored || snapshot || { ok: true as const, generatedAt: nowIso(), source: "unavailable", posts: 0, total: 0, vaultItems: 0, videos: 0, images: 0 };
}

function itemDate(item: any) {
  const ms = new Date(item?.createdAt || item?.updatedAt || 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function activeItem(item: any) {
  const id = safeMediaId(item?.id || item?.filename);
  if (!id) return false;
  const state = String(item?.state || "ACTIVE").toUpperCase();
  const review = String(item?.reviewState || "").toUpperCase();
  return state !== "DELETED" && state !== "HIDDEN" && review !== "DELETED" && review !== "HIDDEN";
}

function isVideo(item: any) {
  const mime = String(item?.mime || "").toLowerCase();
  const id = String(item?.id || item?.filename || item?.playbackUrl || item?.url || "").toLowerCase();
  return mime.startsWith("video/") || /\.(mp4|m4v|mov|webm|m3u8)(?:[?#]|$)/i.test(id);
}

function itemMime(item: any, url = "") {
  const explicit = String(item?.mime || item?.contentType || "").trim();
  if (explicit.includes("/")) return explicit;
  const value = String(url || item?.id || item?.filename || "").toLowerCase();
  if (/\.(mp4|m4v)(?:[?#]|$)/.test(value)) return "video/mp4";
  if (/\.webm(?:[?#]|$)/.test(value)) return "video/webm";
  if (/\.mov(?:[?#]|$)/.test(value)) return "video/quicktime";
  if (/\.m3u8(?:[?#]|$)/.test(value)) return "application/vnd.apple.mpegurl";
  if (/\.png(?:[?#]|$)/.test(value)) return "image/png";
  if (/\.webp(?:[?#]|$)/.test(value)) return "image/webp";
  if (/\.gif(?:[?#]|$)/.test(value)) return "image/gif";
  if (/\.jpe?g(?:[?#]|$)/.test(value)) return "image/jpeg";
  return isVideo(item) ? "video/mp4" : "image/jpeg";
}

function mediaType(mime: string) {
  const value = String(mime || "").toLowerCase();
  return value.startsWith("video/") || value.includes("mpegurl") ? "video" : "image";
}

function mediaUrl(item: any, id: string) {
  const direct = item?.playbackUrl || item?.cdnUrl || item?.url || item?.hlsManifestUrl || item?.cdnHlsManifestUrl || "";
  return direct ? String(direct) : `/api/media/file?id=${encodeURIComponent(id)}&v=${encodeURIComponent(VAULT_MEDIA_VERSION)}`;
}

function compactItem(item: any) {
  const id = safeMediaId(item?.id || item?.filename);
  if (!id) return null;
  const url = mediaUrl(item, id);
  const mime = itemMime(item, url);
  const type = mediaType(mime);
  const fallbackPosterUrl = type === "video" ? `/api/media/file?id=${encodeURIComponent(id)}&poster=1` : "";
  const posterUrl = clean(item?.posterUrl || item?.cdnPosterUrl || item?.thumbUrl || item?.cdnThumbUrl || fallbackPosterUrl, 500);
  const hlsManifestUrl = clean(item?.hlsManifestUrl || item?.cdnHlsManifestUrl || "", 500);
  const handle = clean(item?.submitterHandle || item?.creatorHandle || "", 40).replace(/^@+/, "");
  const lead = {
    id,
    url,
    mime,
    type,
    posterUrl,
    hlsManifestUrl,
  };
  const durationSeconds = Math.max(
    0,
    Number(
      item?.durationSeconds ||
      item?.durationSec ||
      item?.duration ||
      item?.lengthSeconds ||
      item?.metadata?.duration ||
      item?.mediaMeta?.duration ||
      0
    ) || 0
  );
  const mediaFingerprint = clean(
    item?.mediaFingerprint ||
    item?.contentHash ||
    item?.sha256 ||
    item?.mediaSha256 ||
    item?.perceptualHash ||
    item?.sourceMediaId ||
    "",
    180
  );
  const canonicalSourceId = clean(item?.canonicalIngest?.sourceId || "", 180).toLowerCase();
  const canonicalSourceUrl = clean(item?.canonicalIngest?.sourceUrl || "", 1200);
  const canonicalPurpose = clean(item?.canonicalIngest?.derivativePurpose || "master", 40).toLowerCase();
  return {
    id,
    filename: clean(item?.filename || id, 260),
    href: `/sirens-vault/${encodeURIComponent(id)}`,
    title: clean(item?.title || item?.seoTitle || item?.caption || "Sirens Vault drop", 90),
    caption: clean(item?.caption || item?.seoDescription || item?.visualSummary || "", 300),
    seoTitle: clean(item?.seoTitle || item?.title || "", 120),
    seoDescription: clean(item?.seoDescription || item?.caption || item?.visualSummary || "", 220),
    mime,
    kind: clean(item?.kind || type, 20),
    tags: Array.isArray(item?.tags) ? item.tags.map(cleanTag).filter(Boolean).slice(0, 24) : [],
    categories: Array.isArray(item?.categories) ? item.categories.map(cleanTag).filter(Boolean).slice(0, 24) : [],
    aiCollections: Array.isArray(item?.aiCollections) ? item.aiCollections.map((x: any) => clean(x, 60)).filter(Boolean).slice(0, 12) : [],
    aiTags: Array.isArray(item?.aiTags) ? item.aiTags.map(cleanTag).filter(Boolean).slice(0, 24) : [],
    searchTags: normalizeVaultSearchTags(item),
    watermarks: Array.isArray(item?.watermarks) ? item.watermarks.map((x: any) => clean(x, 60)).filter(Boolean).slice(0, 12) : [],
    visualStyle: clean(item?.visualStyle || "", 40),
    visualSummary: clean(item?.visualSummary || "", 300),
    readableText: clean(item?.readableText || "", 300),
    visionReviewedAt: clean(item?.visionReviewedAt || "", 40),
    createdAt: clean(item?.createdAt || item?.updatedAt || nowIso(), 40),
    updatedAt: clean(item?.updatedAt || item?.createdAt || nowIso(), 40),
    state: "ACTIVE",
    reviewState: clean(item?.reviewState || "", 24),
    source: clean(item?.source || "", 60),
    submitterHandle: clean(item?.submitterHandle || "", 100).replace(/^@+/, ""),
    uploaderProfileId: clean(item?.uploaderProfileId || "", 100),
    importSourceUrl: clean(canonicalSourceUrl || item?.importSourceUrl || item?.sourceUrl || item?.originalUrl || "", 1200),
    canonicalIngest: canonicalSourceId ? {
      sourceId: canonicalSourceId,
      sourceUrl: canonicalSourceUrl,
      derivativePurpose: canonicalPurpose,
      pipeline: clean(item?.canonicalIngest?.pipeline || "", 40),
      lane: clean(item?.canonicalIngest?.lane || "", 40),
      artist: item?.canonicalIngest?.artist && typeof item.canonicalIngest.artist === "object" ? {
        name: clean(item.canonicalIngest.artist.name || "", 120),
      } : undefined,
    } : undefined,
    mediaFingerprint,
    durationSeconds,
    size: Number(item?.size || 0) || 0,
    mediaCount: 1,
    creator: { id: clean(item?.uploaderProfileId || "", 100), handle, displayName: handle || "Sirens Vault", avatarUrl: "/avatar-default.png", verified: false },
    lead,
    media: [lead],
    posterUrl,
    thumbUrl: clean(item?.thumbUrl || item?.cdnThumbUrl || "", 500),
    hlsManifestUrl,
    taxonomy: buildVaultTaxonomy(item),
    attribution: normalizeVaultAttribution(item),
  };
}

function canonicalUrlKey(raw: any) {
  const value = clean(raw, 1200);
  if (!value) return "";
  try {
    const parsed = new URL(value);
    parsed.hash = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(utm_|fbclid$|gclid$|ref$|ref_|source$|feature$)/i.test(key)) parsed.searchParams.delete(key);
    }
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return parsed.toString().replace(/\?$/, "").toLowerCase();
  } catch {
    return value.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

function duplicateKeys(item: any) {
  const keys: string[] = [];
  const fingerprint = clean(item?.mediaFingerprint, 180).toLowerCase();
  const sourceUrl = canonicalUrlKey(item?.importSourceUrl);
  const sourceId = clean(item?.canonicalIngest?.sourceId, 180).toLowerCase();
  const purpose = clean(item?.canonicalIngest?.derivativePurpose || "master", 40).toLowerCase();
  const id = safeMediaId(item?.id || item?.filename);
  const masterPrefix = id.match(/-master-([a-f0-9]{16,64})(?:\.[a-z0-9]+)?$/i)?.[1]?.toLowerCase() || "";
  if (sourceId) keys.push(`canonical:${sourceId}:${purpose}`);
  else if (masterPrefix) keys.push(`canonical-prefix:${masterPrefix}:master`);
  if (fingerprint.length >= 12) keys.push(`hash:${fingerprint}`);
  if (sourceUrl) keys.push(`source:${sourceUrl}`);
  return keys;
}

function categoryValues(item: any) {
  return Array.from(new Set([
    ...vaultCatalogValues(item),
    item?.kind,
    item?.visualStyle,
    ...(Array.isArray(item?.tags) ? item.tags : []),
    ...(Array.isArray(item?.categories) ? item.categories : []),
    ...(Array.isArray(item?.aiCollections) ? item.aiCollections : []),
    ...(Array.isArray(item?.aiTags) ? item.aiTags : []),
    isVideo(item) ? "videos" : "images",
  ].map(cleanTag).filter(Boolean)));
}

function categoryPayload(active: any[]) {
  const counts = new Map<string, number>();
  for (const item of active) {
    for (const value of new Set(categoryValues(item))) counts.set(value, (counts.get(value) || 0) + 1);
  }
  return VAULT_PRIMARY_CATEGORIES.map((meta) => ({
    ...meta,
    count: meta.slug === "latest" ? active.length : counts.get(cleanTag(meta.slug)) || 0,
  }));
}

function newest(items: any[]) {
  return items.slice().sort((a, b) => itemDate(b) - itemDate(a));
}

function apiSnapshotItems(items: any[]) {
  // A retry creates a new transcode filename even though it represents the
  // same canonical source. Keep only the newest owner of each stable source in
  // hot lists; the underlying records remain untouched for audit/recovery.
  const identities = new Set<string>();
  const unique = newest(items).filter((item) => {
    const keys = duplicateKeys(item);
    if (keys.some((key) => identities.has(key))) return false;
    for (const key of keys) identities.add(key);
    return true;
  });
  const recent = unique.slice(0, API_SNAPSHOT_ITEMS);
  const seen = new Set(recent.map((item) => String(item?.id || "")));
  const longCandidates = unique
    .filter(isVideo)
    .slice()
    .sort((a, b) => Number(b?.size || b?.sizeBytes || 0) - Number(a?.size || a?.sizeBytes || 0))
    .slice(0, API_LONGEST_CANDIDATE_ITEMS);
  const creatorCandidates = unique.filter((item) => {
    const handle = clean(item?.creator?.handle || item?.submitterHandle || item?.creatorHandle || "", 40).replace(/^@+/, "").toLowerCase();
    return Boolean(handle && handle !== "sirens");
  });
  const extras = [...longCandidates, ...creatorCandidates].filter((item) => {
    const id = String(item?.id || "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return [...recent, ...extras];
}

function buildRails(items: any[]) {
  const activeVideos = items.filter(isVideo);
  const activeImages = items.filter((item) => !isVideo(item));
  return {
    newest: items.slice(0, 18).map((item) => item.id),
    liked: items.slice(0, 18).map((item) => item.id),
    commented: items.slice(0, 18).map((item) => item.id),
    saved: items.slice(0, 18).map((item) => item.id),
    watched: items.slice(0, 18).map((item) => item.id),
    trending: items.slice(0, 18).map((item) => item.id),
    videos: activeVideos.slice(0, 18).map((item) => item.id),
    images: activeImages.slice(0, 18).map((item) => item.id),
  };
}

function shardKeyForId(id: string) {
  return crypto.createHash("sha1").update(id).digest("hex").slice(0, 2);
}

async function atomicWrite(file: string, body: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, body, "utf8");
  await fs.rename(tmp, file);
}

async function withFastReadTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), FAST_INDEX_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function statFast(file: string) {
  return withFastReadTimeout(fs.stat(file), "VAULT_FAST_STAT").catch(() => null);
}

async function readTextFast(file: string) {
  return withFastReadTimeout(fs.readFile(file, "utf8"), "VAULT_FAST_READ");
}

async function readFastOverlayItems() {
  const file = fastOverlayPath();
  const raw = await readTextFast(file).catch(() => "");
  const items: any[] = [];
  for (const line of raw.split(/\r?\n/g)) {
    const text = line.trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text);
      const item = parsed?.item && typeof parsed.item === "object" ? parsed.item : parsed;
      if (item && safeMediaId(item.id || item.filename)) items.push(item);
    } catch {
      // Ignore corrupt overlay lines; the full public index remains the source of truth.
    }
  }
  return items;
}

function mergePublicAndOverlayItems(publicItems: any[], overlayItems: any[]) {
  const map = new Map<string, any>();
  for (const item of publicItems || []) {
    const id = safeMediaId(item?.id || item?.filename);
    if (id) map.set(id, item);
  }
  for (const item of overlayItems || []) {
    const id = safeMediaId(item?.id || item?.filename);
    if (id) map.set(id, item);
  }
  return Array.from(map.values());
}

async function appendFastOverlayItems(items: any[], generatedAt: string) {
  if (!items.length) return;
  const file = fastOverlayPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const body = items.map((item) => JSON.stringify({ generatedAt, item })).join("\n") + "\n";
  await fs.appendFile(file, body, "utf8");
}

async function readLookupShardItems(key: string) {
  const file = path.join(lookupShardDir(), `${key}.json`);
  try {
    const parsed = JSON.parse(await readTextFast(file));
    return Array.isArray(parsed?.items) ? parsed.items.filter((item: any) => item && safeMediaId(item.id)) : [];
  } catch {
    return [];
  }
}

async function writeLookupShardItems(key: string, generatedAt: string, items: any[]) {
  const payload = { version: 1, generatedAt, items: newest(items).filter((item) => item && safeMediaId(item.id)) };
  await atomicWrite(path.join(lookupShardDir(), `${key}.json`), `${JSON.stringify(payload)}\n`);
}

function categoryCountMap(categories: any[]) {
  const counts = new Map<string, number>();
  for (const meta of CATEGORY_META) counts.set(meta.slug, 0);
  for (const item of Array.isArray(categories) ? categories : []) {
    const slug = cleanTag(item?.slug);
    if (!slug) continue;
    counts.set(slug, Math.max(0, Number(item?.count || 0)));
  }
  return counts;
}

function adjustCategoryCounts(categories: any[], previous: any | null, next: any, isNew: boolean) {
  const counts = categoryCountMap(categories);
  const decrement = (slug: string) => counts.set(slug, Math.max(0, (counts.get(slug) || 0) - 1));
  const increment = (slug: string) => counts.set(slug, (counts.get(slug) || 0) + 1);
  if (isNew) increment("all");
  if (!isNew && previous) {
    for (const slug of new Set(categoryValues(previous))) decrement(slug);
  }
  for (const slug of new Set(categoryValues(next))) increment(slug);
  return CATEGORY_META.map((meta) => ({ ...meta, count: counts.get(meta.slug) || 0 }));
}

async function writeApiSnapshot(snapshot: FastSnapshot) {
  await atomicWrite(fastSnapshotPath(), `${JSON.stringify(snapshot)}\n`);
}

export async function writeSirensVaultFastIndexes(
  publicItems: any[],
  generatedAt: string,
  options: { shardIds?: string[] } = {}
) {
  const overlayItems = await readFastOverlayItems();
  const repairHiddenIds = await readRepairHiddenIds();
  const active = mergePublicAndOverlayItems(publicItems || [], overlayItems)
    .filter((item) => activeItem(item) && !repairHiddenIds.has(safeMediaId(item?.id || item?.filename)));
  const compact = newest(active).map(compactItem).filter(Boolean) as any[];
  const activeVideos = compact.filter(isVideo);
  const activeImages = compact.filter((item) => !isVideo(item));
  const apiItems = apiSnapshotItems(compact);
  const snapshot: FastSnapshot = {
    version: 2,
    generatedAt,
    sourceMtimeMs: Date.now(),
    total: compact.length,
    videos: activeVideos.length,
    images: activeImages.length,
    limitedTo: apiItems.length,
    rails: buildRails(apiItems),
    categories: categoryPayload(compact),
    items: apiItems,
  };
  await writeApiSnapshot(snapshot);
  await writeCanonicalCounts(generatedAt, compact.length, activeVideos.length, activeImages.length, "merged-fast-index");

  const shards = new Map<string, any[]>();
  for (const item of compact) {
    const key = shardKeyForId(item.id);
    const bucket = shards.get(key) || [];
    bucket.push(item);
    shards.set(key, bucket);
  }

  const shardKeys = Array.from(
    new Set((options.shardIds || []).map(safeMediaId).filter(Boolean).map(shardKeyForId))
  );
  const keysToWrite = shardKeys.length
    ? shardKeys
    : Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

  await fs.mkdir(lookupShardDir(), { recursive: true });
  for (const key of keysToWrite) {
    const payload = { version: 1, generatedAt, items: shards.get(key) || [] };
    await atomicWrite(path.join(lookupShardDir(), `${key}.json`), `${JSON.stringify(payload)}\n`);
  }
  snapshotCache = null;
  shardCache.clear();
}

export async function upsertSirensVaultFastEntries(publicItems: any[], generatedAt = nowIso()) {
  const repairHiddenIds = await readRepairHiddenIds();
  const incoming = newest((publicItems || [])
    .filter((item) => activeItem(item) && !repairHiddenIds.has(safeMediaId(item?.id || item?.filename)))
    .map(compactItem).filter(Boolean) as any[]);
  if (!incoming.length) {
    const snapshot = await readSirensVaultApiSnapshot(true).catch(() => emptySnapshot());
    return { ok: true, total: Number(snapshot.total || 0), ingested: 0 };
  }

  const snapshot = await readSirensVaultApiSnapshot(true).catch(() => emptySnapshot());
  const canonical = await readSirensVaultCanonicalCounts().catch(() => null);
  const snapshotMap = new Map<string, any>();
  const identityOwners = new Map<string, string>();
  for (const item of snapshot.items || []) {
    const id = safeMediaId(item?.id);
    if (id) {
      snapshotMap.set(id, item);
      for (const key of duplicateKeys(item)) identityOwners.set(key, id);
    }
  }

  const useCanonical = Number(canonical?.total || 0) > Number(snapshot.total || 0);
  let total = Math.max(0, Number(useCanonical ? canonical?.total : snapshot.total || snapshot.items?.length || 0));
  let videos = Math.max(0, Number(useCanonical ? canonical?.videos : snapshot.videos || 0));
  let images = Math.max(0, Number(useCanonical ? canonical?.images : snapshot.images || 0));
  let categories = Array.isArray(snapshot.categories) ? snapshot.categories : categoryPayload([]);

  const touchedShardKeys = new Set<string>();
  const accepted: any[] = [];
  let duplicates = 0;
  for (const item of incoming) {
    const id = safeMediaId(item.id);
    if (!id) continue;
    const duplicateOwner = duplicateKeys(item)
      .map((identity) => identityOwners.get(identity) || "")
      .find((owner) => owner && owner !== id);
    if (duplicateOwner) {
      duplicates += 1;
      continue;
    }
    const key = shardKeyForId(id);
    touchedShardKeys.add(key);
    const shard = await readLookupShardItems(key);
    const existing = shard.find((row: any) => String(row?.id || "") === id) || snapshotMap.get(id) || null;
    const isNew = !existing;
    const nextShard = [item, ...shard.filter((row: any) => String(row?.id || "") !== id)];
    await writeLookupShardItems(key, generatedAt, nextShard);

    if (isNew) {
      total += 1;
      if (isVideo(item)) videos += 1;
      else images += 1;
    } else if (isVideo(existing) !== isVideo(item)) {
      if (isVideo(item)) {
        videos += 1;
        images = Math.max(0, images - 1);
      } else {
        images += 1;
        videos = Math.max(0, videos - 1);
      }
    }
    categories = adjustCategoryCounts(categories, existing, item, isNew);
    snapshotMap.set(id, item);
    for (const identity of duplicateKeys(item)) identityOwners.set(identity, id);
    accepted.push(item);
  }

  const apiItems = apiSnapshotItems(Array.from(snapshotMap.values()));
  const next: FastSnapshot = {
    version: 2,
    generatedAt,
    sourceMtimeMs: Date.now(),
    total,
    videos,
    images,
    limitedTo: apiItems.length,
    rails: buildRails(apiItems),
    categories,
    items: apiItems,
  };
  await writeApiSnapshot(next);
  await writeCanonicalCounts(generatedAt, total, videos, images, "fast-overlay-upsert");
  if (accepted.length) await appendFastOverlayItems(accepted, generatedAt);
  snapshotCache = null;
  for (const key of touchedShardKeys) shardCache.delete(key);
  return { ok: true, total, ingested: accepted.length, duplicates };
}

// Remove an item immediately from every hot read path. New ingests can live in
// the overlay/lookup shards before the large permanent index is compacted, so
// an admin delete must not depend on the permanent index alone.
export async function deleteSirensVaultFastEntry(rawId: string) {
  const id = safeMediaId(rawId);
  if (!id) return false;
  await markVipInventoryDeleted(id);
  const generatedAt = nowIso();
  const snapshot = await readSirensVaultApiSnapshot(true).catch(() => emptySnapshot());
  const key = shardKeyForId(id);
  const shard = await readLookupShardItems(key);
  const existing = shard.find((item: any) => String(item?.id || "") === id) ||
    (snapshot.items || []).find((item: any) => String(item?.id || "") === id) || null;
  if (!existing) return false;

  await writeLookupShardItems(key, generatedAt, shard.filter((item: any) => String(item?.id || "") !== id));
  const counts = categoryCountMap(snapshot.categories || []);
  for (const slug of new Set(categoryValues(existing))) {
    counts.set(slug, Math.max(0, (counts.get(slug) || 0) - 1));
  }
  const items = (snapshot.items || []).filter((item: any) => String(item?.id || "") !== id);
  const video = isVideo(existing);
  const next: FastSnapshot = {
    ...snapshot,
    generatedAt,
    sourceMtimeMs: Date.now(),
    total: Math.max(0, Number(snapshot.total || 0) - 1),
    videos: Math.max(0, Number(snapshot.videos || 0) - (video ? 1 : 0)),
    images: Math.max(0, Number(snapshot.images || 0) - (video ? 0 : 1)),
    limitedTo: items.length,
    rails: buildRails(items),
    categories: CATEGORY_META.map((meta) => ({ ...meta, count: counts.get(meta.slug) || 0 })),
    items,
  };
  await writeApiSnapshot(next);
  await writeCanonicalCounts(generatedAt, next.total, next.videos, next.images, "admin-fast-delete");
  await appendFastOverlayItems([{ ...existing, id, state: "DELETED", reviewState: "DELETED", updatedAt: generatedAt }], generatedAt);
  snapshotCache = null;
  shardCache.delete(key);
  return true;
}

function emptySnapshot(): FastSnapshot {
  return {
    version: 2,
    generatedAt: nowIso(),
    total: 0,
    videos: 0,
    images: 0,
    limitedTo: 0,
    rails: {},
    categories: categoryPayload([]),
    items: [],
  };
}

export async function readSirensVaultApiSnapshot(includeDeactivated=false): Promise<FastSnapshot> {
  const file = fastSnapshotPath();
  const now = Date.now();
  if (snapshotCache && snapshotCache.expiresAt > now) return includeDeactivated?snapshotCache.value:withoutDeletionMedia(snapshotCache.value);

  const st = await statFast(file);
  const mtimeMs = Number(st?.mtimeMs || 0);
  if (snapshotCache && (!mtimeMs || snapshotCache.mtimeMs === mtimeMs)) {
    snapshotCache = { ...snapshotCache, expiresAt: now + Math.min(FAST_INDEX_CACHE_TTL_MS, 30_000) };
    return includeDeactivated?snapshotCache.value:withoutDeletionMedia(snapshotCache.value);
  }

  try {
    const parsed = JSON.parse(await readTextFast(file));
    const value: FastSnapshot = {
      version: Number(parsed?.version || 1),
      generatedAt: clean(parsed?.generatedAt || nowIso(), 40),
      sourceMtimeMs: Number(parsed?.sourceMtimeMs || 0),
      total: Number(parsed?.total || 0),
      videos: Number(parsed?.videos || 0),
      images: Number(parsed?.images || 0),
      limitedTo: Number(parsed?.limitedTo || parsed?.items?.length || 0),
      rails: parsed?.rails && typeof parsed.rails === "object" ? parsed.rails : {},
      categories: Array.isArray(parsed?.categories) ? parsed.categories : categoryPayload([]),
      items: Array.isArray(parsed?.items) ? parsed.items.filter((item: any) => item && safeMediaId(item.id)) : [],
    };
    snapshotCache = { expiresAt: now + FAST_INDEX_CACHE_TTL_MS, mtimeMs, value };
    return includeDeactivated?value:withoutDeletionMedia(value);
  } catch {
    const value = snapshotCache?.value || emptySnapshot();
    snapshotCache = { expiresAt: now + Math.min(FAST_INDEX_CACHE_TTL_MS, 15_000), mtimeMs, value };
    return includeDeactivated?value:withoutDeletionMedia(value);
  }
}

export async function readSirensVaultLookupItem(rawId: string) {
  const id = safeMediaId(rawId);
  if (!id||deletionMediaHidden(id)) return null;
  const key = shardKeyForId(id);
  const file = path.join(lookupShardDir(), `${key}.json`);
  const now = Date.now();
  const cached = shardCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.items.find((item) => String(item?.id || "") === id) || null;
  }

  const st = await statFast(file);
  const mtimeMs = Number(st?.mtimeMs || 0);
  if (cached && (!mtimeMs || cached.mtimeMs === mtimeMs)) {
    shardCache.set(key, { ...cached, expiresAt: now + Math.min(LOOKUP_SHARD_CACHE_TTL_MS, 30_000) });
    return cached.items.find((item) => String(item?.id || "") === id) || null;
  }

  try {
    const parsed = JSON.parse(await readTextFast(file));
    const items = Array.isArray(parsed?.items) ? parsed.items.filter((item: any) => item && safeMediaId(item.id)) : [];
    shardCache.set(key, { expiresAt: now + LOOKUP_SHARD_CACHE_TTL_MS, mtimeMs, items });
    return items.find((item) => String(item?.id || "") === id) || null;
  } catch {
    if (cached) {
      shardCache.set(key, { ...cached, expiresAt: now + Math.min(LOOKUP_SHARD_CACHE_TTL_MS, 15_000) });
      return cached.items.find((item) => String(item?.id || "") === id) || null;
    }
    shardCache.set(key, { expiresAt: now + 15_000, mtimeMs, items: [] });
    return null;
  }
}
