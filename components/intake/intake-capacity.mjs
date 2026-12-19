import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const GROWTH_TARGET = Object.freeze({ totalPerDay: 3000, perHour: 125, metric: 'unique usable public items; not downloads, pages or conversion jobs', automaticDeletion: false });
const hash = value => createHash('sha256').update(value).digest('hex');
const stable = value => JSON.stringify(value);
const snapshots = new WeakMap();

export function trackPool(pool) {
  snapshots.set(pool, { ...structuredClone(pool), items: new Map((pool.items || []).map(item => [item.key, stable(item)])) });
  return pool;
}

export function mergePool(current, incoming) {
  const baseline = snapshots.get(incoming);
  if (!baseline) throw new Error('IMAGE_POOL_SNAPSHOT_REQUIRED');
  const items = new Map((current.items || []).map(item => [item.key, item]));
  for (const item of incoming.items || []) {
    if (!item.key) throw new Error('IMAGE_POOL_ITEM_KEY_REQUIRED');
    const before = baseline.items.get(item.key), after = stable(item), live = items.get(item.key);
    if (before === after) {
      // Keep in-flight batch item references when the disk row is unchanged.
      // A checkpoint must not detach the remaining serial upload candidates.
      if (live && stable(live) === before) items.set(item.key, item);
      continue;
    }
    if (live && before !== undefined && stable(live) !== before && stable(live) !== after) throw new Error('IMAGE_POOL_STALE_ITEM');
    if (live && before === undefined && stable(live) !== after) throw new Error('IMAGE_POOL_CONCURRENT_INSERT');
    items.set(item.key, item);
  }
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'items') continue;
    if (stable(value) !== stable(baseline[key])) merged[key] = value;
  }
  for (const key of ['uploadCursor', 'discoveryCursor']) merged[key] = Math.max(Number(current[key]) || 0, Number(incoming[key]) || 0);
  merged.items = [...items.values()].sort((a,b) => (Date.parse(b.addedAt || b.createdAt) || 0) - (Date.parse(a.addedAt || a.createdAt) || 0));
  return merged;
}

export function hotPoolItems(items, retainedTerminal = 2000) {
  let terminals = 0;
  return items.filter(item => ['candidate','failed','publishing'].includes(item.status) || terminals++ < retainedTerminal);
}

export class IntakeIdentityLedger {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS picture_history (item_key TEXT NOT NULL, snapshot_hash TEXT NOT NULL, data TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(item_key,snapshot_hash));
      CREATE TABLE IF NOT EXISTS picture_identity (item_key TEXT PRIMARY KEY, source_hash TEXT NOT NULL, content_hash TEXT NOT NULL, status TEXT NOT NULL, vault_id TEXT NOT NULL, vault_url TEXT NOT NULL, published_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS picture_source_hash ON picture_identity(source_hash);
      CREATE INDEX IF NOT EXISTS picture_content_hash ON picture_identity(content_hash);`);
    this.putHistory = this.db.prepare('INSERT OR IGNORE INTO picture_history VALUES (?,?,?,?)');
    this.putIdentity = this.db.prepare(`INSERT INTO picture_identity VALUES (?,?,?,?,?,?,?) ON CONFLICT(item_key) DO UPDATE SET source_hash=excluded.source_hash, content_hash=excluded.content_hash, status=excluded.status, vault_id=excluded.vault_id, vault_url=excluded.vault_url, published_at=excluded.published_at`);
  }
  remember(items) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        if (!item.key) continue;
        const data = stable(item), contentHash = item.contentHash || item.originalPixelReview?.sha256 || '';
        this.putHistory.run(item.key, hash(data), data, new Date().toISOString());
        this.putIdentity.run(item.key, hash(String(item.sourceImageUrl || '')), /^[a-f0-9]{64}$/i.test(contentHash) ? contentHash.toLowerCase() : '', item.status || '', item.vaultItemId || '', item.vaultUrl || '', item.vaultedAt || '');
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  hasSource(key, imageUrl) {
    return Boolean(this.db.prepare("SELECT 1 FROM picture_identity WHERE (item_key=? OR source_hash=?) AND status NOT IN ('candidate','failed','publishing') LIMIT 1").get(key, hash(String(imageUrl))));
  }
  published(contentHash) {
    if (!/^[a-f0-9]{64}$/i.test(contentHash || '')) return null;
    return this.db.prepare("SELECT vault_id AS id,vault_url AS url,published_at AS publishedAt FROM picture_identity WHERE content_hash=? AND status='vaulted' AND vault_id<>'' AND vault_url<>'' LIMIT 1").get(contentHash.toLowerCase()) || null;
  }
  summary() {
    return { retainedIdentities: this.db.prepare('SELECT count(*) AS n FROM picture_identity').get().n, retainedSnapshots: this.db.prepare('SELECT count(*) AS n FROM picture_history').get().n };
  }
  close() { this.db.close(); }
}

export function pictureBatchPlan({ requested = 1, pcAvailable = false, helperHealthy = false, siteHealthy = false } = {}) {
  if (!helperHealthy || !siteHealthy) return { count: 0, mode: 'capacity_hold', budgetMs: 0 };
  return { count: pcAvailable ? Math.max(1, Math.min(4, Number(requested) || 1)) : 1, mode: pcAvailable ? 'pc_assisted' : 'helper_serial', budgetMs: 90000 };
}

export function pictureIdentity(bytes) { return hash(bytes); }

export async function boundedPictureBody(response, maximum = 32 * 1024 * 1024) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maximum) { await response.body?.cancel(); throw new Error('IMAGE_BYTES_UNSUPPORTED'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > maximum) throw new Error('IMAGE_BYTES_UNSUPPORTED');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
