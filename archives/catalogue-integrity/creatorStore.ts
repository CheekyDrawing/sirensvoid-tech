import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import crypto from "crypto";
import { deleteMediaFileEverywhere } from "@/lib/adminMediaFiles";
import { cleanContentTitle } from "@/lib/contentTitle";
import { publicTags, publicText, publicTitle } from "@/lib/publicCatalog";
import { withFileTransaction } from "@/lib/fileTransaction";
import { sameComicIdentity } from "@/lib/publicationIdentity";

export type ContentKind = "ai" | "comic";
export type MediaType = "image" | "video" | null;

export type ContentItem = {
  id: string;
  kind: ContentKind;
  title: string;
  description: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;

  creatorProfileId?: string | null;
  creatorHandle?: string | null;
  creatorDisplayName?: string | null;
  creatorLastSeenIp?: string | null;
  creatorLastFingerprint?: string | null;
  creatorLastUserAgent?: string | null;

  coverUrl: string | null;
  mediaUrl: string | null;
  mediaUrls?: string[];
  mediaType: MediaType;
  pages: string[];
  pageCount: number;
  likeCount: number;
  viewCount: number;
  reportCount: number;
  commentCount: number;
  canonicalSourceUrl?: string | null;
  canonicalSourceId?: string | null;
  contentHash?: string | null;
  artistName?: string | null;
  artistAliases?: string[];
  attributionEvidence?: string[];
  collectionId?: string | null;
  collectionTitle?: string | null;
  partNumber?: number | null;
  partTitle?: string | null;
  totalParts?: number | null;
  clearanceState?: "QUARANTINED" | "CLEARED";
  legacyIds?: string[];
  deduplicated?: boolean;
};

export type ContentComment = {
  id: string;
  contentId: string;
  author: string;
  text: string;
  createdAt: string;
};

export type ContentReport = {
  id: string;
  contentId: string;
  reason: string;
  createdAt: string;

  reporterProfileId?: string | null;
  reporterHandle?: string | null;
  reporterDisplayName?: string | null;
  reporterIp?: string | null;
  reporterFingerprint?: string | null;
  reporterUserAgent?: string | null;
};

type StoreShape = {
  items: ContentItem[];
  comments: Record<string, ContentComment[]>;
  reports: ContentReport[];
};

const DATA_DIR = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "sv_creator_content.json");
const DELETED_FILE = path.join(DATA_DIR, "sv_creator_content_deleted.json");
const revisions = new WeakMap<object, string>();
const revision = (raw: string) => crypto.createHash("sha256").update(raw).digest("hex");
const withCreatorStoreTransaction = <T>(action: () => Promise<T>) => withFileTransaction(DATA_FILE, action);

type DeletedIdentity = { kind:string; keys:string[]; deletedAt:string };
async function readDeleted():Promise<DeletedIdentity[]> {
  try { const value=JSON.parse(await fsp.readFile(DELETED_FILE,"utf8")); return Array.isArray(value?.items)?value.items:[]; } catch { return []; }
}
function identityKeys(value:any) {
  return [...new Set([value?.canonicalSourceUrl,value?.canonicalSourceId,value?.contentHash,value?.coverUrl,value?.mediaUrl,...(value?.mediaUrls||[])]
    .map((x:any)=>String(x||"").trim().toLowerCase()).filter(Boolean))];
}
async function blockedIdentity(value:any) {
  const keys=new Set(identityKeys(value)); if(!keys.size)return false;
  return (await readDeleted()).some(row=>(row.keys||[]).some(key=>keys.has(String(key).toLowerCase())));
}
async function rememberDeleted(value:any) {
  const items=await readDeleted(); const keys=identityKeys(value); if(!keys.length)return;
  items.unshift({kind:String(value?.kind||""),keys,deletedAt:nowIso()});
  await fsp.writeFile(DELETED_FILE,JSON.stringify({version:1,items:items.slice(0,50000)},null,2),"utf8");
}

const CREATOR_MEDIA_ROOT_RAW = process.env.MEDIA_ROOT || process.env.UPLOADS_DIR || "/mnt/svbox/sirensvoid/web/storage/media";
const CREATOR_MEDIA_ROOT = path.isAbsolute(CREATOR_MEDIA_ROOT_RAW)
  ? CREATOR_MEDIA_ROOT_RAW
  : path.join(process.cwd(), CREATOR_MEDIA_ROOT_RAW);

function mediaApiUrl(id: string) {
  return `/api/media/file?id=${encodeURIComponent(id)}`;
}

function extractMediaIdFromUrl(u: string | null | undefined): string | null {
  const s = String(u || "").trim();
  if (!s) return null;

  const m = s.match(/[?&]id=([^&]+)/);
  if (m && m[1]) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }

  if (/^[a-zA-Z0-9._-]+$/.test(s)) return s;
  return null;
}

function nowIso() {
  return new Date().toISOString();
}

export function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

export function slugTags(input: string) {
  return input
    .split(/[,\s]+/)
    .map((x) => x.trim().replace(/^#/, "").toLowerCase())
    .filter(Boolean)
    .slice(0, 20);
}

async function ensureStore() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  // Missing mounted data is an outage, never permission to replace the catalogue.
  await fsp.access(DATA_FILE);
}

function normalizeItem(item: any): ContentItem {
  const mediaUrls = Array.isArray(item?.mediaUrls)
    ? item.mediaUrls.map((x: any) => String(x || "").trim()).filter(Boolean)
    : (item?.mediaUrl ? [String(item.mediaUrl).trim()] : []);

  return {
    id: String(item?.id || uid("legacy")),
    kind: item?.kind === "comic" ? "comic" : "ai",
    title: publicTitle(item?.title, item?.kind === "comic" ? "Comic" : "Untitled"),
    description: publicText(item?.description || ""),
    tags: publicTags(item?.tags, item?.kind === "comic" ? ["comic"] : []),
    createdAt: String(item?.createdAt || nowIso()),
    updatedAt: String(item?.updatedAt || item?.createdAt || nowIso()),

    creatorProfileId: item?.creatorProfileId ? String(item.creatorProfileId) : null,
    creatorHandle: item?.creatorHandle ? String(item.creatorHandle) : null,
    creatorDisplayName: item?.creatorDisplayName ? String(item.creatorDisplayName) : null,
    creatorLastSeenIp: item?.creatorLastSeenIp ? String(item.creatorLastSeenIp) : null,
    creatorLastFingerprint: item?.creatorLastFingerprint ? String(item.creatorLastFingerprint) : null,
    creatorLastUserAgent: item?.creatorLastUserAgent ? String(item.creatorLastUserAgent) : null,

    coverUrl: item?.coverUrl ? String(item.coverUrl) : (mediaUrls[0] || null),
    mediaUrl: item?.mediaUrl ? String(item.mediaUrl) : (mediaUrls[0] || null),
    mediaUrls,
    mediaType: item?.mediaType === "video" ? "video" : item?.mediaType === "image" ? "image" : null,
    pages: Array.isArray(item?.pages) ? item.pages.map((x: any) => String(x || "").trim()).filter(Boolean) : [],
    pageCount: Math.max(0, Number(item?.pageCount || 0) || 0),
    likeCount: Math.max(0, Number(item?.likeCount || 0) || 0),
    viewCount: Math.max(0, Number(item?.viewCount || 0) || 0),
    reportCount: Math.max(0, Number(item?.reportCount || 0) || 0),
    commentCount: Math.max(0, Number(item?.commentCount || 0) || 0),
    canonicalSourceUrl: item?.canonicalSourceUrl ? String(item.canonicalSourceUrl) : null,
    canonicalSourceId: item?.canonicalSourceId ? String(item.canonicalSourceId) : null,
    contentHash: item?.contentHash ? String(item.contentHash) : null,
    artistName: item?.artistName ? String(item.artistName) : null,
    artistAliases: Array.isArray(item?.artistAliases) ? item.artistAliases.map(String).filter(Boolean).slice(0, 30) : [],
    attributionEvidence: Array.isArray(item?.attributionEvidence) ? item.attributionEvidence.map(String).filter(Boolean).slice(0, 30) : [],
    collectionId: item?.collectionId ? String(item.collectionId) : null,
    collectionTitle: item?.collectionTitle ? String(item.collectionTitle) : null,
    partNumber: Number(item?.partNumber) > 0 ? Math.floor(Number(item.partNumber)) : null,
    partTitle: item?.partTitle ? String(item.partTitle) : null,
    totalParts: Number(item?.totalParts) > 0 ? Math.floor(Number(item.totalParts)) : null,
    clearanceState: item?.clearanceState === "QUARANTINED" ? "QUARANTINED" : "CLEARED",
    legacyIds: Array.isArray(item?.legacyIds) ? [...new Set<string>(item.legacyIds.map(String).filter(Boolean))].slice(0, 100) : [],
  };
}

function normalizeReport(report: any): ContentReport {
  return {
    id: String(report?.id || uid("report")),
    contentId: String(report?.contentId || ""),
    reason: String(report?.reason || "report"),
    createdAt: String(report?.createdAt || nowIso()),
    reporterProfileId: report?.reporterProfileId ? String(report.reporterProfileId) : null,
    reporterHandle: report?.reporterHandle ? String(report.reporterHandle) : null,
    reporterDisplayName: report?.reporterDisplayName ? String(report.reporterDisplayName) : null,
    reporterIp: report?.reporterIp ? String(report.reporterIp) : null,
    reporterFingerprint: report?.reporterFingerprint ? String(report.reporterFingerprint) : null,
    reporterUserAgent: report?.reporterUserAgent ? String(report.reporterUserAgent) : null,
  };
}

export async function readStore(): Promise<StoreShape> {
  await ensureStore();
  const raw = await fsp.readFile(DATA_FILE, "utf8");
  const json = JSON.parse(raw);
  if (!Array.isArray(json?.items) || !json.comments || typeof json.comments !== "object" || !Array.isArray(json.reports)) throw new Error("CREATOR_STORE_INVALID");

  const store = {
    ...json,
    items: json.items.map((item: any) => ({ ...item, ...normalizeItem(item) })),
    comments: json.comments && typeof json.comments === "object" ? json.comments : {},
    reports: Array.isArray(json.reports) ? json.reports.map(normalizeReport) : [],
  };
  revisions.set(store, revision(raw));
  return store;
}

export async function writeStore(store: StoreShape) {
  return withCreatorStoreTransaction(async () => {
  await ensureStore();
  if (revisions.get(store) !== revision(await fsp.readFile(DATA_FILE, "utf8"))) throw new Error("CREATOR_STORE_STALE_WRITE");
  const body = JSON.stringify(store, null, 2);
  const tempFile = `${DATA_FILE}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fsp.writeFile(tempFile, body, "utf8");
    // Renaming a complete file is atomic on the same filesystem. If a worker is
    // killed while writing, readers keep the previous valid store instead of a
    // half-written JSON document.
    await fsp.rename(tempFile, DATA_FILE);
    revisions.set(store, revision(body));
  } finally {
    await fsp.unlink(tempFile).catch(() => undefined);
  }
  });
}

export async function saveUploadedFile(file: File, folder: "ai" | "comics") {
  const bytes = Buffer.from(await file.arrayBuffer());
  const ext = path.extname(file.name || "") || "";
  const mediaId = `${folder}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}${ext}`;
  const abs = path.join(CREATOR_MEDIA_ROOT, mediaId);
  await fsp.mkdir(CREATOR_MEDIA_ROOT, { recursive: true });
  await fsp.writeFile(abs, bytes);
  return mediaApiUrl(mediaId);
}

async function removePublicFile(rel: string | null | undefined) {
  if (!rel) return;
  await deleteMediaFileEverywhere(rel).catch(() => null);

  const mediaId = extractMediaIdFromUrl(rel);
  if (mediaId) {
    const abs = path.join(CREATOR_MEDIA_ROOT, mediaId);
    try {
      await fsp.unlink(abs);
      return;
    } catch {
      // ignore
    }
  }

  if (String(rel).startsWith("/uploads/")) {
    const abs = path.join(process.cwd(), "public", String(rel));
    try {
      await fsp.unlink(abs);
    } catch {
      // ignore
    }
  }
}

export async function createAiItem(args: {
  title: string;
  description: string;
  tags: string[];
  mediaUrl?: string | null;
  mediaUrls?: string[];
  mediaType: MediaType;
  creator?: {
    profileId?: string | null;
    handle?: string | null;
    displayName?: string | null;
    lastSeenIp?: string | null;
    lastFingerprint?: string | null;
    lastUserAgent?: string | null;
  };
}) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const now = nowIso();

  const mediaUrls = Array.isArray(args.mediaUrls)
    ? args.mediaUrls.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 12)
    : (args.mediaUrl ? [String(args.mediaUrl).trim()] : []);

  const firstMedia = mediaUrls[0] || null;
  if (await blockedIdentity({ kind:"ai", mediaUrl:firstMedia, mediaUrls })) throw new Error("DELETED_CONTENT_BLOCKED");

  const item: ContentItem = {
    id: uid("ai"),
    kind: "ai",
    title: cleanContentTitle(args.title, "Untitled"),
    description: args.description,
    tags: args.tags,
    createdAt: now,
    updatedAt: now,

    creatorProfileId: args.creator?.profileId || null,
    creatorHandle: args.creator?.handle || null,
    creatorDisplayName: args.creator?.displayName || null,
    creatorLastSeenIp: args.creator?.lastSeenIp || null,
    creatorLastFingerprint: args.creator?.lastFingerprint || null,
    creatorLastUserAgent: args.creator?.lastUserAgent || null,

    coverUrl: firstMedia,
    mediaUrl: firstMedia,
    mediaUrls,
    mediaType: args.mediaType,
    pages: [],
    pageCount: 0,
    likeCount: 0,
    viewCount: 0,
    reportCount: 0,
    commentCount: 0,
  };

  store.items.unshift(item);
  await writeStore(store);
  return item;
  });
}

export async function createComicItem(args: {
  title: string;
  description: string;
  tags: string[];
  coverUrl: string | null;
  pages: string[];
  canonical?: {
    sourceUrl?: string | null;
    sourceId?: string | null;
    contentHash?: string | null;
    artistName?: string | null;
    artistAliases?: string[];
    attributionEvidence?: string[];
    collectionId?: string | null;
    collectionTitle?: string | null;
    partNumber?: number | null;
    partTitle?: string | null;
    totalParts?: number | null;
    clearanceState?: "QUARANTINED" | "CLEARED";
    legacyIds?: string[];
  };
  creator?: {
    profileId?: string | null;
    handle?: string | null;
    displayName?: string | null;
    lastSeenIp?: string | null;
    lastFingerprint?: string | null;
    lastUserAgent?: string | null;
  };
}) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const now = nowIso();
  if (args.pages.length < 5) throw new Error("COMIC_MINIMUM_FIVE_PAGES");
  if (await blockedIdentity({ kind:"comic", canonicalSourceUrl:args.canonical?.sourceUrl, canonicalSourceId:args.canonical?.sourceId, contentHash:args.canonical?.contentHash, coverUrl:args.coverUrl })) throw new Error("DELETED_CONTENT_BLOCKED");

  const existing = store.items.find(item => item.kind === "comic" && sameComicIdentity(item, args));
  if (existing) {
    if (existing.clearanceState === "QUARANTINED") throw new Error("COMIC_PREVIOUSLY_HELD");
    return { ...existing, deduplicated: true };
  }

  const item: ContentItem = {
    id: uid("comic"),
    kind: "comic",
    title: publicTitle(args.title, "Comic"),
    description: publicText(args.description),
    tags: publicTags(args.tags, ["comic"]),
    createdAt: now,
    updatedAt: now,

    creatorProfileId: args.creator?.profileId || null,
    creatorHandle: args.creator?.handle || null,
    creatorDisplayName: args.creator?.displayName || null,
    creatorLastSeenIp: args.creator?.lastSeenIp || null,
    creatorLastFingerprint: args.creator?.lastFingerprint || null,
    creatorLastUserAgent: args.creator?.lastUserAgent || null,

    coverUrl: args.coverUrl || args.pages[0] || null,
    mediaUrl: null,
    mediaUrls: [],
    mediaType: null,
    pages: args.pages,
    pageCount: args.pages.length,
    likeCount: 0,
    viewCount: 0,
    reportCount: 0,
    commentCount: 0,
    canonicalSourceUrl: args.canonical?.sourceUrl || null,
    canonicalSourceId: args.canonical?.sourceId || null,
    contentHash: args.canonical?.contentHash || null,
    artistName: args.canonical?.artistName || null,
    artistAliases: args.canonical?.artistAliases || [],
    attributionEvidence: args.canonical?.attributionEvidence || [],
    collectionId: args.canonical?.collectionId || null,
    collectionTitle: args.canonical?.collectionTitle || null,
    partNumber: args.canonical?.partNumber || null,
    partTitle: args.canonical?.partTitle || null,
    totalParts: args.canonical?.totalParts || null,
    clearanceState: args.canonical?.clearanceState === "CLEARED" ? "CLEARED" : "QUARANTINED",
    legacyIds: args.canonical?.legacyIds || [],
  };

  store.items.unshift(item);
  await writeStore(store);
  return item;
  });
}

export async function listItems(kind?: ContentKind) {
  const store = await readStore();
  const items = kind ? store.items.filter((x) => x.kind === kind) : store.items;
  return items.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
}

export async function getItem(id: string) {
  const store = await readStore();
  return store.items.find((x) => x.id === id || (x.legacyIds || []).includes(id)) || null;
}

export async function addLike(id: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const item = store.items.find((x) => x.id === id);
  if (!item) return null;
  item.likeCount += 1;
  item.updatedAt = nowIso();
  await writeStore(store);
  return item;
  });
}

export async function addView(id: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const item = store.items.find((x) => x.id === id);
  if (!item) return null;
  item.viewCount += 1;
  item.updatedAt = nowIso();
  await writeStore(store);
  return item;
  });
}

export async function addReport(
  id: string,
  reason: string,
  reporter?: {
    profileId?: string | null;
    handle?: string | null;
    displayName?: string | null;
    ip?: string | null;
    fingerprint?: string | null;
    userAgent?: string | null;
  }
) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const item = store.items.find((x) => x.id === id);
  if (!item) return null;

  item.reportCount += 1;
  item.updatedAt = nowIso();

  store.reports.unshift({
    id: uid("report"),
    contentId: id,
    reason: reason || "report",
    createdAt: nowIso(),
    reporterProfileId: reporter?.profileId || null,
    reporterHandle: reporter?.handle || null,
    reporterDisplayName: reporter?.displayName || null,
    reporterIp: reporter?.ip || null,
    reporterFingerprint: reporter?.fingerprint || null,
    reporterUserAgent: reporter?.userAgent || null,
  });

  await writeStore(store);
  return item;
  });
}

export async function clearReportsForItem(id: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const item = store.items.find((x) => x.id === id);
  if (!item) return null;

  store.reports = store.reports.filter((r) => r.contentId !== id);
  item.reportCount = 0;
  item.updatedAt = nowIso();

  await writeStore(store);
  return item;
  });
}

export async function clearAllReports() {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const count = store.reports.length;
  store.reports = [];
  for (const item of store.items) item.reportCount = 0;
  await writeStore(store);
  return { count };
  });
}

export async function listComments(id: string) {
  const store = await readStore();
  return Array.isArray(store.comments[id]) ? store.comments[id] : [];
}

export async function deleteCreatorComment(itemId: string, commentId: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const comments = Array.isArray(store.comments[itemId]) ? store.comments[itemId] : [];
  const remaining = comments.filter((comment) => comment.id !== commentId);
  if (remaining.length === comments.length) return false;
  store.comments[itemId] = remaining;
  const item = store.items.find((entry) => entry.id === itemId);
  if (item) item.commentCount = remaining.length;
  await writeStore(store);
  return true;
  });
}

export async function addComment(id: string, author: string, text: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const item = store.items.find((x) => x.id === id);
  if (!item) return null;

  const next: ContentComment = {
    id: uid("comment"),
    contentId: id,
    author: (author || "anon").slice(0, 40),
    text: text.slice(0, 600),
    createdAt: nowIso(),
  };

  if (!Array.isArray(store.comments[id])) store.comments[id] = [];
  store.comments[id].unshift(next);
  item.commentCount = store.comments[id].length;
  item.updatedAt = nowIso();

  await writeStore(store);
  return next;
  });
}

export async function getAdminCreatorMediaList() {
  const store = await readStore();
  const items = [...store.items].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));

  return items.map((item) => ({
    ...item,
    reports: store.reports
      .filter((r) => r.contentId === item.id)
      .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)),
    comments: Array.isArray(store.comments[item.id]) ? store.comments[item.id] : [],
  }));
}

export async function deleteItem(id: string) {
  return withCreatorStoreTransaction(async () => {
  const store = await readStore();
  const idx = store.items.findIndex((x) => x.id === id);
  if (idx === -1) return null;

  const item = store.items[idx];
  await rememberDeleted(item);

  await removePublicFile(item.coverUrl);
  await removePublicFile(item.mediaUrl);

  if (Array.isArray(item.mediaUrls)) {
    for (const u of item.mediaUrls) await removePublicFile(u);
  }

  for (const p of item.pages || []) {
    await removePublicFile(p);
  }

  store.items.splice(idx, 1);
  delete store.comments[id];
  store.reports = store.reports.filter((r) => r.contentId !== id);

  await writeStore(store);
  return item;
  });
}
