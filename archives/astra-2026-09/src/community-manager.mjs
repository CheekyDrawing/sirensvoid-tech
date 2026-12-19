import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const PLATFORMS = new Set(["reddit", "x", "bluesky", "mastodon"]);
const DETECTIONS = new Set(["genuine_reply", "question", "mention", "moderator_message", "removal", "warning", "dispute"]);
const SAFE_TYPES = new Set(["thanks", "link_clarification", "credit_correction_ack", "site_help"]);
const HARD_ESCALATE = /\b(?:moderator|modmail|removed|removal|warning|strike|suspend|ban(?:ned)?|appeal|dispute|copyright|dmca|ownership|own(?:er|ership)?|stolen|under\s*18|underage|minor|young|teen|school|loli|shota|age\??|legal\??|report(?:ed)?|threat|lawyer|police)\b/i;
const THANKS = /^(?:thank(?:s| you)|love (?:it|this)|great|awesome|nice|hot|amazing|perfect|🔥|❤️|❤)[!. ]*$/i;
const LINK = /\b(?:where(?:'s| is) (?:the )?link|link\??|full (?:video|comic)|how (?:do|can) i watch|watch (?:it|this))\b/i;
const CREDIT = /\b(?:credit|artist|creator|performer|made by|who made|source)\b/i;
const HELP = /\b(?:help|log ?in|sign ?in|register|account|save|comment|play|video (?:won't|will not) play|site (?:is|isn't|not|won't))\b/i;

function now() { return new Date().toISOString(); }
function uid(prefix) { return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`; }
function text(value, max = 4000) { return String(value ?? "").trim().slice(0, max); }
function fingerprint(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return fallback; } }
async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
  await fs.rename(tmp, file);
}

export function classifyCommunityMessage(input = {}) {
  const body = text(`${input.subject || ""} ${input.text || ""}`);
  const stated = text(input.kind, 40).toLowerCase();
  const authoritative = input.isModerator === true || ["moderator_message", "removal", "warning", "dispute"].includes(stated);
  let detection = DETECTIONS.has(stated) ? stated : input.isMention ? "mention" : /\?/.test(body) ? "question" : "genuine_reply";
  if (input.removed === true) detection = "removal";
  else if (input.warning === true) detection = "warning";
  else if (input.dispute === true) detection = "dispute";
  else if (input.isModerator === true) detection = "moderator_message";
  let safeType = "";
  if (!authoritative && !HARD_ESCALATE.test(body)) {
    if (THANKS.test(body)) safeType = "thanks";
    else if (LINK.test(body)) safeType = "link_clarification";
    else if (CREDIT.test(body) && input.verifiedCreditCorrection === true) safeType = "credit_correction_ack";
    else if (HELP.test(body) && input.verifiedHelpAnswer === true) safeType = "site_help";
  }
  const escalate = !safeType;
  return { detection, safeType, escalate, reason: authoritative ? "AUTHORITY_OR_ENFORCEMENT" : HARD_ESCALATE.test(body) ? "SENSITIVE_OR_UNCERTAIN" : safeType ? "STRICT_SAFE_CATEGORY" : "NO_STRICT_SAFE_MATCH" };
}

export function safeReplyText(type, context = {}) {
  if (!SAFE_TYPES.has(type)) throw new Error("UNSAFE_REPLY_TYPE");
  if (type === "thanks") return "Thanks — glad you enjoyed it.";
  if (type === "link_clarification") {
    const url = text(context.url, 1000);
    if (!/^https:\/\/sirensvoid\.com\//i.test(url)) throw new Error("VERIFIED_SIRENSVOID_LINK_REQUIRED");
    return `You can find it here: ${url}`;
  }
  if (type === "credit_correction_ack") {
    const creator = text(context.creator, 120);
    if (!creator || context.verified !== true) throw new Error("VERIFIED_CREATOR_REQUIRED");
    return `Thanks for the correction. Credit updated to ${creator}.`;
  }
  const answer = text(context.answer, 400);
  if (!answer || context.verified !== true || /\b(?:password|token|secret|email me|dm me)\b/i.test(answer)) throw new Error("VERIFIED_SAFE_HELP_REQUIRED");
  return answer;
}

export function createCommunityManager({ dataDir, adapters = {}, config = {} }) {
  const inboxFile = path.join(dataDir, "community-inbox.json");
  const repliesFile = path.join(dataDir, "community-replies.json");
  const programsFile = path.join(dataDir, "community-programs.json");
  const cfg = { autoReplyEnabled: config.autoReplyEnabled !== false, maxAutoRepliesPerHour: Math.max(1, Number(config.maxAutoRepliesPerHour || 4)), zeroParticipationHours: Math.max(1, Number(config.zeroParticipationHours || 6)) };

  async function ingest(input) {
    const platform = text(input.platform, 20).toLowerCase();
    if (!PLATFORMS.has(platform)) throw new Error("UNSUPPORTED_COMMUNITY_PLATFORM");
    const externalId = text(input.externalId, 300);
    if (!externalId) throw new Error("COMMUNITY_EXTERNAL_ID_REQUIRED");
    const state = await readJson(inboxFile, { version: 1, items: [] });
    const key = fingerprint(`${platform}|${externalId}`);
    const found = state.items.find((item) => item.key === key);
    if (found) return found;
    const classification = classifyCommunityMessage(input);
    const item = { id: uid("inbox"), key, platform, externalId, url: text(input.url, 1200), author: text(input.author, 160), avatarUrl: text(input.avatarUrl, 1200), subject: text(input.subject, 500), text: text(input.text), parentId: text(input.parentId, 300), receivedAt: input.receivedAt || now(), classification, state: classification.escalate ? "escalated" : "ready", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata : {} };
    state.items.unshift(item); state.items = state.items.slice(0, 5000); await writeJson(inboxFile, state); return item;
  }

  async function planReply(inboxId, context = {}) {
    const inbox = await readJson(inboxFile, { items: [] });
    const item = inbox.items.find((entry) => entry.id === inboxId);
    if (!item) throw new Error("COMMUNITY_INBOX_ITEM_NOT_FOUND");
    if (item.classification.escalate || !SAFE_TYPES.has(item.classification.safeType)) throw new Error("COMMUNITY_REPLY_ESCALATION_REQUIRED");
    const replies = await readJson(repliesFile, { version: 1, items: [] });
    if (replies.items.some((entry) => entry.inboxId === inboxId && !["reversed", "failed"].includes(entry.state))) throw new Error("COMMUNITY_REPLY_ALREADY_PLANNED");
    const recent = replies.items.filter((entry) => entry.sentAt && Date.now() - Date.parse(entry.sentAt) < 3600000);
    if (recent.length >= cfg.maxAutoRepliesPerHour) throw new Error("COMMUNITY_REPLY_HOURLY_LIMIT");
    const reply = { id: uid("reply"), inboxId, platform: item.platform, type: item.classification.safeType, text: safeReplyText(item.classification.safeType, context), targetExternalId: item.externalId, state: cfg.autoReplyEnabled ? "approved" : "draft", createdAt: now(), sentAt: "", reversedAt: "", externalReplyId: "", externalReplyUrl: "", reversible: true, error: "" };
    replies.items.unshift(reply); replies.items = replies.items.slice(0, 5000); await writeJson(repliesFile, replies); return reply;
  }

  async function executeReply(replyId) {
    const replies = await readJson(repliesFile, { version: 1, items: [] });
    const reply = replies.items.find((entry) => entry.id === replyId);
    if (!reply) throw new Error("COMMUNITY_REPLY_NOT_FOUND");
    if (reply.state !== "approved") throw new Error("COMMUNITY_REPLY_NOT_APPROVED");
    const adapter = adapters[reply.platform];
    if (!adapter?.send) throw new Error("COMMUNITY_PLATFORM_SEND_UNAVAILABLE");
    const result = await adapter.send(reply);
    if (!result?.id) throw new Error("COMMUNITY_REPLY_ID_REQUIRED");
    Object.assign(reply, { state: "sent", sentAt: now(), externalReplyId: text(result.id, 400), externalReplyUrl: text(result.url, 1200) }); await writeJson(repliesFile, replies); return reply;
  }

  async function reverseReply(replyId) {
    const replies = await readJson(repliesFile, { version: 1, items: [] });
    const reply = replies.items.find((entry) => entry.id === replyId);
    if (!reply) throw new Error("COMMUNITY_REPLY_NOT_FOUND");
    if (reply.state !== "sent" || !reply.externalReplyId) throw new Error("COMMUNITY_REPLY_NOT_REVERSIBLE");
    const adapter = adapters[reply.platform];
    if (!adapter?.remove) throw new Error("COMMUNITY_PLATFORM_REMOVE_UNAVAILABLE");
    await adapter.remove(reply); Object.assign(reply, { state: "reversed", reversedAt: now() }); await writeJson(repliesFile, replies); return reply;
  }

  async function recordProgram(input) {
    const type = text(input.type, 30).toLowerCase();
    if (!["poll", "game", "themed_post"].includes(type)) throw new Error("COMMUNITY_PROGRAM_TYPE_INVALID");
    const state = await readJson(programsFile, { version: 1, items: [] });
    const externalId = text(input.externalId, 300);
    const platform = text(input.platform, 20).toLowerCase();
    const existing = externalId && state.items.find((entry) => entry.platform === platform && entry.externalId === externalId);
    if (existing) return existing;
    const item = { id: uid("program"), type, platform, externalId, title: text(input.title, 300), state: "active", genuineParticipants: 0, createdAt: now(), evaluateAt: input.evaluateAt || new Date(Date.now() + cfg.zeroParticipationHours * 3600000).toISOString(), pausedAt: "", pauseReason: "" };
    state.items.unshift(item); state.items = state.items.slice(0, 2000); await writeJson(programsFile, state); return item;
  }
  async function participation(programId, participantId) {
    const state = await readJson(programsFile, { version: 1, items: [] }); const item = state.items.find((entry) => entry.id === programId); if (!item) throw new Error("COMMUNITY_PROGRAM_NOT_FOUND");
    item.participants ||= []; const key = fingerprint(text(participantId, 300)); if (!item.participants.includes(key)) item.participants.push(key); item.genuineParticipants = item.participants.length; await writeJson(programsFile, state); return item;
  }
  async function evaluatePrograms(at = Date.now()) {
    const state = await readJson(programsFile, { version: 1, items: [] }); const paused = [];
    for (const item of state.items) if (item.state === "active" && Date.parse(item.evaluateAt) <= at && Number(item.genuineParticipants || 0) === 0) { item.state = "paused"; item.pausedAt = now(); item.pauseReason = "NO_GENUINE_PARTICIPATION"; paused.push(item.id); }
    await writeJson(programsFile, state); return paused;
  }
  async function status() {
    const [inbox, replies, programs] = await Promise.all([readJson(inboxFile, { items: [] }), readJson(repliesFile, { items: [] }), readJson(programsFile, { items: [] })]);
    const count = (items, state) => items.filter((item) => item.state === state).length;
    const adapterPlatforms = [...PLATFORMS].filter((platform) => adapters[platform]?.send && adapters[platform]?.verify).length;
    const visibleReplies = replies.items.filter((item) => item.visibilityStatus === "visible").length;
    return { enabled: true, autoReplyEnabled: cfg.autoReplyEnabled, adapterPlatforms, visibleReplies, platforms: [...PLATFORMS], safeReplyTypes: [...SAFE_TYPES], inbox: { total: inbox.items.length, ready: count(inbox.items, "ready"), escalated: count(inbox.items, "escalated") }, replies: { total: replies.items.length, sent: count(replies.items, "sent"), reversed: count(replies.items, "reversed") }, programs: { total: programs.items.length, active: count(programs.items, "active"), paused: count(programs.items, "paused") } };
  }
  return { cfg, ingest, planReply, executeReply, reverseReply, recordProgram, participation, evaluatePrograms, status, listInbox: async () => (await readJson(inboxFile, { items: [] })).items, listReplies: async () => (await readJson(repliesFile, { items: [] })).items, listPrograms: async () => (await readJson(programsFile, { items: [] })).items };
}
