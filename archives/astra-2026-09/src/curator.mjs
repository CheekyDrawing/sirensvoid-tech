import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { repostClassFor } from "./phase4-repost-governance.mjs";

const MINOR_RE = /\b(?:under[ -]?18|underage|minors?|children?|child|kids?|preteen|teen(?:age|ager)?s?|school ?(?:girl|boy)|loli(?:con)?|shota(?:con)?|ageplay|cub(?:s)?)\b/i;
const NONCONSENSUAL_RE = /\b(?:hidden ?cam|spy ?cam|leaked|stolen|revenge porn|unconscious|drugged|forced|rape)\b/i;
const PROMOTIONAL_SOURCE_RE = /\b(?:full (?:video|scene|here)|watch full|generate your own|(?:\d{1,2}%\s+off)|affiliate|referral|subscribe|join my|check (?:it|this) (?:out|now)|click (?:the )?link|link in bio|promo code|limited offer)\b|https?:\/\/[^\s]+(?:ref|aff|utm_)=/i;
const REPOST_SIGNAL_RE = /\b(?:repost(?:ed)?|via|credit(?:s)?|source|artist)\s*[:@-]|\b(?:rt|qrt)\s+@/i;
const LANE_RULES = [
  ["comic", /\b(?:comic|comics|doujin|manga|manhwa|webtoon)\b/i],
  ["cumshot", /\b(?:cumshot|cum shot|facial|creampie|cum load|bukkake|cum)\b/i],
  ["shemale", /\b(?:trans|shemale|tgirl|t-girl|ladyboy|transgender)\b/i],
  ["gay", /\b(?:gay|gayporn|gay sex|male[- ]on[- ]male|men with men|two men)\b/i],
  ["lesbian", /\b(?:lesbian|lesbians|lesbian porn|girl[- ]on[- ]girl|women with women|two women|sapphic)\b/i],
  ["3d-futa", /\b(?:3d|sfm|blender|hentai|anime|animated|animation|cartoon|futa|futanari|rule ?34|mmd)\b/i],
  ["real", /\b(?:real people|real porn|amateur|homemade|milf|wife|couple|solo model|webcam)\b/i]
];
const OWN_SUBREDDITS = Object.freeze({
  "3d-futa": "sirensvoidporn",
  real: "sirensvoidrealporn",
  cumshot: "Sirensvoidcumporn",
  shemale: "Sirensvoidshemaleporn",
  gay: "sirensvoidgayporn",
  lesbian: "Sirensvoidlesbianporn",
  comic: "sirensvoidcomicporn"
});

function now() { return new Date().toISOString(); }
function clean(value, max = 2000) { return String(value || "").replace(/\s+/g, " ").trim().slice(0, max); }
function sha(value) { return crypto.createHash("sha256").update(String(value || "")).digest("hex"); }
function dayKey(value = Date.now()) { return new Date(value).toISOString().slice(0, 10); }
function platformForUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    if (["x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixvx.com", "fixupx.com"].includes(host)) return "x";
    if (host === "bsky.app" || host.endsWith(".bsky.social")) return "bluesky";
    if (host === "reddit.com" || host.endsWith(".reddit.com") || host === "redd.it") return "reddit";
  } catch {}
  return "other";
}
function sourceAuthorForUrl(value) {
  try {
    const url = new URL(value);
    const segments = url.pathname.split("/").filter(Boolean);
    if (platformForUrl(value) === "x") return clean(segments[0], 120).replace(/^@/, "").toLowerCase();
    if (platformForUrl(value) === "bluesky" && segments[0] === "profile") return clean(segments[1], 160).replace(/^@/, "").toLowerCase();
    if (platformForUrl(value) === "reddit") return clean(segments[1] || "", 120).toLowerCase();
  } catch {}
  return "";
}
function normaliseCreator(value) {
  return clean(value, 160).replace(/^@+/, "").replace(/\s*[🔞]+\s*$/u, "").trim().toLowerCase();
}
function sourceQualityDecision(input = {}, trustedCreators = []) {
  const sourceUrl = canonicalUrl(input.sourceUrl || input.url);
  const platform = clean(input.sourcePlatform || platformForUrl(sourceUrl), 30);
  const urlAuthor = sourceAuthorForUrl(sourceUrl);
  // A canonical Reddit post URL contains the subreddit, not the submitter.
  // The authenticated discovery scan supplies the actual Reddit author.
  const author = platform === "reddit"
    ? normaliseCreator(input.creator || input.author || input.sourceAuthor || "")
    : urlAuthor;
  const title = clean([input.title, input.description, input.text].filter(Boolean).join(" "), 3000);
  const creator = normaliseCreator(input.creator || input.artist || input.handle || "");
  const trusted = new Set((trustedCreators || []).map(normaliseCreator).filter(Boolean));
  const hashtagCount = (title.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  const externalHandles = [...title.matchAll(/@([A-Za-z0-9_.-]{2,80})/g)].map((match) => match[1].toLowerCase()).filter((handle) => handle !== author && !author.startsWith(`${handle}.`));
  const promotional = PROMOTIONAL_SOURCE_RE.test(title);
  const repostSignal = REPOST_SIGNAL_RE.test(title) || externalHandles.length > 0 && /\b(?:artist|credit|source|via)\b/i.test(title);
  const aggregator = hashtagCount >= 10 || promotional;
  const authorTrusted = Boolean(author && (trusted.has(author) || [...trusted].some((entry) => author.startsWith(`${entry}.`) || entry.startsWith(`${author}.`))));
  const creatorMatchesAuthor = Boolean(creator && author && (creator === author || author.startsWith(`${creator}.`) || creator.startsWith(`${author}.`)));
  const firstPersonOriginal = /\b(?:i|i'm|i've|my|mine|we|our)\b/i.test(title) && !repostSignal;
  let reason = "";
  if (["x", "bluesky"].includes(platform) && promotional) reason = "PROMOTIONAL_SOURCE";
  else if (["x", "bluesky"].includes(platform) && hashtagCount >= 10) reason = "AGGREGATOR_SOURCE";
  else if (["x", "bluesky"].includes(platform) && repostSignal && !authorTrusted) reason = "ORIGINAL_CREATOR_UNCERTAIN";
  const score = Math.max(0, Math.min(100,
    35 + (authorTrusted ? 40 : 0) + (creatorMatchesAuthor ? 15 : 0) + (firstPersonOriginal ? 10 : 0)
    - (aggregator ? 45 : 0) - (repostSignal ? 25 : 0)));
  return { allowed: !reason, reason, score, author, creator, authorTrusted, creatorMatchesAuthor, firstPersonOriginal, promotional, repostSignal, hashtagCount, externalHandles: externalHandles.slice(0, 8) };
}
function canonicalUrl(value) {
  try {
    const url = new URL(value);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (/^(?:utm_|ref|context|share)/i.test(key)) url.searchParams.delete(key);
    return url.toString().replace(/\/$/, "");
  } catch { return clean(value, 2000); }
}
function routeLane(input = {}) {
  const declared = clean(input.lane || input.scoutBucket, 40).toLowerCase();
  if (OWN_SUBREDDITS[declared]) return { lane: declared, confidence: "declared" };
  const evidence = [input.title, input.description, input.text, input.sourceLabel, ...(input.tags || [])].map(String).join(" ");
  const matches = LANE_RULES.filter(([, pattern]) => pattern.test(evidence)).map(([lane]) => lane);
  if (matches.length !== 1) return { lane: "", confidence: matches.length ? "ambiguous" : "unknown", matches };
  return { lane: matches[0], confidence: "keyword", matches };
}
function safetyDecision(input = {}) {
  const evidence = [input.title, input.description, input.text, input.alt, ...(input.tags || [])].map(String).join(" ");
  if (MINOR_RE.test(evidence)) return { allowed: false, reason: "MINOR_CODED" };
  if (NONCONSENSUAL_RE.test(evidence)) return { allowed: false, reason: "NONCONSENSUAL_OR_UNCERTAIN" };
  if (input.adultVerified !== true && input.nsfw !== true) return { allowed: false, reason: "ADULT_EVIDENCE_REQUIRED" };
  return { allowed: true, reason: "" };
}
function reactionFor(input, reactions, used = []) {
  const configured = Array.isArray(reactions) && reactions.length ? reactions : [
    "Fuck, that's hot 🔥", "That is ridiculously hot.", "Okay, this one is unreal 🔥",
    "Could not scroll past this.", "This deserves a repost 🔥", "Yeah… this is seriously hot."
  ];
  const openers = ["Okay", "Honestly", "Damn", "Wow", "Yeah", "Well", "Seriously", "No words", "Had to share this", "Could not scroll past this"];
  const endings = ["this is hot 🔥", "this one is unreal", "that is ridiculously hot", "this deserves the timeline", "this caught my attention", "this is wild", "that looks incredible", "this one wins", "this is seriously good", "that is next level"];
  const values = [...new Set([...configured, ...openers.flatMap((opener) => endings.map((ending) => `${opener}… ${ending}.`))])];
  const already = new Set(used.map((value) => clean(value, 300).toLowerCase()).filter(Boolean));
  const start = parseInt(sha(input.sourceUrl || input.url).slice(0, 8), 16) % values.length;
  for (let offset = 0; offset < values.length; offset += 1) {
    const candidate = values[(start + offset) % values.length];
    if (!already.has(candidate.toLowerCase())) return candidate;
  }
  return `${values[start]} · ${sha(`${input.sourceUrl || input.url}|${Date.now()}`).slice(0, 4)}`;
}

export function createCurator({ root, config = {}, audit = async () => {} } = {}) {
  const cfg = {
    enabled: false,
    approvalOnly: true,
    autoDiscover: true,
    pollMs: 300000,
    maxOutboundRedditPerDay: 2,
    maxInboundRedditPerDay: 5,
    inboundRedditMaxPerLanePerDay: 1,
    maxSocialRepostsPerPlatformPerDay: 2,
    minimumSocialSourceQuality: 50,
    candidateMaxAgeHours: 48,
    ruleSnapshotMaxAgeHours: 24,
    outboundCommunities: [],
    reactions: [],
    ...config
  };
  const dataDir = path.join(root, "data");
  const file = path.join(dataDir, "curator.json");
  const ledgerFile = path.join(dataDir, "curator-ledger.json");
  const scoutFile = path.join(dataDir, "scout.json");

  async function readJson(target, fallback) {
    try { return JSON.parse(await readFile(target, "utf8")); } catch { return structuredClone(fallback); }
  }
  async function writeJson(target, value) {
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    let lastError;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await rename(tmp, target);
        return;
      } catch (error) {
        lastError = error;
        if (!["EPERM", "EBUSY", "EACCES"].includes(error?.code) || attempt === 7) throw error;
        await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
      }
    }
    throw lastError;
  }
  async function state() {
    const value = await readJson(file, { version: 1, enabled: true, items: [], rejected: [], lastDiscoveryAt: "" });
    value.items = Array.isArray(value.items) ? value.items : [];
    value.rejected = Array.isArray(value.rejected) ? value.rejected : [];
    for (const item of value.items) {
      if (item?.kind !== "social_repost") continue;
      item.distributionMode ||= "native_repost";
      item.sourceOwnership ||= "third_party";
      item.targetPlatform ||= item.sourcePlatform;
      item.sourceAuthor ||= sourceAuthorForUrl(item.sourceUrl);
      if (item.attributionPreserved === undefined) item.attributionPreserved = Boolean(item.sourceAuthor);
    }
    return value;
  }
  async function ledger() {
    const value = await readJson(ledgerFile, { version: 1, entries: [] });
    value.entries = Array.isArray(value.entries) ? value.entries : [];
    return value;
  }
  function identity(input) {
    const sourceUrl = canonicalUrl(input.sourceUrl || input.url);
    return {
      sourceUrl,
      sourcePlatform: clean(input.sourcePlatform || platformForUrl(sourceUrl), 30),
      sourcePostId: clean(input.sourcePostId || sourceUrl.match(/(?:status|comments|post)\/([^/?#]+)/i)?.[1], 160),
      mediaFingerprint: clean(input.mediaFingerprint || input.mediaSha256, 160),
      key: sha([sourceUrl, input.mediaFingerprint || input.mediaSha256 || ""].join("|"))
    };
  }
  async function seen(input, targetPlatform = "", destination = "") {
    const id = identity(input);
    const [s, l] = await Promise.all([state(), ledger()]);
    // A human rejection is a durable curation decision. Keep it in the
    // identity history so the next discovery pass cannot offer the same
    // source again. Automatic rejections (for example a temporary daily
    // limit) remain eligible on a later day.
    const durableRejected = s.rejected.filter((item) => item.rejectionReason === "OPERATOR_REJECTED");
    return [...s.items, ...l.entries, ...durableRejected].some((item) => {
      const sameSource = item.identityKey === id.key || (id.sourcePostId && item.sourcePlatform === id.sourcePlatform && item.sourcePostId === id.sourcePostId);
      const sameMedia = id.mediaFingerprint && item.mediaFingerprint === id.mediaFingerprint;
      if (!sameSource && !sameMedia) return false;
      if (targetPlatform && item.targetPlatform !== targetPlatform) return false;
      return !destination || clean(item.destination, 100).toLowerCase() === clean(destination, 100).toLowerCase();
    });
  }
  function validCommunityRule(community, lane) {
    if (!community || community.enabled !== true || community.allowsReposts !== true || community.allowsPromotion !== true) return { ok: false, reason: "COMMUNITY_NOT_APPROVED" };
    if (!Array.isArray(community.lanes) || !community.lanes.includes(lane)) return { ok: false, reason: "LANE_NOT_ALLOWED" };
    const checked = Date.parse(community.rulesCheckedAt || 0);
    if (!Number.isFinite(checked) || Date.now() - checked > cfg.ruleSnapshotMaxAgeHours * 3600000) return { ok: false, reason: "RULE_SNAPSHOT_STALE" };
    if (!clean(community.rulesHash, 160)) return { ok: false, reason: "RULE_HASH_REQUIRED" };
    return { ok: true };
  }
  async function enqueue(input = {}) {
    const s = await state();
    const l = await ledger();
    const id = identity(input);
    const safety = safetyDecision(input);
    const route = routeLane(input);
    const trustedCreators = [...(cfg.trustedCreators || []), ...l.entries.filter((entry) => entry.state === "published").flatMap((entry) => [entry.sourceAuthor, entry.creator, sourceAuthorForUrl(entry.sourceUrl)])];
    const sourceQuality = sourceQualityDecision({ ...input, ...id }, trustedCreators);
    const kind = clean(input.kind, 40);
    const targetPlatform = kind === "social_repost" ? id.sourcePlatform : "reddit";
    let destination = clean(input.destination, 100);
    let rejection = "";
    if (!safety.allowed) rejection = safety.reason;
    else if (!route.lane) rejection = `LANE_${route.confidence.toUpperCase()}`;
    else if (!["inbound_reddit", "outbound_reddit", "social_repost"].includes(kind)) rejection = "KIND_INVALID";
    else if (kind === "inbound_reddit") destination = OWN_SUBREDDITS[route.lane];
    else if (kind === "social_repost" && !["x", "bluesky"].includes(id.sourcePlatform)) rejection = "SOCIAL_SOURCE_UNSUPPORTED";
    else if (kind === "social_repost" && clean(input.targetPlatform || targetPlatform, 30) !== id.sourcePlatform) rejection = "NATIVE_REPOST_PLATFORM_MISMATCH";
    else if (kind === "social_repost" && input.downloadedMedia === true) rejection = "DOWNLOADED_SAME_NETWORK_REPOST_FORBIDDEN";
    else if (kind === "social_repost" && !sourceQuality.allowed) rejection = sourceQuality.reason;
    else if (kind === "social_repost" && sourceQuality.score < Number(cfg.minimumSocialSourceQuality || 50)) rejection = "SOURCE_CONFIDENCE_TOO_LOW";
    else if (kind === "outbound_reddit" && route.lane === "comic") {
      rejection = "REDDIT_COMIC_PUBLISHING_DISABLED";
    }
    else if (kind === "outbound_reddit") {
      const community = cfg.outboundCommunities.find((item) => clean(item.subreddit, 100).toLowerCase() === destination.toLowerCase());
      const rules = validCommunityRule(community, route.lane);
      if (!rules.ok) rejection = rules.reason;
    }
    // Inbound Reddit material is globally unique across every SirensVoid
    // subreddit. Destination-scoped checking allowed the same source post or
    // media fingerprint to enter a second lane after a later reclassification.
    // Outbound promotion remains destination-scoped because one owned post may
    // legitimately be crossposted to different, independently approved groups.
    const duplicateDestination = kind === "inbound_reddit" ? "" : destination;
    if (!rejection && await seen(input, targetPlatform, duplicateDestination)) rejection = "DUPLICATE_SOURCE_OR_MEDIA";
    if (!rejection) {
      const today = dayKey();
      const used = [...s.items, ...l.entries].filter((item) => dayKey(Date.parse(item.createdAt || item.publishedAt || 0)) === today
        && item.kind === kind
        && (kind !== "social_repost" || item.targetPlatform === targetPlatform)).length;
      const maximum = kind === "outbound_reddit"
        ? cfg.maxOutboundRedditPerDay
        : kind === "inbound_reddit"
          ? cfg.maxInboundRedditPerDay
          : cfg.maxSocialRepostsPerPlatformPerDay;
      if (Number(maximum) > 0 && used >= Number(maximum)) rejection = "DAILY_LIMIT_REACHED";
      if (!rejection && kind === "inbound_reddit") {
        const laneMaximum = Math.max(0, Number(cfg.inboundRedditMaxPerLanePerDay || 0));
        const laneUsed = [...s.items, ...l.entries].filter((item) => dayKey(Date.parse(item.createdAt || item.publishedAt || 0)) === today
          && item.kind === kind && item.lane === route.lane).length;
        if (laneMaximum > 0 && laneUsed >= laneMaximum) rejection = "LANE_DAILY_LIMIT_REACHED";
      }
    }
    const base = {
      id: crypto.randomUUID(), kind, state: rejection ? "rejected" : "pending_approval", createdAt: now(),
      identityKey: id.key, ...id, mediaFingerprint: id.mediaFingerprint, targetPlatform, destination,
      lane: route.lane, laneConfidence: route.confidence, title: clean(input.title, 300), creator: clean(input.creator, 160),
      sourceAuthor: sourceQuality.author, sourceQuality,
      reaction: kind === "social_repost" ? reactionFor(id, cfg.reactions, [
        ...s.items.map((item) => item.reaction),
        ...s.rejected.map((item) => item.reaction),
        ...l.entries.map((item) => item.reaction)
      ]) : "",
      distributionMode: kind === "social_repost"
        ? (clean(input.nativeAction, 30) === "repost" ? "native_repost" : "native_quote")
        : ["inbound_reddit", "outbound_reddit"].includes(kind) ? "native_crosspost" : "",
      sourceOwnership: kind === "social_repost" || kind === "inbound_reddit" ? "third_party" : "sirensvoid_owned_post",
      attributionPreserved: kind === "social_repost" ? Boolean(sourceQuality.author) : Boolean(clean(input.creator || input.author, 160)),
      adultVerified: input.adultVerified === true || input.nsfw === true, rejectionReason: rejection,
      ruleSnapshot: kind === "outbound_reddit" ? cfg.outboundCommunities.find((item) => clean(item.subreddit, 100).toLowerCase() === destination.toLowerCase()) || null : null
    };
    if (rejection) s.rejected.unshift(base); else s.items.push(base);
    s.rejected = s.rejected.slice(0, 2000);
    await writeJson(file, s);
    await audit(rejection ? "curator.rejected" : "curator.queued", { id: base.id, kind, sourceUrl: id.sourceUrl, lane: route.lane, destination, reason: rejection });
    return base;
  }
  async function discover() {
    if (!cfg.enabled || !cfg.autoDiscover || !existsSync(scoutFile)) return { skipped: "disabled" };
    const s = await state();
    if (s.enabled === false) return { skipped: "state_disabled" };
    const scout = await readJson(scoutFile, { candidates: [] });
    // Do not reconsider sources that already failed a durable safety or quality
    // rule. Previously the same aggregator could be rejected every discovery
    // tick, growing curator.json and preventing the worker reaching good stock.
    // Capacity/age failures remain retryable because those conditions change.
    const retryableRejections = new Set(["DAILY_LIMIT_REACHED", "LANE_DAILY_LIMIT_REACHED", "CANDIDATE_STALE"]);
    const blockedSources = new Set((s.rejected || [])
      .filter((item) => item?.sourceUrl && !retryableRejections.has(String(item.rejectionReason || "")))
      .map((item) => canonicalUrl(item.sourceUrl)));
    const recent = (scout.candidates || []).filter((item) => {
      if (!item?.url || !["verified", "ready", "approved", "converted"].includes(String(item.status || "").toLowerCase())) return false;
      const sourceUrl = canonicalUrl(item.originalXUrl || item.xBookmarkUrl || item.url);
      return !blockedSources.has(sourceUrl);
    }).slice(-500);
    const ledgerNow = await ledger();
    const today = dayKey();
    const laneUse = [...s.items, ...ledgerNow.entries].filter((item) => dayKey(Date.parse(item.createdAt || item.publishedAt || 0)) === today)
      .reduce((acc, item) => { if (item.lane) acc[item.lane] = (acc[item.lane] || 0) + 1; return acc; }, {});
    const trustedCreators = [...(cfg.trustedCreators || []), ...ledgerNow.entries.filter((entry) => entry.state === "published").flatMap((entry) => [entry.sourceAuthor, entry.creator, sourceAuthorForUrl(entry.sourceUrl)])];
    recent.sort((left, right) => {
      const leftUrl = left.originalXUrl || left.xBookmarkUrl || left.url;
      const rightUrl = right.originalXUrl || right.xBookmarkUrl || right.url;
      const leftLane = routeLane(left).lane;
      const rightLane = routeLane(right).lane;
      const laneDelta = Number(laneUse[leftLane] || 0) - Number(laneUse[rightLane] || 0);
      if (laneDelta) return laneDelta;
      return sourceQualityDecision({ ...right, sourceUrl: rightUrl }, trustedCreators).score - sourceQualityDecision({ ...left, sourceUrl: leftUrl }, trustedCreators).score;
    });
    let queued = 0;
    const attempted = { reddit: 0, x: 0, bluesky: 0 };
    for (const candidate of recent) {
      const platform = platformForUrl(candidate.originalXUrl || candidate.xBookmarkUrl || candidate.url);
      if (!(["x", "bluesky", "reddit"].includes(platform))) continue;
      const limit = platform === "reddit" ? Number(cfg.maxInboundRedditPerDay || 0) : Number(cfg.maxSocialRepostsPerPlatformPerDay || 0);
      if (limit > 0 && attempted[platform] >= limit) continue;
      const sourceUrl = candidate.originalXUrl || candidate.xBookmarkUrl || candidate.url;
      const kind = platform === "reddit" ? "inbound_reddit" : "social_repost";
      const result = await enqueue({ ...candidate, kind, sourceUrl, sourcePlatform: platform, nativeAction: kind === "social_repost" ? "repost" : "", adultVerified: Boolean(candidate.verification?.adult === true || candidate.qualityVerifiedAt || candidate.verifiedAt), mediaFingerprint: candidate.verification?.mediaSha256 || candidate.mediaSha256 || "" });
      if (result.state === "pending_approval") { queued += 1; attempted[platform] += 1; laneUse[result.lane] = Number(laneUse[result.lane] || 0) + 1; }
    }
    const latest = await state();
    latest.lastDiscoveryAt = now();
    await writeJson(file, latest);
    return { scanned: recent.length, queued };
  }
  async function decide(id, decision, note = "") {
    const s = await state();
    const item = s.items.find((entry) => entry.id === id);
    if (!item) throw new Error("CURATOR_ITEM_NOT_FOUND");
    if (item.state !== "pending_approval") throw new Error("CURATOR_ITEM_NOT_PENDING");
    item.state = decision === "approve" ? "approved" : "rejected";
    item.reviewedAt = now(); item.reviewNote = clean(note, 500);
    if (item.state === "rejected") { item.rejectionReason = "OPERATOR_REJECTED"; s.rejected.unshift(item); s.items = s.items.filter((entry) => entry.id !== id); }
    await writeJson(file, s);
    await audit(`curator.${item.state}`, { id, kind: item.kind, destination: item.destination, note: item.reviewNote });
    return item;
  }
  async function getItem(id) {
    const s = await state();
    return s.items.find((entry) => entry.id === id) || null;
  }
  async function recordPublished(id, proof = {}) {
    const s = await state();
    const index = s.items.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error("CURATOR_ITEM_NOT_FOUND");
    const item = s.items[index];
    const l = await ledger();
    const entry = { ...item, repostClass: repostClassFor(item), state: "published", publishedAt: now(), targetPostUrl: clean(proof.targetPostUrl, 2000), targetPostId: clean(proof.targetPostId, 160) };
    l.entries.unshift(entry); l.entries = l.entries.slice(0, 50000); s.items.splice(index, 1);
    await Promise.all([writeJson(file, s), writeJson(ledgerFile, l)]);
    return entry;
  }
  async function recordFailed(id, error = "") {
    const s = await state();
    const item = s.items.find((entry) => entry.id === id);
    if (!item) throw new Error("CURATOR_ITEM_NOT_FOUND");
    item.state = "failed";
    item.failedAt = now();
    item.failureReason = clean(error, 500);
    await writeJson(file, s);
    await audit("curator.failed", { id, kind: item.kind, destination: item.destination, error: item.failureReason });
    return item;
  }
  async function expireStale() {
    const s = await state();
    const maximumAgeMs = Math.max(1, Number(cfg.candidateMaxAgeHours || 48)) * 3600000;
    const expired = [];
    for (const item of s.items) {
      if (!["pending_approval", "approved"].includes(item?.state)) continue;
      const created = Date.parse(item.createdAt || 0);
      if (!Number.isFinite(created) || Date.now() - created <= maximumAgeMs) continue;
      item.state = "expired";
      item.expiredAt = now();
      item.rejectionReason = "CANDIDATE_STALE";
      expired.push(item);
    }
    if (expired.length) {
      s.items = s.items.filter((item) => item.state !== "expired");
      s.rejected.unshift(...expired);
      s.rejected = s.rejected.slice(0, 2000);
      await writeJson(file, s);
      await audit("curator.stale_expired", { count: expired.length, ids: expired.map((item) => item.id) });
    }
    return { expired: expired.length };
  }
  async function status() {
    const [s, l] = await Promise.all([state(), ledger()]);
    const counts = s.items.reduce((acc, item) => { acc[item.state] = (acc[item.state] || 0) + 1; return acc; }, {});
    const laneCounts = [...s.items, ...l.entries].reduce((acc, item) => { if (item.lane) acc[item.lane] = (acc[item.lane] || 0) + 1; return acc; }, {});
    const rejectionCounts = s.rejected.reduce((acc, item) => { const reason = item.rejectionReason || "UNKNOWN"; acc[reason] = (acc[reason] || 0) + 1; return acc; }, {});
    const trustedCreators = [...new Set([...(cfg.trustedCreators || []), ...l.entries.filter((entry) => entry.state === "published").flatMap((entry) => [entry.sourceAuthor, entry.creator, sourceAuthorForUrl(entry.sourceUrl)])].map(normaliseCreator).filter(Boolean))];
    const repostClasses = l.entries.reduce((acc, entry) => { const key = entry.repostClass || repostClassFor(entry) || "unclassified"; acc[key] = (acc[key] || 0) + 1; return acc; }, {});
    return { enabled: cfg.enabled && s.enabled !== false, approvalOnly: cfg.approvalOnly !== false, counts, laneCounts, rejectionCounts, repostClasses, trustedCreators, rejected: s.rejected.length, published: l.entries.length, lastDiscoveryAt: s.lastDiscoveryAt || "", items: s.items.slice(0, 100), recentRejected: s.rejected.slice(0, 20) };
  }
  return { cfg, discover, enqueue, decide, getItem, recordPublished, recordFailed, expireStale, status, seen, routeLane, safetyDecision, ownSubreddits: OWN_SUBREDDITS };
}

export const curatorInternals = { platformForUrl, canonicalUrl, sourceAuthorForUrl, sourceQualityDecision, routeLane, safetyDecision, OWN_SUBREDDITS };
