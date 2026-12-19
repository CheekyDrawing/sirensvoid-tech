import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { seedLifecycleSearchVisibility } from '@/lib/accountDeletionVisibility';
import { buildCanonicalVaultMetadata, vaultCatalogValues } from "@/lib/vaultCatalog";
import { ADULT_SEARCH_VOCABULARY } from "@/lib/adultTaxonomy";
import { vaultArtistEvidenceReason, invalidPublicArtistName } from "@/lib/vaultArtistEvidence";

const DEFAULT_PATH = "/var/www/sirensvoid/web/storage/sirens-vault/search/vault-search.sqlite";
const INDEX_PATH = String(process.env.SV_VAULT_SEARCH_INDEX || DEFAULT_PATH).trim() || DEFAULT_PATH;

type SearchOptions = {
  query: string;
  category?: string;
  attributedOnly?: boolean;
  take?: number;
  offset?: number;
  sort?: string;
  excludedIds?: string[];
  mediaKind?: "video" | "image";
};

type OpenIndex = { db: Database.Database; mtimeMs: number; filePath: string };
let openIndex: OpenIndex | null = null;
let summaryCache: { expiresAt: number; value: { total: number; videos: number; images: number; counts: Record<string, number> } } | null = null;
let publicCountsCache: { expiresAt: number; value: { total: number; videos: number; images: number } } | null = null;
let categoryCountsCache: { db: Database.Database; expiresAt: number; value: Record<string, number> } | null = null;
let artistDirectoryCache: { mtimeMs: number; value: VaultArtistDirectoryEntry[]; collections: Map<string, any[]> } | null = null;

function clean(raw: unknown, max = 700) {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function tag(raw: unknown) {
  return clean(raw, 80).toLowerCase().replace(/^[@#]+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function ftsQuery(raw: string) {
  // Match the Unicode tokenizer used by the index, rather than discarding
  // accented/non-Latin source titles. Treat operators/punctuation as text.
  const words: string[] = clean(raw, 140).normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || [];
  const terms = words
    .filter((term) => term.length >= 2 || /[^\x00-\x7f]/.test(term)).map((term) => term.slice(0, 40));
  const formats: Record<string, string[]> = {
    image: ["image", "picture", "photo"], images: ["image", "picture", "photo"],
    picture: ["image", "picture", "photo"], pictures: ["image", "picture", "photo"],
    photo: ["image", "picture", "photo"], photos: ["image", "picture", "photo"],
    video: ["video"], videos: ["video"],
  };
  return Array.from(new Set(terms)).slice(0, 12).map((term) => {
    const alternatives = formats[term] || [term];
    const match = alternatives.map((value) => `"${value}"*`).join(" OR ");
    return alternatives.length > 1 ? `(${match})` : match;
  }).join(" AND ");
}

function payloadFor(item: any) {
  const canonical = buildCanonicalVaultMetadata(item);
  return {
    id: clean(item?.id || item?.filename, 280),
    contentHash: clean(item?.contentHash || item?.sha256 || item?.fileHash, 160),
    canonicalSourceId: clean(item?.canonicalSourceId, 300),
    filename: clean(item?.filename || item?.id, 280),
    title: clean(item?.title || item?.seoTitle || item?.caption || "Sirens Vault media", 120),
    caption: clean(item?.caption || item?.seoDescription || item?.visualSummary, 500),
    seoTitle: clean(item?.seoTitle || item?.title, 140),
    seoDescription: clean(item?.seoDescription || item?.caption, 300),
    url: clean(item?.url || item?.playbackUrl, 700),
    playbackUrl: clean(item?.playbackUrl || item?.url, 700),
    posterUrl: clean(item?.posterUrl || item?.thumbUrl, 700),
    thumbUrl: clean(item?.thumbUrl || item?.posterUrl, 700),
    hlsManifestUrl: clean(item?.hlsManifestUrl, 700),
    mime: clean(item?.mime, 100),
    kind: clean(item?.kind, 30),
    tags: Array.isArray(item?.tags) ? item.tags.slice(0, 40) : [],
    searchTags: canonical.searchTags,
    categories: Array.isArray(item?.categories) ? item.categories.slice(0, 40) : [],
    aiTags: Array.isArray(item?.aiTags) ? item.aiTags.slice(0, 30) : [],
    visualStyle: clean(item?.visualStyle, 60),
    visualSummary: clean(item?.visualSummary, 700),
    readableText: clean(item?.readableText, 300),
    // Keep neutral caption-worker output through normal ingestion/reindexing.
    // Otherwise each upsert loses its searchable visual terms and provenance.
    visualCaption: clean(item?.visualCaption, 700),
    captionTags: Array.isArray(item?.captionTags) ? item.captionTags.slice(0, 20).map((value: unknown) => clean(value, 60)) : [],
    titleMetadata: item?.titleMetadata,
    captionMetadata: item?.captionMetadata,
    createdAt: item?.createdAt || item?.updatedAt || null,
    updatedAt: item?.updatedAt || item?.createdAt || null,
    state: clean(item?.state || "ACTIVE", 24),
    reviewState: clean(item?.reviewState, 24),
    size: Number(item?.size || 0) || 0,
    durationSeconds: Number(item?.durationSeconds || item?.duration || 0) || 0,
    submitterHandle: clean(item?.submitterHandle, 100),
    importSourceUrl: clean(item?.importSourceUrl, 700),
    taxonomy: canonical.taxonomy,
    attribution: canonical.attribution,
  };
}

// The retired GIF Maker produced short promotional excerpts, never complete
// Vault videos. Their source files were deliberately removed; retaining their
// catalogue rows creates dead cards and false artist counts.
function retiredGifMakerExcerpt(item: any) {
  const tags = [...(Array.isArray(item?.tags) ? item.tags : []), ...(Array.isArray(item?.searchTags) ? item.searchTags : [])]
    .map(tag);
  return tags.includes("gifconverter");
}

function retiredLegacyDeadStill(item: any) {
  const id = clean(item?.id || item?.filename, 280);
  const title = clean(item?.title, 120).toLowerCase();
  const size = Number(item?.sizeBytes || item?.size || 0);
  return title === "original still image" && size <= 0 && /^[a-f0-9]{16}$/i.test(id);
}

const PUBLIC_MEDIA_SQL = "instr(m.payload, '\"gifconverter\"') = 0 AND m.review_state NOT IN ('QUARANTINED','REJECTED','CREATOR_REVIEW')";

function indexRow(item: any) {
  const payload = payloadFor(item);
  const attribution = payload.attribution;
  const taxonomy = payload.taxonomy;
  const values = vaultCatalogValues({ ...item, taxonomy });
  const id = payload.id;
  return {
    id,
    title: payload.title,
    artist: attribution.artistName,
    performers: attribution.performerNames.join(" "),
    primaryCategory: taxonomy.primary.join(" "),
    facets: [...taxonomy.people, ...taxonomy.scenes, ...taxonomy.acts, ...taxonomy.themes, ...taxonomy.formats].join(" "),
    tags: payload.searchTags.join(" "),
    caption: [payload.caption, payload.seoDescription, payload.visualSummary, payload.readableText, payload.visualCaption, ...payload.captionTags].filter(Boolean).join(" "),
    filename: payload.filename,
    categoryValues: values.map(tag).filter(Boolean).join(" "),
    attributed: attribution.artistName ? 1 : 0,
    createdAt: Math.max(0, new Date(payload.createdAt || 0).getTime() || 0),
    state: payload.state.toUpperCase(),
    reviewState: payload.reviewState.toUpperCase(),
    payload: JSON.stringify(payload),
  };
}

function createSchema(db: Database.Database) {
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      category_values TEXT NOT NULL,
      attributed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      review_state TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
      id UNINDEXED, title, artist, performers, primary_category, facets, tags, caption, filename,
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE INDEX IF NOT EXISTS media_created_idx ON media(created_at DESC);
    CREATE INDEX IF NOT EXISTS media_attributed_idx ON media(attributed, created_at DESC);
    CREATE TABLE IF NOT EXISTS member_uploads (
      id TEXT PRIMARY KEY, handle TEXT NOT NULL, created_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS member_upload_owner_idx ON member_uploads(handle, created_at DESC);
    CREATE TABLE IF NOT EXISTS media_category (
      id TEXT NOT NULL,
      category TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (id, category)
    );
    CREATE INDEX IF NOT EXISTS media_category_lookup_idx ON media_category(category, created_at DESC, id);
  `);
}

function statements(db: Database.Database) {
  return {
    removeFts: db.prepare("DELETE FROM media_fts WHERE id = ?"),
    removeMedia: db.prepare("DELETE FROM media WHERE id = ?"),
    removeCategories: db.prepare("DELETE FROM media_category WHERE id = ?"),
    insertMedia: db.prepare("INSERT INTO media (id, category_values, attributed, created_at, state, review_state, payload) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    insertFts: db.prepare("INSERT INTO media_fts (id, title, artist, performers, primary_category, facets, tags, caption, filename) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"),
    insertCategory: db.prepare("INSERT OR REPLACE INTO media_category (id, category, created_at) VALUES (?, ?, ?)"),
  };
}

function insertRows(db: Database.Database, items: any[]) {
  const sql = statements(db);
  const memberUpsert=db.prepare("INSERT OR REPLACE INTO member_uploads(id,handle,created_at,payload) VALUES (?,?,?,?)");
  const memberRemove=db.prepare("DELETE FROM member_uploads WHERE id=?");
  const insert = db.transaction((batch: any[]) => {
    let inserted = 0;
    for (const item of batch) {
      if (retiredGifMakerExcerpt(item) || retiredLegacyDeadStill(item)) continue;
      const row = indexRow(item);
      if (!row.id) continue;
      // Ownership is independent of classification. Never put these receipts
      // into public category/artist rails, and remove them on moderation holds.
      if (row.state !== "ACTIVE" || ['HIDDEN','DELETED','QUARANTINED','CREATOR_REVIEW'].includes(row.reviewState)) memberRemove.run(row.id);
      else if (/^(?:creator-)?vault-(?:file-upload|link-import(?:-batch)?)$/.test(String(item?.source||"")) && /^[a-zA-Z0-9_.-]{1,80}$/.test(String(item?.submitterHandle||"")) && item?.canonicalIngest?.pipeline !== 'site-first') {
        memberUpsert.run(row.id,String(item.submitterHandle).toLowerCase(),row.createdAt,JSON.stringify({...JSON.parse(row.payload),source:item.source}));
      }
      sql.removeFts.run(row.id);
      sql.removeCategories.run(row.id);
      sql.removeMedia.run(row.id);
      if (row.state !== "ACTIVE" || ['DELETED','HIDDEN','QUARANTINED','REJECTED','CREATOR_REVIEW'].includes(row.reviewState)) continue;
      // New ingestion is fail-closed until canonical classification has run.
      // This prevents fresh, weakly-labelled media from leaking into the wrong
      // public rail (notably AI/Real People) while preserving classified legacy
      // records and allowing enrichment to publish the item on its next upsert.
      if (row.reviewState === "NEW" && !row.primaryCategory.trim()) continue;
      sql.insertMedia.run(row.id, row.categoryValues, row.attributed, row.createdAt, row.state, row.reviewState, row.payload);
      inserted += 1;
      sql.insertFts.run(row.id, row.title, row.artist, row.performers, row.primaryCategory, row.facets, row.tags, row.caption, row.filename);
      for (const category of String(row.categoryValues || "").split(/\s+/g).filter(Boolean)) sql.insertCategory.run(row.id, category, row.createdAt);
    }
    return inserted;
  });
  return insert(items);
}

export function getVaultSearchIndexPath() {
  return INDEX_PATH;
}

export function rebuildVaultSearchIndex(items: any[], generatedAt = new Date().toISOString(), targetPath = INDEX_PATH) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const temporary = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  const db = new Database(temporary);
  try {
    createSchema(db);
    seedLifecycleSearchVisibility(db);
    // A build artifact must be self-contained. WAL sidecars cannot be renamed
    // atomically with the main database and may belong to live readers.
    db.pragma("journal_mode = DELETE");
    for (let offset = 0; offset < items.length; offset += 1000) insertRows(db, items.slice(offset, offset + 1000));
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('generatedAt', ?)").run(generatedAt);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('sourceTotal', ?)").run(String(items.length));
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schemaVersion', '2')").run();
    db.pragma("optimize");
    const check = String((db.pragma("quick_check", { simple: true }) as unknown) || "");
    if (check !== "ok") throw new Error(`VAULT_SEARCH_INDEX_INVALID:${check || "UNKNOWN"}`);
  } finally {
    db.close();
  }
  fs.chmodSync(temporary, 0o600);
  // Never pair a freshly built database with sidecars owned by a live/old DB.
  // Operators can stop readers and preserve the exact sidecars before retrying.
  if (fs.existsSync(`${targetPath}-wal`) || fs.existsSync(`${targetPath}-shm`)) {
    fs.rmSync(temporary, { force: true });
    throw new Error("VAULT_SEARCH_INDEX_SWAP_BLOCKED:ACTIVE_WAL_SIDECARS");
  }
  fs.renameSync(temporary, targetPath);
  if (openIndex?.filePath === targetPath) {
    openIndex.db.close();
    openIndex = null;
  }
  summaryCache = null;
  artistDirectoryCache = null;
  return vaultSearchIndexStatus(targetPath);
}

function readIndex() {
  const stat = fs.statSync(INDEX_PATH);
  const walPath = `${INDEX_PATH}-wal`;
  const walStat = fs.existsSync(walPath) ? fs.statSync(walPath) : null;
  // Fast ingestion writes through SQLite WAL. The main database mtime can stay
  // unchanged for minutes, which previously left artist and summary caches
  // serving stale directories even though the new media row was queryable.
  const indexVersion = stat.mtimeMs + Number(walStat?.mtimeMs || 0) + Number(walStat?.size || 0);
  if (openIndex && openIndex.filePath === INDEX_PATH && openIndex.mtimeMs === indexVersion) return openIndex.db;
  if (openIndex) openIndex.db.close();
  const db = new Database(INDEX_PATH, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  db.pragma("busy_timeout = 1500");
  openIndex = { db, mtimeMs: indexVersion, filePath: INDEX_PATH };
  publicCountsCache = null;
  artistDirectoryCache = null;
  summaryCache = null;
  return db;
}

export function vaultSearchIndexStatus(targetPath = INDEX_PATH) {
  if (!fs.existsSync(targetPath)) return { ready: false, path: targetPath, total: 0, generatedAt: "", schemaVersion: "" };
  const db = new Database(targetPath, { readonly: true, fileMustExist: true });
  try {
    const meta = Object.fromEntries((db.prepare("SELECT key, value FROM meta").all() as any[]).map((row) => [row.key, row.value]));
    const total = Number((db.prepare("SELECT count(*) AS total FROM media").get() as any)?.total || 0);
    return { ready: total > 0, path: targetPath, total, generatedAt: String(meta.generatedAt || ""), schemaVersion: String(meta.schemaVersion || ""), bytes: fs.statSync(targetPath).size };
  } finally {
    db.close();
  }
}

// Counters use exactly the same public membership filter as browsing/search.
// This avoids the independently incremented fast-feed inventory counter, and
// does not scan the artist directory merely to render a homepage number.
export function vaultSearchPublicCounts() {
  const db = readIndex(); // Observe WAL changes before reusing cached counts.
  if (publicCountsCache && publicCountsCache.expiresAt > Date.now()) return publicCountsCache.value;
  const row = db.prepare(`SELECT count(*) AS total,
    coalesce(sum(EXISTS(SELECT 1 FROM media_category c WHERE c.id=m.id AND c.category='videos')),0) AS videos,
    coalesce(sum(EXISTS(SELECT 1 FROM media_category c WHERE c.id=m.id AND c.category='images')),0) AS images
    FROM media m WHERE m.state='ACTIVE' AND m.review_state NOT IN ('HIDDEN','DELETED') AND ${PUBLIC_MEDIA_SQL}`).get() as any;
  const value = { total: Number(row.total), videos: Number(row.videos), images: Number(row.images) };
  publicCountsCache = { expiresAt: Date.now() + 15_000, value };
  return value;
}

export function vaultSearchPublicCategoryCounts() {
  const db = readIndex();
  if (categoryCountsCache?.db === db && categoryCountsCache.expiresAt > Date.now()) return categoryCountsCache.value;
  const grouped = db.prepare(`SELECT c.category, count(DISTINCT c.id) AS total FROM media_category c JOIN media m ON m.id = c.id WHERE m.state = 'ACTIVE' AND m.review_state NOT IN ('HIDDEN','DELETED') AND ${PUBLIC_MEDIA_SQL} GROUP BY c.category`).all() as Array<{ category: string; total: number }>;
  const value: Record<string, number> = Object.fromEntries(grouped.map(row => [String(row.category), Number(row.total || 0)]));
  const totals = vaultSearchPublicCounts();
  Object.assign(value, { latest: totals.total, videos: totals.videos, images: totals.images });
  categoryCountsCache = { db, expiresAt: Date.now() + 15_000, value };
  return value;
}

export function vaultSearchCatalogSummary() {
  readIndex(); // Observe index/WAL changes before checking the cached summary.
  if (summaryCache && summaryCache.expiresAt > Date.now()) return summaryCache.value;
  const publicCounts = vaultSearchPublicCounts();
  const counts = { ...vaultSearchPublicCategoryCounts() };
  counts.artists = listVaultArtistDirectory().length;
  const value = { ...publicCounts, counts };
  // Ingest and rebuild operations explicitly invalidate this cache. Keeping the
  // derived 89k-row summary for longer prevents a full GROUP BY on each worker
  // every minute without making newly ingested media stale.
  summaryCache = { expiresAt: Date.now() + 15 * 60_000, value };
  return value;
}

function artistSlug(raw: unknown) {
  return clean(raw, 100).toLowerCase().replace(/^@+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function suspiciousPublicArtistName(raw: unknown) {
  const name = clean(raw, 100);
  if (invalidPublicArtistName(name)) return true;
  const slug = artistSlug(name);
  if (!name || !slug) return true;
  if (/\.(?:mp4|webm|mov|mkv|avi|gif|jpe?g|png)$/i.test(name)) return true;
  if (/\b(?:porn|video|image|telegram|unknown|untitled|chapter|part|issue|extract|source|repost|scraper|download|upload|vault|gif|clip)\b/i.test(name)) return true;
  if (/^(?:ai|artist|artisti|artistas|amateur|facial|toys?|wet|strapons?|creator|admin|astra|sirens?|sirensvoid|newmedia|content)$/i.test(name)) return true;
  if (/^[a-z]{0,4}[-_][a-f0-9]{8,}/i.test(name) || /^m[a-z0-9]{6,}\s+[a-z0-9]{5,}/i.test(name)) return true;
  // Common caption/title fragments previously promoted into public artist
  // identities by legacy importers. Keep them as private provenance only.
  if (/^(?:\d+(?:\/\d+)?\s+(?:images?|pages?)|open commissions?|dms? (?:always )?open|full comic\b|body model\b|color may come soon\b|generated\.?$|illustration digi\b|pref+er hentai\b|futa hentai\b|chicks with dicks\b)/i.test(name)) return true;
  if (/\b(?:images?|pages?)$/i.test(name) && /\d/.test(name)) return true;
  if (/\//.test(name) && /\b(?:blender|futa|splatoon|comic|images?|pages?)\b/i.test(name)) return true;
  if (name.length > 48 || name.split(/\s+/).length > 5) return true;
  return false;
}

function artistWorkIdentity(item: any) {
  const strong = clean(item?.sha256 || item?.fileHash || item?.contentHash || item?.sourceHash, 160).toLowerCase();
  if (strong) return `hash:${strong}`;
  const source = clean(item?.attribution?.originalUrl || item?.importSourceUrl || item?.sourceUrl, 700).toLowerCase().replace(/[?#].*$/, "");
  if (source) return `source:${source}`;
  const title = clean(item?.title || item?.seoTitle || item?.caption, 180).toLowerCase().replace(/\[[^\]]+\]/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
  return `shape:${title}:${Number(item?.sizeBytes || item?.size || 0)}:${Math.round(Number(item?.durationSeconds || item?.duration || 0))}`;
}

export function credibleVaultArtistAttribution(attribution: any) {
  const name = clean(attribution?.artistName, 100);
  const status = clean(attribution?.status, 20).toLowerCase();
  const confidence = Number(attribution?.confidence || 0);
  const evidence = Array.isArray(attribution?.evidence) ? attribution.evidence.filter(Boolean) : [];
  // Public creator identities must be credited names, not recovered social
  // handles or repost accounts. Handles remain private provenance evidence.
  if (!name || /^@/.test(name) || !/^[a-z0-9]/i.test(name) || (name.match(/[a-z]/gi) || []).length < 2) return false;
  if (suspiciousPublicArtistName(name)) return false;
  if (!['verified','supported','claimed'].includes(status) || confidence < 70) return false;
  const originalUrl = clean(attribution?.originalUrl, 700);
  if (!originalUrl) return false;
  try {
    const parsed = originalUrl ? new URL(originalUrl) : null;
    const host = String(parsed?.hostname || "").toLowerCase().replace(/^www\./, "");
    const repostOrPornHost = [
      "redgifs.com", "xvideos.com", "xnxx.com", "pornhub.com", "reddit.com",
      "v.redd.it", "i.redd.it", "imgur.com", "gfycat.com", "erome.com",
      "rule34.xxx", "rule34video.com", "eporner.com",
    ].some((domain) => host === domain || host.endsWith(`.${domain}`));
    const socialSource = host === "x.com" || host === "twitter.com";
    if (socialSource || repostOrPornHost) {
      const independentlyCredited = evidence.includes("explicit-artist-credit") || evidence.includes("creator-profile-verified");
      // A recovered post proves where media was shared, not who made it.
      // Neither a matching sharer handle nor generic mass-applied admin review
      // is proof that the account created the work.
      if (!independentlyCredited) return false;
      // "GIF by <username>" and similar scraper captions identify the account
      // that reposted/uploaded a file, not the 3D artist. On aggregator hosts,
      // only a separately verified creator profile is strong enough to publish
      // a person as an artist.
      if (repostOrPornHost && !evidence.includes("creator-profile-verified")) return false;
    }
  } catch {
    return false;
  }
  const creatorEvidence = evidence.includes("original-source-verified")
    || evidence.includes("creator-profile-verified")
    || (evidence.includes("explicit-artist-credit") && confidence >= 85);
  return creatorEvidence;
}

function isStylizedArtistMedia(item: any) {
  const primary = new Set(Array.isArray(item?.taxonomy?.primary) ? item.taxonomy.primary.map((value: unknown) => clean(value, 60).toLowerCase()) : []);
  if (primary.has("real-people")) return false;
  return ["3d-sfm", "hentai-anime", "cartoon", "comics-manga"].some((category) => primary.has(category));
}

export type VaultArtistDirectoryEntry = {
  slug: string;
  name: string;
  aliases: string[];
  sourceCreatorHandle: string;
  sourceSite: string;
  originalUrl: string;
  status: string;
  confidence: number;
  count: number;
  threeDCount: number;
  sampleId: string;
  sampleTitle: string;
  posterUrl: string;
};

export function listVaultArtistDirectory(options: { threeDOnly?: boolean; query?: string } = {}) {
  const db = readIndex();
  const mtimeMs = Number(openIndex?.mtimeMs || 0);
  if (artistDirectoryCache?.mtimeMs === mtimeMs) {
    const needle = clean(options.query, 100).toLowerCase();
    return artistDirectoryCache.value
      .filter((artist) => !options.threeDOnly || artist.threeDCount > 0)
      .filter((artist) => !needle || [artist.name, ...artist.aliases].some((value) => value.toLowerCase().includes(needle)));
  }
  const rows = db.prepare("SELECT payload FROM media WHERE attributed = 1 AND state = 'ACTIVE' AND review_state NOT IN ('HIDDEN','DELETED','QUARANTINED','REJECTED','CREATOR_REVIEW') ORDER BY created_at DESC").all() as Array<{ payload: string }>;
  const artists = new Map<string, VaultArtistDirectoryEntry>();
  const collections = new Map<string, any[]>();
  const artistWorks = new Set<string>();
  for (const row of rows) {
    let item: any;
    try { item = JSON.parse(String(row.payload || "{}")); } catch { continue; }
    if (retiredGifMakerExcerpt(item) || retiredLegacyDeadStill(item)) continue;
    const itemId = clean(item?.id || item?.filename, 280);
    const itemSize = Number(item?.sizeBytes || item?.size || 0);
    // Do not build public artist identities from legacy external-preview rows
    // whose actual Vault media was never stored (and now resolves to 404).
    // Artist cards must always lead to stored, playable Vault media. External
    // preview-only and removed-file rows are excluded regardless of old ID
    // shape so an artist can never open onto an empty/dead collection.
    if (itemSize <= 0) continue;
    const attribution = item?.attribution || {};
    const isThreeD = Array.isArray(item?.taxonomy?.primary) && item.taxonomy.primary.includes("3d-sfm");
    // Artist pages are exclusively for credited stylised work. A real-person
    // classification always wins, even if an older classifier also added 3D.
    if (!isStylizedArtistMedia(item) || !credibleVaultArtistAttribution(attribution) || vaultArtistEvidenceReason(item)) continue;
    const name = clean(attribution.artistName, 100);
    const slug = artistSlug(name);
    if (!name || !slug) continue;
    // Known false-positive recovered from generic "Made by ..." captions.
    // It has no verified creator destination and must not appear as an artist.
    if (slug === "idemi") continue;
    const workKey = `${slug}:${artistWorkIdentity(item)}`;
    if (artistWorks.has(workKey)) continue;
    artistWorks.add(workKey);
    const collection = collections.get(slug) || [];
    collection.push(item);
    collections.set(slug, collection);
    const previous = artists.get(slug);
    const aliases = Array.from(new Set([
      ...(previous?.aliases || []),
      ...(Array.isArray(attribution.aliases) ? attribution.aliases : []),
    ].map((value) => clean(value, 100)).filter((value) => value && value.toLowerCase() !== name.toLowerCase()))).slice(0, 12);
    artists.set(slug, {
      slug,
      name,
      aliases,
      // Discovery/source accounts are private provenance, not public artist identity.
      sourceCreatorHandle: "",
      sourceSite: "",
      originalUrl: "",
      status: previous?.status === "verified" ? "verified" : clean(attribution.status || previous?.status, 20),
      confidence: Math.max(previous?.confidence || 0, Number(attribution.confidence || 0)),
      count: (previous?.count || 0) + 1,
      threeDCount: (previous?.threeDCount || 0) + (isThreeD ? 1 : 0),
      sampleId: previous?.sampleId || clean(item.id, 280),
      sampleTitle: previous?.sampleTitle || clean(item.title, 120),
      posterUrl: previous?.posterUrl || clean(
        item.posterUrl || item.thumbUrl || (itemId ? `/api/media/file?id=${encodeURIComponent(itemId)}&poster=1` : ""),
        700,
      ),
    });
  }
  const value = Array.from(artists.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  artistDirectoryCache = { mtimeMs, value, collections };
  const needle = clean(options.query, 100).toLowerCase();
  return value
    .filter((artist) => !options.threeDOnly || artist.threeDCount > 0)
    .filter((artist) => !needle || [artist.name, ...artist.aliases].some((entry) => entry.toLowerCase().includes(needle)));
}

export function vaultArtistCreditsForMediaIds(rawIds: unknown[]) {
  const ids = Array.from(new Set((Array.isArray(rawIds) ? rawIds : []).map((value) => clean(value, 280)).filter(Boolean))).slice(0, 100);
  if (!ids.length) return {} as Record<string, { name: string; slug: string; count: number }>;
  const db = readIndex();
  const counts = new Map(listVaultArtistDirectory().map((artist) => [artist.slug, artist.count]));
  const placeholders = ids.map(() => "?").join(",");
  const rows = db.prepare(`SELECT id, payload FROM media WHERE id IN (${placeholders}) AND attributed = 1 AND state = 'ACTIVE' AND review_state NOT IN ('HIDDEN','DELETED','QUARANTINED','REJECTED','CREATOR_REVIEW')`).all(...ids) as Array<{ id: string; payload: string }>;
  const credits: Record<string, { name: string; slug: string; count: number }> = {};
  for (const row of rows) {
    try {
      const item = JSON.parse(String(row.payload || "{}"));
      if (retiredGifMakerExcerpt(item) || retiredLegacyDeadStill(item) || Number(item?.sizeBytes || item?.size || 0) <= 0) continue;
      if (!isStylizedArtistMedia(item) || !credibleVaultArtistAttribution(item?.attribution) || vaultArtistEvidenceReason(item)) continue;
      const name = clean(item.attribution.artistName, 100);
      const slug = artistSlug(name);
      if (!name || !slug || slug === "idemi" || suspiciousPublicArtistName(name)) continue;
      credits[String(row.id)] = { name, slug, count: Math.max(1, Number(counts.get(slug) || 1)) };
    } catch {
      // A malformed legacy payload is not eligible for a public artist link.
    }
  }
  return credits;
}

export function getVaultArtistBySlug(slug: string) {
  const key = artistSlug(slug);
  const artist = listVaultArtistDirectory().find((entry) => entry.slug === key) || null;
  if (!artist) return null;
  // The directory pass already applies attribution, safety and deduplication.
  // Its cache version includes the SQLite WAL, so moderation invalidates both.
  const items = [...(artistDirectoryCache?.collections.get(key) || [])];
  return { artist, items };
}

const SEARCH_VOCABULARY = [
  ...ADULT_SEARCH_VOCABULARY,
  "3d", "sfm", "blender", "cgi", "hentai", "anime", "cartoon", "manga", "comics",
  "real people", "ai generated", "gay", "lesbian", "trans", "solo", "couple", "group",
  "pov", "cosplay", "oral", "anal", "cumshot", "creampie", "facial", "toy", "bdsm",
  "outdoor", "public", "lingerie", "gaming", "videos", "images", "gifs",
];

function editDistance(a: string, b: string) {
  const left = a.toLowerCase(); const right = b.toLowerCase();
  const row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0]; row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const held = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (left[i - 1] === right[j - 1] ? 0 : 1)); previous = held;
    }
  }
  return row[right.length];
}

export function vaultSearchSuggestions(raw: string, limit = 8) {
  const query = clean(raw, 100).toLowerCase();
  if (!query) return [...SEARCH_VOCABULARY.slice(0, limit)];
  const artists = listVaultArtistDirectory().flatMap((artist) => [artist.name, ...artist.aliases]);
  const matched = Array.from(new Set([...SEARCH_VOCABULARY, ...artists]))
    .map((value) => ({ value, prefix: value.startsWith(query) || query.startsWith(value), distance: editDistance(query, value) }))
    .filter((entry) => entry.prefix || entry.distance <= Math.max(2, Math.floor(query.length * .34)))
    .sort((a, b) => Number(b.prefix) - Number(a.prefix) || a.distance - b.distance || a.value.localeCompare(b.value))
    .slice(0, Math.max(1, Math.min(12, limit)))
    .map((entry) => entry.value);
  return matched.length ? matched : SEARCH_VOCABULARY.slice(0, Math.max(1, Math.min(limit, 5)));
}

export function upsertVaultSearchEntries(items: any[]) {
  if (!items.length || !fs.existsSync(INDEX_PATH)) return { updated: 0, skipped: true };
  if (openIndex) {
    openIndex.db.close();
    openIndex = null;
  }
  summaryCache = null;
  // Several web workers can ingest at once. SQLite WAL supports concurrent
  // readers, but writers still serialize; retry SQLITE_BUSY rather than
  // dropping an otherwise successful search-index update.
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const db = new Database(INDEX_PATH);
    try {
      db.pragma("busy_timeout = 15000");
      createSchema(db);
      const inserted = insertRows(db, items);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('generatedAt', ?)").run(new Date().toISOString());
      return { updated: inserted, attempted: items.length, skipped: inserted === 0 };
    } catch (error: any) {
      lastError = error;
      if (!/SQLITE_BUSY|database is locked/i.test(String(error?.code || error?.message || error))) throw error;
    } finally {
      db.close();
    }
    Atomics.wait(wait, 0, 0, 150 * (attempt + 1));
  }
  throw lastError;
}

export function searchVaultIndex(options: SearchOptions) {
  const startedAt = Date.now();
  const match = ftsQuery(options.query);
  if (!match) return { ready: true, items: [], total: 0, generatedAt: "", durationMs: 0 };
  const db = readIndex();
  const category = tag(options.category || "all");
  const take = Math.max(1, Math.min(144, Math.floor(Number(options.take || 48))));
  const offset = Math.max(0, Math.min(200000, Math.floor(Number(options.offset || 0))));
  const queryTag = tag(options.query);
  const redundantCategoryQuery = category === "real-people" && ["real", "real-people", "real-people-media"].includes(queryTag);
  if (redundantCategoryQuery) {
    const directWhere = ["m.state = 'ACTIVE'", "m.review_state NOT IN ('HIDDEN','DELETED')", PUBLIC_MEDIA_SQL, "c.category = ?"];
    const directParams: any[] = [category];
    if (options.attributedOnly) directWhere.push("m.attributed = 1");
    if (options.mediaKind) {
      directWhere.push("EXISTS (SELECT 1 FROM media_category k WHERE k.id=m.id AND k.category=?)");
      directParams.push(options.mediaKind === "video" ? "videos" : "images");
    }
    const excludedDirect = (options.excludedIds || []).map((id) => clean(id, 280)).filter(Boolean).slice(0, 5000);
    if (excludedDirect.length) { directWhere.push(`m.id NOT IN (${excludedDirect.map(() => "?").join(",")})`); directParams.push(...excludedDirect); }
    const directSql = directWhere.join(" AND ");
    // The normalized category table only contains indexed catalogue entries. Use
    // its covering category index for the count; joining all 50k+ matching rows
    // merely to re-check state made broad categories needlessly slow.
    const total = Number((db.prepare(`SELECT count(*) AS total FROM media_category c JOIN media m ON m.id = c.id WHERE ${directSql}`).get(...directParams) as any)?.total || 0);
    const directOrder = tag(options.sort || "newest") === "oldest" ? "c.created_at ASC, m.id ASC" : "c.created_at DESC, m.id ASC";
    const rows = db.prepare(`SELECT m.payload FROM media_category c JOIN media m ON m.id = c.id WHERE ${directSql} ORDER BY ${directOrder} LIMIT ? OFFSET ?`).all(...directParams, take, offset) as any[];
    const generatedAt = String((db.prepare("SELECT value FROM meta WHERE key = 'generatedAt'").get() as any)?.value || "");
    return { ready: true, items: rows.map((row) => JSON.parse(String(row.payload || "{}"))), total, generatedAt, durationMs: Date.now() - startedAt };
  }
  const where = ["media_fts MATCH ?", "m.state = 'ACTIVE'", "m.review_state NOT IN ('HIDDEN','DELETED')", PUBLIC_MEDIA_SQL];
  const params: any[] = [match];
  if (category && !["all", "latest"].includes(category)) {
    if (category === "artists") where.push("m.attributed = 1");
    else {
      where.push("instr(' ' || m.category_values || ' ', ' ' || ? || ' ') > 0");
      params.push(category);
    }
  }
  if (options.attributedOnly && category !== "artists") where.push("m.attributed = 1");
  if (options.mediaKind) {
    where.push("EXISTS (SELECT 1 FROM media_category k WHERE k.id=m.id AND k.category=?)");
    params.push(options.mediaKind === "video" ? "videos" : "images");
  }
  const excluded = (options.excludedIds || []).map((id) => clean(id, 280)).filter(Boolean).slice(0, 5000);
  if (excluded.length) {
    where.push(`m.id NOT IN (${excluded.map(() => "?").join(",")})`);
    params.push(...excluded);
  }
  const whereSql = where.join(" AND ");
  const total = Number((db.prepare(`SELECT count(*) AS total FROM media_fts JOIN media m ON m.id = media_fts.id WHERE ${whereSql}`).get(...params) as any)?.total || 0);
  const sort = tag(options.sort || "relevance");
  const order = sort === "oldest" ? "m.created_at ASC, m.id ASC" : sort === "newest" ? "m.created_at DESC, m.id ASC" : "rank ASC, m.created_at DESC, m.id ASC";
  const rows = db.prepare(`
    SELECT m.payload, bm25(media_fts, 0.0, 10.0, 9.0, 8.0, 6.0, 5.0, 3.0, 2.0, 1.0) AS rank
    FROM media_fts JOIN media m ON m.id = media_fts.id
    WHERE ${whereSql}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `).all(...params, take, offset) as any[];
  const generatedAt = String((db.prepare("SELECT value FROM meta WHERE key = 'generatedAt'").get() as any)?.value || "");
  return {
    ready: true,
    items: rows.map((row) => JSON.parse(String(row.payload || "{}"))),
    total,
    generatedAt,
    durationMs: Date.now() - startedAt,
  };
}

// Category preview cards only need a small newest-first window, not the
// catalogue-wide COUNT(*) performed by browseVaultIndex. Starting from the
// category lookup index also avoids scanning unrelated recent media for rare
// categories such as comics.
export function browseVaultCategoryPreview(categoryRaw: string, takeRaw = 24, offsetRaw = 0) {
  const db = readIndex();
  const category = tag(categoryRaw);
  if (!category || category === "all" || category === "latest") return { items: [] as any[] };
  const take = Math.max(1, Math.min(72, Math.floor(Number(takeRaw || 24))));
  const offset = Math.max(0, Math.min(200000, Math.floor(Number(offsetRaw || 0))));
  const rows = db.prepare(`
    SELECT m.payload
    FROM media_category c JOIN media m ON m.id = c.id
    WHERE c.category = ? AND m.state = 'ACTIVE'
      AND m.review_state NOT IN ('HIDDEN','DELETED') AND ${PUBLIC_MEDIA_SQL}
    ORDER BY c.created_at DESC
    LIMIT ? OFFSET ?
  `).all(category, take, offset) as Array<{ payload: string }>;
  return { items: rows.map((row) => JSON.parse(String(row.payload || "{}"))) };
}

export function browseVaultIndex(options: Omit<SearchOptions, "query">) {
  const startedAt = Date.now();
  const db = readIndex();
  const category = tag(options.category || "all");
  const take = Math.max(1, Math.min(72, Math.floor(Number(options.take || 24))));
  const offset = Math.max(0, Math.min(200000, Math.floor(Number(options.offset || 0))));
  const where = ["m.state = 'ACTIVE'", "m.review_state NOT IN ('HIDDEN','DELETED')", PUBLIC_MEDIA_SQL];
  const params: any[] = [];
  if (category && !["all", "latest"].includes(category)) {
    where.push("EXISTS (SELECT 1 FROM media_category c WHERE c.id = m.id AND c.category = ?)");
    params.push(category);
  }
  if (options.mediaKind) {
    where.push("EXISTS (SELECT 1 FROM media_category k WHERE k.id = m.id AND k.category = ?)");
    params.push(options.mediaKind === "video" ? "videos" : "images");
  }
  if (options.attributedOnly) where.push("m.attributed = 1");
  const excluded = (options.excludedIds || []).map((id) => clean(id, 280)).filter(Boolean).slice(0, 5000);
  if (excluded.length) {
    where.push(`m.id NOT IN (${excluded.map(() => "?").join(",")})`);
    params.push(...excluded);
  }
  const order = tag(options.sort || "newest") === "oldest" ? "m.created_at ASC" : "m.created_at DESC";
  const whereSql = where.join(" AND ");
  const total = Number((db.prepare(`SELECT count(*) AS total FROM media m WHERE ${whereSql}`).get(...params) as any)?.total || 0);
  const rows = db.prepare(`SELECT m.payload FROM media m WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, take, offset) as Array<{ payload: string }>;
  const generatedAt = String((db.prepare("SELECT value FROM meta WHERE key = 'generatedAt'").get() as any)?.value || "");
  return {
    ready: true,
    items: rows.map((row) => JSON.parse(String(row.payload || "{}"))),
    total,
    generatedAt,
    durationMs: Date.now() - startedAt,
  };
}

// Admin moderation needs the complete current day, not the bounded hot
// snapshot used by visitor-facing cards. The created_at index makes this a
// small range read; recent unindexed ingests are merged by the admin route.
export function listRecentVaultIndexItems(since: Date, limit = 5000) {
  if (!fs.existsSync(INDEX_PATH)) return [];
  const db = readIndex();
  const start = since.getTime();
  if (!Number.isFinite(start)) return [];
  const take = Math.max(1, Math.min(10000, Math.floor(limit)));
  const rows = db.prepare(`SELECT m.payload FROM media m
    WHERE m.created_at >= ? AND m.state = 'ACTIVE'
      AND m.review_state NOT IN ('HIDDEN','DELETED') AND ${PUBLIC_MEDIA_SQL}
    ORDER BY m.created_at DESC LIMIT ?`).all(start, take) as Array<{ payload: string }>;
  return rows.map((row) => JSON.parse(String(row.payload || "{}")));
}
