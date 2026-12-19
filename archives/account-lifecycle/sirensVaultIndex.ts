import fs from "fs/promises";
import path from "path";
import { upsertSirensVaultFastEntries, writeSirensVaultFastIndexes } from "@/lib/sirensVaultFastIndex";
import { svBuildImportMetadata, svLooksLikeSourceSpam, svNormalizeDiscoveryTags, svPublicImportCaption, svPublicImportTitle } from "@/lib/svSourceScrub";
import { buildCanonicalVaultMetadata, type VaultAttribution, type VaultTaxonomy } from "@/lib/vaultCatalog";
import { LEGACY_VAULT_CATEGORY_HINTS } from "@/lib/adultTaxonomy";
import { resolveVaultMemberUploads } from "@/lib/vaultMemberIdentity";
import { withoutDeletionMedia } from '@/lib/accountDeletionVisibility';

export type SirensVaultEntryState = "ACTIVE" | "HIDDEN" | "DELETED";

export type SirensVaultEntry = {
  id: string;
  filename: string;
  title: string;
  caption: string;
  links?: string[];
  url: string;
  playbackUrl?: string;
  posterUrl?: string;
  thumbUrl?: string;
  hlsManifestUrl?: string;
  mime: string;
  kind: "video" | "image" | "file";
  tags: string[];
  categories: string[];
  createdAt: string;
  updatedAt: string;
  state: SirensVaultEntryState;
  filePath: string;
  sourcePath: string;
  size: number;
  source: string;
  storageLane?: "vault-permanent" | "site-temporary" | "evidence-hold";
  retentionMode?: "permanent" | "temporary" | "evidence";
  reviewState?: "NEW" | "APPROVED" | "HIDDEN" | "DELETED";
  siteCopyExpiresAt?: string;
  provider?: string;
  visionReviewedAt?: string;
  visionProvider?: string;
  visionModel?: string;
  visualSummary?: string;
  readableText?: string;
  watermarks?: string[];
  aiTags?: string[];
  visualStyle?: "real" | "3d-cartoon" | "";
  visualStyleConfidence?: number;
  visualStyleReviewedAt?: string;
  seoTitle?: string;
  seoDescription?: string;
  aiCollections?: string[];
  thumbnailHint?: string;
  submitterHandle?: string;
  uploaderProfileId?: string;
  pendingManifestName?: string;
  pendingManifestPath?: string;
  evidenceSavedPath?: string;
  importSourceUrl?: string;
  contentHash?: string;
  canonicalSourceId?: string;
  searchTags?: string[];
  attribution?: VaultAttribution;
  taxonomy?: VaultTaxonomy;
};

export type SirensVaultIndex = {
  version: number;
  generatedAt: string;
  items: SirensVaultEntry[];
};

const INDEX_CACHE_TTL_MS = Number(process.env.SV_VAULT_INDEX_CACHE_TTL_MS || 2_000);
const PUBLIC_INDEX_CACHE_TTL_MS = Number(process.env.SV_VAULT_PUBLIC_INDEX_CACHE_TTL_MS || 60_000);
const REPAIR_HIDDEN_CACHE_TTL_MS = 60_000;
const MEDIA_AUDIT_PATH = "/var/www/sirensvoid/web/storage/sirens-vault/health/media-audit-latest.json";
const MEDIA_FIXER_PATH = "/var/www/sirensvoid/web/storage/sirens-vault/health/media-fixer-latest.json";
const CLIENT_APP_HEALTH_PATH = "/var/www/sirensvoid/web/storage/sirens-vault/health/client-app-health-latest.json";
let indexCache:
  | {
      expiresAt: number;
      value: SirensVaultIndex;
    }
  | null = null;
let repairHiddenCache: { expiresAt: number; ids: Set<string> } | null = null;
let publicIndexCache:
  | {
      expiresAt: number;
      value: SirensVaultIndex;
    }
  | null = null;
let pendingFastIndexRebuild: ReturnType<typeof setTimeout> | null = null;
let pendingFastIndexPayload: { publicItems: any[]; generatedAt: string } | null = null;

export function isSirensVaultNewMedia(item: Partial<SirensVaultEntry> | null | undefined) {
  if (!item) return false;
  const review = String(item.reviewState || "").trim().toUpperCase();
  if (review === "NEW") return true;
  const categories = Array.isArray(item.categories) ? item.categories : [];
  const tags = Array.isArray(item.tags) ? item.tags : [];
  return categories.includes("newmedia") || tags.includes("newmedia");
}

function reviewStateForActiveItem(item: Partial<SirensVaultEntry>) {
  return isSirensVaultNewMedia(item) ? "NEW" : "APPROVED";
}

export const SIRENS_VAULT_CATEGORY_META = [
  { slug: "all", label: "All", blurb: "Everything inside Sirens Vault." },
  { slug: "newmedia", label: "New Media", blurb: "Fresh uploads that stay in the new-media lane until admin approves or deletes them." },
  { slug: "real", label: "Real", blurb: "Live-action and real-person Vault media." },
  { slug: "3dcartoon", label: "3D / Cartoon", blurb: "AI, 3D, anime, illustrated, game, and cartoon-styled Vault media." },
  { slug: "videos", label: "Videos", blurb: "Longer clips, scenes, and moving drops." },
  { slug: "images", label: "Pics", blurb: "Image sets, stills, and galleries." },
  { slug: "glamour", label: "Glamour", blurb: "Beauty shots, teasing poses, and soft-glam energy." },
  { slug: "lingerie", label: "Lingerie", blurb: "Lingerie looks, stockings, and dress-up drops." },
  { slug: "solo", label: "Solo", blurb: "Single-performer drops." },
  { slug: "couple", label: "Couples", blurb: "Two-person scenes and pair energy." },
  { slug: "group", label: "Group Sex", blurb: "Gangbangs, orgies, foursomes, and explicit multi-partner sex scenes." },
  { slug: "threesome", label: "Threesome", blurb: "Three-person scenes and 3-way chemistry." },
  { slug: "gay", label: "Gay", blurb: "Men-only and male-on-male scenes." },
  { slug: "lesbian", label: "Lesbian", blurb: "Two-girl scenes and girl-girl energy." },
  { slug: "amateur", label: "Amateur", blurb: "Raw, homemade, direct energy." },
  { slug: "milf", label: "Milf", blurb: "Mature-coded and milf-coded drops." },
  { slug: "pov", label: "POV", blurb: "Point-of-view style drops." },
  { slug: "oral", label: "Oral", blurb: "Oral-focused drops." },
  { slug: "anal", label: "Anal", blurb: "Anal-coded scenes and tags." },
  { slug: "creampie", label: "Creampie", blurb: "Internal-finish and creampie-coded drops." },
  { slug: "fetish", label: "Fetish", blurb: "Niche tastes and fetish-coded uploads." },
  { slug: "bdsm", label: "BDSM", blurb: "Power play, bondage, and domination." },
  { slug: "rough", label: "Rough", blurb: "Harder-impact scenes and rougher energy." },
  { slug: "toy", label: "Toy", blurb: "Toy-focused and toy-assisted drops." },
  { slug: "roleplay", label: "Roleplay", blurb: "Scenario-driven scenes and fantasy setups." },
  { slug: "cam", label: "Cam", blurb: "Live-cam and streamer energy." },
  { slug: "public", label: "Public", blurb: "Public-exposure and voyeur-coded scenes." },
  { slug: "outdoor", label: "Outdoor", blurb: "Open-air scenes, car scenes, and outside energy." },
  { slug: "cosplay", label: "Cosplay", blurb: "Character looks and costume fantasy." },
  { slug: "trans", label: "Trans", blurb: "Trans-coded drops." },
  { slug: "ai", label: "AI", blurb: "Synthetic and AI-made media." },
  { slug: "comic", label: "Comic", blurb: "Illustrated and comic-style drops." },
  { slug: "animation", label: "Animation", blurb: "Animated scenes, cartoons, and stylized motion." },
  { slug: "promo", label: "Promo", blurb: "Ads, promos, banners, and branded hype drops." },
  { slug: "movie", label: "Movie", blurb: "Mainstream clips, cinematic frames, and scene extracts." },
  { slug: "gaming", label: "Gaming", blurb: "Game-related media, avatars, and streamer crossover drops." },
  { slug: "meme", label: "Meme", blurb: "Reaction posts, jokes, and meme-style drops." },
  { slug: "other", label: "Other", blurb: "Everything that does not cleanly fit the main rails." },
];

const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);
const BANNED_TAGS = new Set([
  "mnt",
  "storage",
  "storagebox",
  "svbox",
  "sirenbotpost",
  "sirensvoid",
  "web",
  "media",
  "porn",
  "file",
  "feeder",
  "mega",
  "link",
  "links",
  "leak",
  "leaks",
  "telegram",
  "ofmegalinks",
  "ofmdguide",
  "plugleaks",
  "plugleakshub",
]);
const EXPLICIT_PROMO_HINTS = ["promo", "advert", "ad", "sale", "offer", "sponsor", "sponsored", "banner"];
const SAFE_DISPLAY_CATEGORY_SLUGS = new Set([
  "newmedia",
  "real",
  "3dcartoon",
  "videos",
  "images",
  "glamour",
  "lingerie",
  "solo",
  "couple",
  "group",
  "amateur",
  "cam",
  "public",
  "outdoor",
  "cosplay",
  "ai",
  "comic",
  "animation",
  "promo",
  "movie",
  "gaming",
  "meme",
  "other",
]);
const BLOCKED_SAFETY_TEXT_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(teen|teens|teenage|underage|minor|minors|schoolgirl|schoolboy|barely legal|loli|shota)\b/gi, "adult"],
];
const LEGACY_CATEGORY_HINTS: Array<{ slug: string; hints: string[] }> = [
  { slug: "3dcartoon", hints: ["3d", "cartoon", "anime", "hentai", "toon", "animated", "animation", "comic", "manga", "ai", "render", "game", "gaming", "vr", "cgi"] },
  { slug: "real", hints: ["real", "amateur", "homemade", "live", "cam", "selfie", "model", "photo"] },
  { slug: "glamour", hints: ["glamour", "beauty", "model", "posing", "pinup"] },
  { slug: "lingerie", hints: ["lingerie", "bra", "panties", "stockings", "heels", "corset"] },
  { slug: "solo", hints: ["solo", "tease", "selfie", "masturb"] },
  { slug: "couple", hints: ["couple", "straight", "mf", "boygirl", "bgg"] },
  // `group` is deliberately strict. Generic words such as "group", "party"
  // and "multi" also describe community rooms, compilations and galleries.
  // Only explicit group-sex terminology may place media in this category.
  { slug: "group", hints: ["groupsex", "gangbang", "gangbanged", "orgy", "orgies", "foursome", "4some", "multipartner", "bukkake"] },
  { slug: "threesome", hints: ["threesome", "3some", "mmf", "ffm"] },
  { slug: "gay", hints: ["gay", "menonly", "maleonmale", "malemale"] },
  { slug: "lesbian", hints: ["lesbian", "gg", "girlgirl"] },
  { slug: "amateur", hints: ["amateur", "homemade", "real"] },
  { slug: "milf", hints: ["milf", "mature", "housewife", "mom"] },
  { slug: "pov", hints: ["pov", "pointofview"] },
  { slug: "oral", hints: ["oral", "blowjob", "bj", "deepthroat"] },
  { slug: "anal", hints: ["anal", "rimjob", "dp"] },
  { slug: "creampie", hints: ["creampie", "cream", "internal"] },
  { slug: "fetish", hints: ["fetish", "feet", "heels", "latex", "lingerie", "stockings"] },
  { slug: "bdsm", hints: ["bdsm", "bondage", "dom", "sub", "spank"] },
  { slug: "rough", hints: ["rough", "hard", "slap", "choke"] },
  { slug: "toy", hints: ["toy", "dildo", "vibrator", "plug"] },
  { slug: "roleplay", hints: ["roleplay", "teacher", "boss", "step", "uniform"] },
  { slug: "cam", hints: ["cam", "webcam", "livecam", "stream"] },
  { slug: "public", hints: ["public", "outside", "street", "voyeur"] },
  { slug: "outdoor", hints: ["outdoor", "beach", "car", "forest", "garden"] },
  { slug: "cosplay", hints: ["cosplay", "maid", "nurse", "schoolgirl", "costume"] },
  { slug: "trans", hints: ["trans", "tgirl", "ts"] },
  { slug: "ai", hints: ["ai", "grok", "flux", "render", "midjourney", "stable"] },
  // Hentai can be a video, still image, or comic. Only explicit sequential
  // media terms belong in the comic category.
  { slug: "comic", hints: ["comic", "manga", "doujin"] },
  { slug: "animation", hints: ["animation", "animated", "cartoon", "anime", "toon"] },
  { slug: "promo", hints: EXPLICIT_PROMO_HINTS },
  { slug: "movie", hints: ["movie", "film", "cinema", "scene", "netflix"] },
  { slug: "gaming", hints: ["gaming", "game", "gamer", "streamer", "twitch"] },
  { slug: "meme", hints: ["meme", "reaction", "shitpost", "joke"] },
];
const CATEGORY_HINTS: Array<{ slug: string; hints: string[] }> = Array.from(
  [...LEGACY_CATEGORY_HINTS, ...LEGACY_VAULT_CATEGORY_HINTS].reduce((map, entry) => {
    const current = map.get(entry.slug) || [];
    map.set(entry.slug, Array.from(new Set([...current, ...entry.hints])));
    return map;
  }, new Map<string, string[]>())
).map(([slug, hints]) => ({ slug, hints }));

function nowIso() {
  return new Date().toISOString();
}

function normalizeTag(raw: any): string {
  const next = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9_]+/g, "")
    .slice(0, 32);
  if (!next) return "";
  if (svLooksLikeSourceSpam(next)) return "";
  if (BANNED_TAGS.has(next)) return "";
  if (/^\d+$/.test(next)) return "";
  if (/^\d{4}$/.test(next)) return "";
  if (/^\d{1,2}t\d{1,2}$/.test(next)) return "";
  return next;
}

function uniqueTags(list: any[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list || []) {
    const next = normalizeTag(item);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
  }
  return out;
}

function normalizeLink(raw: any): string {
  const next = String(raw || "").trim().slice(0, 500);
  if (!next) return "";
  try {
    const parsed = new URL(next);
    if (!["http:", "https:"].includes(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function uniqueLinks(list: any[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list || []) {
    const next = normalizeLink(item);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    if (out.length >= 8) break;
  }
  return out;
}

function tokenize(raw: string): string[] {
  return uniqueTags(
    String(raw || "")
      .replace(/\.[^.]+$/g, " ")
      .replace(/[_\-.\\/]+/g, " ")
      .split(/\s+/g)
  );
}

function extname(name: string) {
  return path.extname(String(name || "")).toLowerCase();
}

function guessMime(name: string): string {
  const ext = extname(name);
  if (VIDEO_EXTS.has(ext)) {
    if (ext === ".webm") return "video/webm";
    if (ext === ".mov") return "video/quicktime";
    return "video/mp4";
  }
  if (IMAGE_EXTS.has(ext)) {
    if (ext === ".png") return "image/png";
    if (ext === ".webp") return "image/webp";
    if (ext === ".gif") return "image/gif";
    if (ext === ".avif") return "image/avif";
    return "image/jpeg";
  }
  return "application/octet-stream";
}

function kindFromMime(mime: string): "video" | "image" | "file" {
  const next = String(mime || "").toLowerCase();
  if (next.startsWith("video/")) return "video";
  if (next.startsWith("image/")) return "image";
  return "file";
}

function titleFromFilename(filename: string) {
  if (svLooksLikeSourceSpam(filename)) return "Sirens Vault New Media";
  const stopwords = new Set([
    "joinus",
    "join",
    "us",
    "visit",
    "for",
    "more",
    "onlyshare",
    "onlyshareio",
    "com",
    "telegram",
    "720p",
    "1080p",
    "480p",
    "360p",
    "mp4",
    "mov",
    "webm",
    "mkv",
    "avi",
  ]);
  let base = path.basename(String(filename || "")).replace(/\.[^.]+$/g, "");
  let prev = "";
  while (base && base !== prev) {
    prev = base;
    base = base
      .replace(/^\d{4}-\d{2}-\d{2}[Tt]\d{2}-\d{2}-\d{2}-\d{3}Z-/i, "")
      .replace(/^\d{4}-\d{2}-\d{2}[Tt]\d{2}-\d{2}-\d{2}-\d{3}Z/i, "")
      .replace(/^[a-f0-9]{8}-/i, "")
      .replace(/^[a-f0-9]{4,}-/i, "");
  }
  const words = base
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./-]+/g, " ")
    .split(/[^a-z0-9]+/i)
    .map((word) => word.toLowerCase())
    .filter((word) => {
      if (!word || stopwords.has(word)) return false;
      if (/^\d+$/.test(word)) return false;
      if (/^[a-f0-9]{6,}$/i.test(word)) return false;
      if (word.length < 3 && !["ai", "pov"].includes(word)) return false;
      return true;
    });
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const word of words) {
    if (seen.has(word)) continue;
    seen.add(word);
    picked.push(word);
    if (picked.length >= 4) break;
  }
  const title = picked.map((word) => word.replace(/\b\w/g, (m) => m.toUpperCase())).join(" / ");
  return title.slice(0, 80) || "Sirens Vault drop";
}

function looksMachineText(raw: any) {
  const value = String(raw || "").trim();
  if (!value) return true;
  if (/^\d{4}-\d{2}-\d{2}t/i.test(value)) return true;
  if (/^[a-z0-9_-]{20,}$/i.test(value)) return true;
  if (/^[a-z0-9_-]+\.[a-z0-9]{2,5}$/i.test(value)) return true;
  return false;
}

function stripGeneratedPrefixes(name: string) {
  let next = path.basename(String(name || "").trim());
  let prev = "";
  while (next && next !== prev) {
    prev = next;
    next = next.replace(/^\d{4}-\d{2}-\d{2}[Tt]\d{2}-\d{2}-\d{2}-\d{3}Z-/, "");
    next = next.replace(/^\d{4}-\d{2}-\d{2}[Tt]\d{2}-\d{2}-\d{2}-\d{3}Z/, "");
    next = next.replace(/^[a-f0-9]{8}-/i, "");
  }
  return next.trim();
}

export function isDerivativeLikeVaultFilename(name: string) {
  const base = stripGeneratedPrefixes(path.basename(String(name || ""))).toLowerCase();
  if (!base) return false;
  return /(?:^|[-_])(thumb|display|avatar|banner|poster|preview)(?:$|[-_.])/i.test(base);
}

function canonicalVaultBaseKey(raw: Partial<SirensVaultEntry> & { id?: string; filename?: string }) {
  const candidates = [
    path.basename(String(raw.filename || "").trim()),
    path.basename(String(raw.sourcePath || "").trim()),
    path.basename(String(raw.id || "").trim()),
  ];
  for (const candidate of candidates) {
    const stripped = stripGeneratedPrefixes(candidate);
    if (!stripped || isDerivativeLikeVaultFilename(stripped)) continue;
    return stripped.toLowerCase();
  }
  return "";
}

function categoriesFromTokens(tokens: string[], mime: string) {
  const out = new Set<string>();
  const kind = kindFromMime(mime);
  if (kind === "video") out.add("videos");
  if (kind === "image") out.add("images");
  for (const item of CATEGORY_HINTS) {
    if (item.hints.some((hint) => tokens.some((token) => token === normalizeTag(hint)))) {
      out.add(item.slug);
    }
  }
  return Array.from(out);
}

function categoryShouldPersist(slug: string, tokens: string[]) {
  if (slug === "group") {
    const proof = new Set(["groupsex", "gangbang", "gangbanged", "orgy", "orgies", "foursome", "4some", "multipartner", "bukkake"]);
    return tokens.some((token) => proof.has(token));
  }
  if (slug !== "promo") return true;
  return EXPLICIT_PROMO_HINTS.some((hint) => tokens.some((token) => token === normalizeTag(hint)));
}

function cleanSceneText(raw: any) {
  let next = String(raw || "").replace(/\s+/g, " ").trim();
  if (!next) return "";
  for (const [pattern, replacement] of BLOCKED_SAFETY_TEXT_REPLACEMENTS) {
    next = next.replace(pattern, replacement);
  }
  next = next
    .replace(/\b(explicit|graphic)\b/gi, "adult")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/([,.;!?]){2,}/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  return next;
}

function normalizeCollection(raw: any): string {
  const value = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9_ -]+/g, "")
    .replace(/[ _-]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return value;
}

function uniqueCollections(list: any[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list || []) {
    const next = normalizeCollection(item);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    if (out.length >= 8) break;
  }
  return out;
}

function defaultSeoDescription(title: string, caption: string, categories: string[]) {
  const bits = [caption, title]
    .map((item) => cleanSceneText(item))
    .filter(Boolean);
  const labels = categories
    .filter((slug) => SAFE_DISPLAY_CATEGORY_SLUGS.has(slug))
    .map((slug) => SIRENS_VAULT_CATEGORY_META.find((item) => item.slug === slug)?.label || slug)
    .slice(0, 4);
  const base = bits[0] || "Browse this Sirens Vault adult media drop on SirensVoid.";
  const tail = labels.length ? ` Related archive lanes: ${labels.join(", ")}.` : "";
  return `${base}${tail}`.slice(0, 180);
}

function defaultCaption(kind: "video" | "image" | "file", categories: string[]) {
  const lead = kind === "video" ? "Archived Sirens Vault video." : kind === "image" ? "Archived Sirens Vault pic." : "Archived Sirens Vault media.";
  const labels = categories
    .filter((slug) => SAFE_DISPLAY_CATEGORY_SLUGS.has(slug))
    .map((slug) => SIRENS_VAULT_CATEGORY_META.find((item) => item.slug === slug)?.label || slug)
    .filter(Boolean)
    .slice(0, 3);
  return labels.length ? `${lead} ${labels.join(" / ")}.` : lead;
}

function parseDateish(raw: any, fallback: Date) {
  const next = new Date(raw || fallback);
  return Number.isFinite(next.getTime()) ? next.toISOString() : fallback.toISOString();
}

function trimText(raw: any, max: number) {
  return String(raw || "").trim().slice(0, max);
}

function toPublicUrl(filename: string, explicitUrl?: string) {
  const next = String(explicitUrl || "").trim();
  if (next) return next;
  return `/api/media/file?id=${encodeURIComponent(filename)}`;
}

function sanitizeVaultSourcePath(filePath: string, sourcePath: string) {
  const safeFilePath = String(filePath || "").trim();
  const rawSourcePath = String(sourcePath || "").trim();
  if (!rawSourcePath) return safeFilePath;
  if (/\/sirenbotpost\/(?:inbox|inbox-compressed|completed|failed)\//i.test(rawSourcePath)) {
    return safeFilePath || rawSourcePath;
  }
  return rawSourcePath;
}

function mediaRootDefault() {
  if (process.platform === "win32") return path.join(process.cwd(), "storage", "vault-media");
  return "/mnt/svbox/sirensvoid/web/storage/vault-media";
}

function siteMediaRootDefault() {
  if (process.platform === "win32") return path.join(process.cwd(), "storage", "media");
  return "/mnt/svbox/sirensvoid/web/storage/media";
}

function indexPathDefault() {
  if (process.platform === "win32") return path.join(process.cwd(), "storage", "sirens-vault", "index.json");
  return "/var/www/sirensvoid/web/storage/sirens-vault/index.json";
}

export function getSirensVaultMediaRoot() {
  return String(process.env.SV_VAULT_MEDIA_DIR || mediaRootDefault());
}

export function getSirensVaultSiteMediaRoot() {
  return String(process.env.MEDIA_ROOT || siteMediaRootDefault());
}

export function getSirensVaultIndexPath() {
  return String(process.env.SV_VAULT_INDEX_PATH || indexPathDefault());
}

export function getSirensVaultPublicIndexPath() {
  return String(
    process.env.SV_VAULT_PUBLIC_INDEX_PATH ||
      path.join(path.dirname(getSirensVaultIndexPath()), "public-index.json")
  );
}

function safeResolveUnder(root: string, targetPath: string) {
  const full = String(targetPath || "").trim();
  if (!full) return "";
  const resolvedRoot = path.resolve(root);
  const test = path.resolve(full);
  return test === resolvedRoot || test.startsWith(resolvedRoot + path.sep) ? test : "";
}

function isPathUnderSirensVaultMediaRoot(targetPath: string) {
  return Boolean(safeResolveUnder(getSirensVaultMediaRoot(), targetPath));
}

async function ensureParent(filePath: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

function normalizeEntry(raw: Partial<SirensVaultEntry> & { id?: string; filename?: string }) {
  const filename = String(raw.filename || raw.id || "").trim();
  const id = String(raw.id || filename).trim();
  const mime = String(raw.mime || guessMime(filename));
  const kind = kindFromMime(mime);
  const metadata = svBuildImportMetadata({
    title: raw.title,
    caption: raw.caption,
    text: [(raw as any).seoTitle, (raw as any).seoDescription, raw.caption, raw.title].filter(Boolean).join(" "),
    sourceUrl: (raw as any).importSourceUrl,
    sourceHandle: (raw as any).submitterHandle,
    tags: raw.tags,
    categories: raw.categories,
    filename,
    mime,
    fallbackTitle: titleFromFilename(filename),
    fallbackCaption: defaultCaption(kind, Array.isArray(raw.categories) ? raw.categories : []),
  });
  const categoryTokens = tokenize(
    [
      filename,
      raw.title,
      raw.caption,
      metadata.caption,
      ...(metadata.tags || []),
    ]
      .filter(Boolean)
      .join(" ")
  );
  const tagTokens = uniqueTags([
    ...svNormalizeDiscoveryTags([
      metadata.tags,
      raw.tags,
      (raw as any).aiTags,
      raw.title,
      raw.caption,
      (raw as any).seoTitle,
      (raw as any).seoDescription,
      (raw as any).visualSummary,
      (raw as any).readableText,
      (raw as any).watermarks,
    ], 24),
    ...tokenize(filename).slice(0, 4),
  ]);
  const categories = uniqueTags([...(raw.categories || []), ...categoriesFromTokens(categoryTokens, mime)])
    .filter((slug) => categoryShouldPersist(slug, categoryTokens));
  const tags = uniqueTags([
    "sirensvault",
    "vault",
    "vaultfeed",
    kind === "video" ? "video" : kind === "image" ? "image" : "media",
    ...categories,
    ...(raw.tags || []),
    ...tagTokens.slice(0, 8),
  ]);
  const createdFallback = raw.createdAt ? new Date(String(raw.createdAt)) : new Date();
  const createdAt = parseDateish(raw.createdAt, createdFallback);
  const updatedAt = parseDateish(raw.updatedAt, new Date());
  const title = trimText(svPublicImportTitle(cleanSceneText(raw.title), metadata.title || titleFromFilename(filename)), 80) || "Sirens Vault New Media";
  const caption = trimText(svPublicImportCaption(cleanSceneText(raw.caption), metadata.caption || defaultCaption(kind, categories)), 220) || "New media in Sirens Vault.";
  const seoTitle = trimText(svPublicImportTitle(cleanSceneText((raw as any).seoTitle), metadata.seoTitle || title), 90) || title;
  const seoDescription = trimText(svPublicImportCaption(cleanSceneText((raw as any).seoDescription), metadata.seoDescription || defaultSeoDescription(title, caption, categories)), 180);
  const aiCollections = uniqueCollections(Array.isArray((raw as any).aiCollections) ? (raw as any).aiCollections : []);
  const aiTags = uniqueTags(Array.isArray((raw as any).aiTags) ? (raw as any).aiTags : []);
  const watermarks = uniqueTags(Array.isArray((raw as any).watermarks) ? (raw as any).watermarks : []);
  const visualSummary = trimText(cleanSceneText((raw as any).visualSummary), 700);
  const readableText = trimText(cleanSceneText((raw as any).readableText), 260);
  const thumbnailHint = trimText(cleanSceneText((raw as any).thumbnailHint), 120);
  const links = uniqueLinks(raw.links || []);
  const filePath = String(raw.filePath || "").trim();
  const sourcePath = sanitizeVaultSourcePath(filePath, String(raw.sourcePath || ""));
  const playbackUrl = String((raw as any).playbackUrl || (raw as any).lead?.url || "").trim();
  const posterUrl = String((raw as any).posterUrl || (raw as any).lead?.posterUrl || "").trim();
  const thumbUrl = String((raw as any).thumbUrl || (raw as any).thumbnailUrl || (raw as any).lead?.thumbUrl || posterUrl).trim();
  const hlsManifestUrl = String((raw as any).hlsManifestUrl || (raw as any).hlsManifest || (raw as any).lead?.hlsManifestUrl || "").trim();
  const canonical = buildCanonicalVaultMetadata({ ...raw, tags, categories, title, caption, filename, mime, kind });

  return {
    id,
    filename,
    title,
    caption,
    links,
    url: toPublicUrl(filename, raw.url),
    playbackUrl: playbackUrl || toPublicUrl(filename, raw.url),
    posterUrl,
    thumbUrl,
    hlsManifestUrl,
    mime,
    kind,
    tags,
    categories,
    createdAt,
    updatedAt,
    state: (raw.state || "ACTIVE") as SirensVaultEntryState,
    filePath,
    sourcePath,
    size: Number(raw.size || 0),
    source: String(raw.source || "archive"),
    storageLane: (raw.storageLane || "vault-permanent") as SirensVaultEntry["storageLane"],
    retentionMode: (raw.retentionMode || "permanent") as SirensVaultEntry["retentionMode"],
    reviewState: (raw.reviewState || (categories.includes("newmedia") ? "NEW" : "APPROVED")) as SirensVaultEntry["reviewState"],
    siteCopyExpiresAt: String(raw.siteCopyExpiresAt || ""),
    provider: String(raw.provider || ""),
    visionReviewedAt: String(raw.visionReviewedAt || ""),
    visionProvider: String((raw as any).visionProvider || ""),
    visionModel: String((raw as any).visionModel || ""),
    visualSummary,
    readableText,
    watermarks,
    aiTags,
    visualStyle: (String((raw as any).visualStyle || "").trim() === "3d-cartoon" ? "3d-cartoon" : String((raw as any).visualStyle || "").trim() === "real" ? "real" : "") as SirensVaultEntry["visualStyle"],
    visualStyleConfidence: Math.max(0, Math.min(100, Number((raw as any).visualStyleConfidence || 0))),
    visualStyleReviewedAt: String((raw as any).visualStyleReviewedAt || ""),
    seoTitle,
    seoDescription,
    aiCollections,
    thumbnailHint,
    submitterHandle: String((raw as any).submitterHandle || ""),
    uploaderProfileId: String((raw as any).uploaderProfileId || ""),
    pendingManifestName: String((raw as any).pendingManifestName || ""),
    pendingManifestPath: String((raw as any).pendingManifestPath || ""),
    evidenceSavedPath: String((raw as any).evidenceSavedPath || ""),
    importSourceUrl: String((raw as any).importSourceUrl || ""),
    contentHash: String((raw as any).contentHash || (raw as any).sha256 || (raw as any).fileHash || "").slice(0,160),
    canonicalSourceId: String((raw as any).canonicalSourceId || "").slice(0,300),
    searchTags: canonical.searchTags,
    attribution: canonical.attribution,
    taxonomy: canonical.taxonomy,
  } satisfies SirensVaultEntry;
}

function captionScore(raw: string) {
  const value = String(raw || "").trim();
  if (!value) return 0;
  let score = Math.min(60, value.length);
  if (/^archived sirens vault/i.test(value)) score -= 20;
  if (/^fresh sirens vault drop/i.test(value)) score -= 12;
  return score;
}

function entryQualityScore(entry: SirensVaultEntry) {
  let score = 0;
  if (String(entry.state || "").toUpperCase() === "ACTIVE") score += 100;
  if (String(entry.visionReviewedAt || "").trim()) score += 90;
  if (String(entry.visualSummary || "").trim()) score += 40;
  if ((entry.aiTags || []).length) score += 20;
  if (String(entry.provider || "").trim() && !["heuristic", "unknown"].includes(String(entry.provider || "").trim().toLowerCase())) score += 70;
  if (!looksMachineText(entry.title)) score += 30;
  if (captionScore(entry.caption) > 12) score += 20;
  score += Math.min(60, (entry.categories || []).length * 10);
  score += Math.min(40, (entry.tags || []).length * 2);
  if (String(entry.source || "").trim().toLowerCase() === "feeder") score += 18;
  if (isPathUnderSirensVaultMediaRoot(entry.filePath)) score += 14;
  if (String(entry.kind || "") === "video") score += 4;
  if (isDerivativeLikeVaultFilename(entry.filename)) score -= 1000;
  return score;
}

function chooseBetterEntry(a: SirensVaultEntry, b: SirensVaultEntry) {
  const scoreA = entryQualityScore(a);
  const scoreB = entryQualityScore(b);
  if (scoreA !== scoreB) return scoreB > scoreA ? b : a;
  const updatedA = new Date(String(a.updatedAt || a.createdAt || 0)).getTime() || 0;
  const updatedB = new Date(String(b.updatedAt || b.createdAt || 0)).getTime() || 0;
  if (updatedA !== updatedB) return updatedB > updatedA ? b : a;
  const createdA = new Date(String(a.createdAt || 0)).getTime() || 0;
  const createdB = new Date(String(b.createdAt || 0)).getTime() || 0;
  if (createdA !== createdB) return createdB > createdA ? b : a;
  return String(b.id || "").localeCompare(String(a.id || "")) > 0 ? b : a;
}

function mergeDuplicateGroup(items: SirensVaultEntry[]) {
  if (!items.length) return [];
  const winnerSeed = items.reduce((best, item) => chooseBetterEntry(best, item));
  const merged = items.reduce((acc, item) => {
    const betterTitle = !looksMachineText(item.title) && looksMachineText(acc.title);
    const betterCaption = captionScore(item.caption) > captionScore(acc.caption);
    return {
      ...acc,
      title: betterTitle ? item.title : acc.title,
      caption: betterCaption ? item.caption : acc.caption,
      tags: uniqueTags([...(acc.tags || []), ...(item.tags || [])]),
      categories: uniqueTags([...(acc.categories || []), ...(item.categories || [])]),
      createdAt: String(new Date(Math.max(new Date(String(acc.createdAt || 0)).getTime() || 0, new Date(String(item.createdAt || 0)).getTime() || 0)).toISOString()),
      updatedAt: String(new Date(Math.max(new Date(String(acc.updatedAt || 0)).getTime() || 0, new Date(String(item.updatedAt || 0)).getTime() || 0)).toISOString()),
      provider:
        entryQualityScore(item) > entryQualityScore(acc) && String(item.provider || "").trim()
          ? String(item.provider || "")
          : String(acc.provider || ""),
      visionProvider:
        String(acc.visionProvider || "").trim() || String(item.visionProvider || "").trim(),
      visionModel:
        String(acc.visionModel || "").trim() || String(item.visionModel || "").trim(),
      visualSummary:
        String(acc.visualSummary || "").trim() || String(item.visualSummary || "").trim(),
      readableText:
        String(acc.readableText || "").trim() || String(item.readableText || "").trim(),
      watermarks: uniqueTags([...(acc.watermarks || []), ...(item.watermarks || [])]),
      aiTags: uniqueTags([...(acc.aiTags || []), ...(item.aiTags || [])]),
      seoTitle:
        String(acc.seoTitle || "").trim() || String(item.seoTitle || "").trim(),
      seoDescription:
        String(acc.seoDescription || "").trim() || String(item.seoDescription || "").trim(),
      aiCollections: uniqueCollections([...(acc.aiCollections || []), ...(item.aiCollections || [])]),
      thumbnailHint:
        String(acc.thumbnailHint || "").trim() || String(item.thumbnailHint || "").trim(),
      submitterHandle:
        String(acc.submitterHandle || "").trim() || String(item.submitterHandle || "").trim(),
      pendingManifestName:
        String(acc.pendingManifestName || "").trim() || String(item.pendingManifestName || "").trim(),
      pendingManifestPath:
        String(acc.pendingManifestPath || "").trim() || String(item.pendingManifestPath || "").trim(),
      evidenceSavedPath:
        String(acc.evidenceSavedPath || "").trim() || String(item.evidenceSavedPath || "").trim(),
      visionReviewedAt:
        String(item.visionReviewedAt || "").trim() && !String(acc.visionReviewedAt || "").trim()
          ? String(item.visionReviewedAt || "")
          : String(acc.visionReviewedAt || ""),
      storageLane: String(acc.storageLane || "").trim()
        ? acc.storageLane
        : item.storageLane,
      retentionMode: String(acc.retentionMode || "").trim()
        ? acc.retentionMode
        : item.retentionMode,
      reviewState:
        String(acc.reviewState || "").trim() === "NEW" || String(item.reviewState || "").trim() === "NEW"
          ? "NEW"
          : (String(acc.reviewState || item.reviewState || "APPROVED") as SirensVaultEntry["reviewState"]),
      siteCopyExpiresAt:
        String(acc.siteCopyExpiresAt || "").trim() ||
        String(item.siteCopyExpiresAt || "").trim(),
    } satisfies SirensVaultEntry;
  }, winnerSeed);

  const losers = items
    .filter((item) => item.id !== winnerSeed.id)
    .map((item) => ({
      ...item,
      state: (item.state === "DELETED" ? "DELETED" : "HIDDEN") as SirensVaultEntryState,
    }));

  return [merged, ...losers];
}

function compactSirensVaultItems(items: SirensVaultEntry[]) {
  const normalized = (items || []).map((item) => normalizeEntry(item));
  const derivativeHandled = normalized.map((item) =>
    isDerivativeLikeVaultFilename(item.filename) && item.state !== "DELETED"
      ? { ...item, state: "HIDDEN" as SirensVaultEntryState }
      : item
  );

  const groups = new Map<string, SirensVaultEntry[]>();
  for (const item of derivativeHandled) {
    const key =
      item.state === "DELETED" || isDerivativeLikeVaultFilename(item.filename)
        ? ""
        : canonicalVaultBaseKey(item);
    if (!key) {
      groups.set(`id:${item.id}`, [item]);
      continue;
    }
    const bucket = groups.get(key) || [];
    bucket.push(item);
    groups.set(key, bucket);
  }

  const compacted = Array.from(groups.values())
    .flatMap((group) => mergeDuplicateGroup(group))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  return compacted;
}

export async function readSirensVaultIndex(): Promise<SirensVaultIndex> {
  const now = Date.now();
  if (indexCache && indexCache.expiresAt > now) {
    return indexCache.value;
  }

  const filePath = getSirensVaultIndexPath();
  try {
    let raw = await fs.readFile(filePath, "utf8");
    if (!String(raw || "").trim()) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      raw = await fs.readFile(filePath, "utf8");
    }
    const parsed = JSON.parse(raw);
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
    const items = rawItems
      .filter((item: any) => item && typeof item === "object" && String(item.id || item.filename || "").trim())
      .sort((a: SirensVaultEntry, b: SirensVaultEntry) => String(b.createdAt).localeCompare(String(a.createdAt))) as SirensVaultEntry[];
    const value = {
      version: Number(parsed?.version || 1),
      generatedAt: String(parsed?.generatedAt || nowIso()),
      items,
    };
    indexCache = {
      expiresAt: now + INDEX_CACHE_TTL_MS,
      value,
    };
    return value;
  } catch {
    const value = {
      version: 1,
      generatedAt: nowIso(),
      items: [],
    };
    indexCache = {
      expiresAt: now + INDEX_CACHE_TTL_MS,
      value,
    };
    return value;
  }
}

export async function readSirensVaultPublicIndex(): Promise<SirensVaultIndex> {
  const now = Date.now();
  if (publicIndexCache && publicIndexCache.expiresAt > now) {
    return withoutDeletionMedia(publicIndexCache.value);
  }

  try {
    const raw = await fs.readFile(getSirensVaultPublicIndexPath(), "utf8");
    const parsed = JSON.parse(raw);
    const items = (Array.isArray(parsed?.items) ? parsed.items : [])
      .filter((item: any) => item && typeof item === "object" && String(item.id || item.filename || "").trim())
      .sort((a: SirensVaultEntry, b: SirensVaultEntry) => String(b.createdAt).localeCompare(String(a.createdAt))) as SirensVaultEntry[];
    const value = {
      version: Number(parsed?.version || 1),
      generatedAt: String(parsed?.generatedAt || nowIso()),
      items,
    };
    publicIndexCache = { expiresAt: now + PUBLIC_INDEX_CACHE_TTL_MS, value };
    return withoutDeletionMedia(value);
  } catch {
    return withoutDeletionMedia(await readSirensVaultIndex());
  }
}

function repairAuditId(raw: any) {
  const value =
    typeof raw === "string"
      ? raw
      : String(raw?.id || raw?.mediaId || raw?.itemId || raw?.filename || raw?.file || raw?.path || raw?.sourcePath || "");
  const clean = path.basename(String(value || "").trim());
  if (!clean || clean.includes("..") || clean.includes("/") || clean.includes("\\") || clean.includes("\0")) return "";
  return clean;
}

function addRepairAuditId(ids: Set<string>, raw: any) {
  const id = repairAuditId(raw);
  if (!id) return;
  ids.add(id);

  const base = id.replace(/-hls-master\.m3u8$/i, "").replace(/-(thumb|poster)\.(jpg|jpeg|png|webp)$/i, "");
  if (base && base !== id) {
    ids.add(base);
    for (const ext of [".mp4", ".webm", ".mov", ".m4v"]) ids.add(`${base}${ext}`);
  }
}

export async function readSirensVaultRepairHiddenIds() {
  const now = Date.now();
  if (repairHiddenCache && repairHiddenCache.expiresAt > now) return repairHiddenCache.ids;

  const ids = new Set<string>();
  try {
    const parsed = JSON.parse(await fs.readFile(MEDIA_AUDIT_PATH, "utf8"));
    const samples = parsed?.samples && typeof parsed.samples === "object" ? parsed.samples : {};
    for (const key of ["missingSource", "failedPoster"]) {
      const rows = Array.isArray(samples?.[key]) ? samples[key] : [];
      for (const row of rows) addRepairAuditId(ids, row);
    }
  } catch {
    // No audit file means there is no automatic repair quarantine yet.
  }

  try {
    const parsed = JSON.parse(await fs.readFile(MEDIA_FIXER_PATH, "utf8"));
    const rows = Array.isArray(parsed?.samples?.clientMediaFailures)
      ? parsed.samples.clientMediaFailures
      : [];
    for (const row of rows) {
      if (row?.needsRepair !== false && row?.existsInAppMedia !== true) addRepairAuditId(ids, row);
    }
  } catch {
    // The fixer report is optional; source and client audits still provide quarantine data.
  }

  try {
    const parsed = JSON.parse(await fs.readFile(CLIENT_APP_HEALTH_PATH, "utf8"));
    const rows = Array.isArray(parsed?.quarantineIds) ? parsed.quarantineIds : [];
    for (const row of rows) addRepairAuditId(ids, row);
  } catch {
    // Client-side media failures are optional; audit data still handles source-broken files.
  }

  repairHiddenCache = { expiresAt: now + REPAIR_HIDDEN_CACHE_TTL_MS, ids };
  return ids;
}

export async function isSirensVaultRepairHidden(id: string) {
  return (await readSirensVaultRepairHiddenIds()).has(repairAuditId(id));
}

async function writeSirensVaultIndexFile(index: SirensVaultIndex, assumeCompacted = false, fastShardIds: string[] = []) {
  const filePath = getSirensVaultIndexPath();
  await ensureParent(filePath);
  const compacted = assumeCompacted
    ? (index.items || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    : compactSirensVaultItems(index.items || []);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const generatedAt = index.generatedAt || nowIso();
  await fs.writeFile(tempPath, JSON.stringify({ version: 1, generatedAt, items: compacted }), "utf8");
  await fs.rename(tempPath, filePath);
  await writeSirensVaultPublicIndex(compacted, generatedAt, fastShardIds).catch((error) => {
    console.error("[sirens-vault] public index write failed", error);
  });
  if (fastShardIds.length) {
    const changed = new Set(fastShardIds);
    const searchEntries = compacted.filter((item) => changed.has(item.id));
    void import("@/lib/vaultSearchIndex")
      .then(({ upsertVaultSearchEntries }) => upsertVaultSearchEntries(searchEntries))
      .catch((error) => console.error("[sirens-vault] search index sync failed", error));
  }
  indexCache = {
    expiresAt: Date.now() + INDEX_CACHE_TTL_MS,
    value: {
      version: 1,
      generatedAt,
      items: compacted,
    },
  };
}

function scheduleFullFastIndexRebuild(publicItems: any[], generatedAt: string) {
  pendingFastIndexPayload = { publicItems, generatedAt };
  if (pendingFastIndexRebuild) return;

  pendingFastIndexRebuild = setTimeout(() => {
    const payload = pendingFastIndexPayload;
    pendingFastIndexPayload = null;
    pendingFastIndexRebuild = null;
    if (!payload) return;
    void writeSirensVaultFastIndexes(payload.publicItems, payload.generatedAt).catch((error) => {
      console.error("[sirens-vault] background fast index rebuild failed", error);
    });
  }, 250);

  if (typeof (pendingFastIndexRebuild as any).unref === "function") {
    (pendingFastIndexRebuild as any).unref();
  }
}

function toPublicVaultEntry(item: SirensVaultEntry) {
  const itemAny = item as any;
  return {
    id: item.id,
    contentHash: item.contentHash || "",
    canonicalSourceId: item.canonicalSourceId || "",
    title: item.title,
    caption: item.caption,
    url: item.url || undefined,
    playbackUrl: itemAny.playbackUrl || item.url || undefined,
    posterUrl: itemAny.posterUrl || undefined,
    thumbUrl: itemAny.thumbUrl || undefined,
    hlsManifestUrl: itemAny.hlsManifestUrl || undefined,
    mime: item.mime,
    kind: item.kind,
    tags: item.tags,
    categories: item.categories,
    seoTitle: item.seoTitle || "",
    seoDescription: item.seoDescription || "",
    aiCollections: item.aiCollections || [],
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    state: item.state,
    size: Number(itemAny.size || 0),
    source: itemAny.source || "",
    uploaderProfileId: item.uploaderProfileId || "",
    reviewState: item.reviewState,
    visualStyle: itemAny.visualStyle || "",
    visualSummary: itemAny.visualSummary || "",
    readableText: itemAny.readableText || "",
    watermarks: itemAny.watermarks || [],
    aiTags: itemAny.aiTags || [],
    searchTags: itemAny.searchTags || [],
    taxonomy: itemAny.taxonomy || undefined,
    attribution: itemAny.attribution || undefined,
    visionReviewedAt: itemAny.visionReviewedAt || "",
    visionProvider: itemAny.visionProvider || "",
    thumbnailHint: itemAny.thumbnailHint || "",
    submitterHandle: itemAny.submitterHandle || "",
    cdnUrl: itemAny.cdnUrl || undefined,
    cdnPosterUrl: itemAny.cdnPosterUrl || undefined,
    cdnThumbUrl: itemAny.cdnThumbUrl || undefined,
    cdnHlsManifestUrl: itemAny.cdnHlsManifestUrl || undefined,
  };
}

async function writeSirensVaultPublicIndex(items: SirensVaultEntry[], generatedAt: string, fastShardIds: string[] = []) {
  const filePath = getSirensVaultPublicIndexPath();
  await ensureParent(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const publicItems = (items || []).map((item) => toPublicVaultEntry(item));
  await fs.writeFile(tempPath, JSON.stringify({ version: 1, generatedAt, items: publicItems }), "utf8");
  await fs.rename(tempPath, filePath);
  await writeSirensVaultFastIndexes(publicItems, generatedAt, { shardIds: fastShardIds }).catch((error) => {
    console.error("[sirens-vault] fast index write failed", error);
  });
  if (fastShardIds.length) scheduleFullFastIndexRebuild(publicItems, generatedAt);
}

export async function writeSirensVaultIndex(index: SirensVaultIndex) {
  await writeSirensVaultIndexFile(index, false);
}

// Maintenance migrations have already normalized every row and must not pay
// the full normalizer cost a second time. Callers are responsible for sorting
// and exact-identity compaction before using this entry point.
export async function writePreparedSirensVaultIndex(index: SirensVaultIndex) {
  await writeSirensVaultIndexFile(index, true);
}

async function resolveIncomingMemberUploads(entries: Array<Partial<SirensVaultEntry>>) {
  return resolveVaultMemberUploads(entries || [], async (handles) => {
    try {
      const { prisma } = await import("@/lib/prisma");
      return await prisma.profile.findMany({
        where: { handle: { in: handles, mode: "insensitive" }, isBanned: false, isShadowbanned: false },
        select: { id: true, handle: true },
      });
    } catch {
      // Publication need not invent an identity when lookup is unavailable.
      console.warn("[vault] Member lookup unavailable; no username attached to incoming batch");
      return [];
    }
  });
}

export async function upsertSirensVaultEntries(entries: Array<Partial<SirensVaultEntry>>) {
  entries = await resolveIncomingMemberUploads(entries);
  const index = await readSirensVaultIndex();
  const map = new Map(index.items.map((item) => [item.id, item]));
  const changedIds: string[] = [];

  for (const raw of entries || []) {
    const normalized = normalizeEntry(raw);
    if (!normalized.id || !normalized.filename || isDerivativeLikeVaultFilename(normalized.filename)) continue;
    changedIds.push(normalized.id);
    const prev = map.get(normalized.id);
    map.set(normalized.id, {
      ...prev,
      ...normalized,
      state: normalized.state || prev?.state || "ACTIVE",
      tags: uniqueTags([...(prev?.tags || []), ...(normalized.tags || [])]),
      categories: uniqueTags([...(prev?.categories || []), ...(normalized.categories || [])]),
      updatedAt: nowIso(),
      createdAt: prev?.createdAt || normalized.createdAt,
    });
  }

  const items = compactSirensVaultItems(Array.from(map.values()));
  const next = { version: 1, generatedAt: nowIso(), items };
  await writeSirensVaultIndexFile(next, true, changedIds);
  return next;
}

export async function upsertSirensVaultEntriesFast(entries: Array<Partial<SirensVaultEntry>>) {
  entries = await resolveIncomingMemberUploads(entries);
  const generatedAt = nowIso();
  const normalized = (entries || [])
    .map((raw) => normalizeEntry(raw))
    .filter((entry) => entry.id && entry.filename && !isDerivativeLikeVaultFilename(entry.filename));
  const publicItems = normalized.map((entry) => toPublicVaultEntry(entry));
  const result = await upsertSirensVaultFastEntries(publicItems, generatedAt);
  void import("@/lib/vaultSearchIndex")
    .then(({ upsertVaultSearchEntries }) => upsertVaultSearchEntries(normalized))
    .catch((error) => console.error("[sirens-vault] fast search index sync failed", error));
  return {
    version: 1,
    generatedAt,
    items: normalized,
    total: result.total,
    ingested: result.ingested,
    mode: "fast-overlay",
  };
}

export async function setSirensVaultEntryState(id: string, state: SirensVaultEntryState) {
  const index = await readSirensVaultIndex();
  let found = false;
  const existing = index.items.find((item) => item.id === id);
  const items: SirensVaultEntry[] = index.items.map((item): SirensVaultEntry => {
    if (item.id !== id) return item;
    found = true;
    const reviewState: SirensVaultEntry["reviewState"] =
      state === "HIDDEN"
        ? "HIDDEN"
        : state === "ACTIVE"
          ? reviewStateForActiveItem(item)
          : item.reviewState;
    return { ...item, state, reviewState, updatedAt: nowIso() };
  });
  if (!found) throw new Error("NOT_FOUND");
  const next = { version: 1, generatedAt: nowIso(), items };
  await writeSirensVaultIndexFile(next, false, idsFromEntry(existing || { id }));
  return next.items.find((item) => item.id === id) || null;
}

export async function approveSirensVaultEntry(id: string) {
  const index = await readSirensVaultIndex();
  let found = false;
  const existing = index.items.find((item) => item.id === id);
  const pendingUpload = Boolean(existing?.pendingManifestName || existing?.pendingManifestPath);
  if (pendingUpload && existing) {
    await publishPendingManifest(existing);
  }
  const items: SirensVaultEntry[] = index.items.map((item): SirensVaultEntry => {
    if (item.id !== id) return item;
    found = true;
    const nextState: SirensVaultEntryState = pendingUpload ? "HIDDEN" : "ACTIVE";
    return {
      ...item,
      state: nextState,
      reviewState: "APPROVED",
      tags: uniqueTags((item.tags || []).filter((tag) => tag !== "newmedia")),
      categories: uniqueTags((item.categories || []).filter((slug) => slug !== "newmedia")),
      updatedAt: nowIso(),
    };
  });
  if (!found) throw new Error("NOT_FOUND");
  const next = { version: 1, generatedAt: nowIso(), items };
  await writeSirensVaultIndexFile(next, false, idsFromEntry(existing || { id }));
  return next.items.find((item) => item.id === id) || null;
}

async function publishPendingManifest(item: SirensVaultEntry) {
  const manifestName = String(item.pendingManifestName || "").trim();
  const manifestPath = String(item.pendingManifestPath || "").trim();
  if (!manifestName && !manifestPath) return;

  const reviewDir = String(process.env.SV_VAULT_REVIEW_MANIFEST_DIR || "/mnt/feeder-storagebox/sirenbotpost/inbox-compressed/_vault-review").trim();
  const feederDir = String(process.env.SV_VAULT_FEEDER_MANIFEST_DIR || "/mnt/feeder-storagebox/sirenbotpost/inbox-compressed/_vault-manifests").trim();
  const source = manifestPath || path.join(reviewDir, manifestName);
  const base = path.basename(manifestName || source);
  if (!base || base.includes("\0")) return;
  const target = path.join(feederDir, base);

  await fs.mkdir(feederDir, { recursive: true });
  await fs.copyFile(source, target).catch(async (error: any) => {
    if (error?.code !== "ENOENT") throw error;
  });
}

export async function deleteSirensVaultEntry(id: string) {
  const index = await readSirensVaultIndex();
  const existing = index.items.find((item) => item.id === id);
  if (!existing) throw new Error("NOT_FOUND");

  const items: SirensVaultEntry[] = index.items.map((item): SirensVaultEntry =>
    item.id === id ? { ...item, state: "DELETED", reviewState: "DELETED", updatedAt: nowIso() } : item
  );
  const next = { version: 1, generatedAt: nowIso(), items };
  await writeSirensVaultIndexFile(next, false, idsFromEntry(existing));
  void deleteSirensVaultMediaFiles(existing).catch((error) => {
    console.error("[sirens-vault] background media cleanup failed", id, error);
  });
  return existing;
}

function idsFromEntry(entry: Partial<SirensVaultEntry> & { id?: string; filename?: string }) {
  const ids = new Set<string>();
  const add = (raw: any) => {
    const value = String(raw || "").trim();
    if (!value) return;
    const fromQuery = value.match(/[?&]id=([^&]+)/);
    const id = fromQuery ? decodeURIComponent(fromQuery[1] || "") : value;
    const base = path.basename(id);
    if (base && !base.includes("\0")) ids.add(base);
  };
  add(entry.id);
  add(entry.filename);
  add(entry.url);
  add(entry.filePath);
  add(entry.sourcePath);
  return Array.from(ids).filter((id) => !id.includes("/") && !id.includes("\\") && !id.includes(".."));
}

function mediaBase(id: string) {
  return String(id || "").replace(/\.[^.]+$/g, "");
}

function mediaFamilyMatch(name: string, ids: string[]) {
  if (ids.includes(name)) return true;
  for (const id of ids) {
    const base = mediaBase(id);
    if (!base) continue;
    if (name === `${base}-thumb.jpg` || name === `${base}-poster.jpg`) return true;
    if (name === `${base}-hls-master.m3u8`) return true;
    if (name.startsWith(`${base}-hls-`) && /\.(m3u8|ts)$/i.test(name)) return true;
    if (name.startsWith(`${base}-`) && /(?:thumb|poster|sprite|preview|wm)\.(?:jpe?g|png|webp|mp4)$/i.test(name)) return true;
  }
  return false;
}

function feederRoots() {
  const root = String(process.env.SV_FEEDER_ROOT || "/mnt/feeder-storagebox/sirenbotpost").trim();
  return ["inbox", "inbox-compressed", "completed", "duplicates", "failed", "failed-hls-junk"].map((dir) => path.join(root, dir));
}

async function unlinkIfAllowed(filePath: string, roots: string[]) {
  for (const root of roots) {
    const safe = safeResolveUnder(root, filePath);
    if (!safe) continue;
    try {
      const stat = await fs.stat(safe);
      if (!stat.isFile()) return false;
      await fs.unlink(safe);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function deleteSirensVaultMediaFiles(entry: Partial<SirensVaultEntry>) {
  const ids = idsFromEntry(entry);
  const mediaRoots = [getSirensVaultMediaRoot(), getSirensVaultSiteMediaRoot()];
  const roots = [...mediaRoots, ...feederRoots()].map((root) => path.resolve(root));
  const deleted: string[] = [];

  for (const raw of [entry.filePath, entry.sourcePath]) {
    const value = String(raw || "").trim();
    if (!value) continue;
    if (await unlinkIfAllowed(value, roots)) deleted.push(path.resolve(value));
  }

  for (const root of roots) {
    let names: string[] = [];
    try {
      names = await fs.readdir(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!mediaFamilyMatch(name, ids)) continue;
      const target = path.join(root, name);
      if (await unlinkIfAllowed(target, roots)) deleted.push(path.resolve(target));
    }
  }

  return Array.from(new Set(deleted));
}
