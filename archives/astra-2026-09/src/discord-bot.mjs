import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const API = "https://discord.com/api/v10";
const VIEW_CHANNEL = 1n << 10n;
const CONNECT = 1n << 20n;
const MANAGE_CHANNELS = 1n << 4n;
const MOVE_MEMBERS = 1n << 24n;
const MANAGE_GUILD = 1n << 5n;

const text = (value, max = 1000) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const readJson = async (file, fallback) => {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return structuredClone(fallback); }
};
const writeJson = async (file, value) => {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temp, file);
};

export function createDiscordBot({ root, token, guildId, siteUrl, categoryId, welcomeChannelId = "", statusChannelId = "", verifiedRoleId = "", supporterRoleId = "", creatorSpotlightRoleId = "", creatorCornerChannelId = "", reviewChannelId = "", profileRoleIds = {}, bridgeUrl = "", bridgeKey = "", voidWatcherChannelId = "", audit = async () => {} }) {
  const publisherFile = path.join(root, "data", "discord-publisher.json");
  const requestsFile = path.join(root, "data", "discord-requests.json");
  const botStateFile = path.join(root, "data", "discord-bot.json");
  const xpFile = path.join(root, "data", "discord-xp.json");
  const watcherFile = path.join(root, "data", "void-watcher.json");
  const entitlementsFile = path.join(root, "data", "discord-entitlements.json");
  const spotlightFile = path.join(root, "data", "creator-spotlight.json");
  const headers = { authorization: `Bot ${token}`, "content-type": "application/json" };
  let socket = null;
  let heartbeat = null;
  let reconnect = null;
  let sequence = null;
  let applicationId = "";
  let stopped = false;
  let announcedReady = false;
  let xpWrite = Promise.resolve();
  let watcherTimer = null;
  let watcherRunning = false;
  let entitlementsTimer = null;
  let entitlementsRunning = false;
  let spotlightTimer = null;
  let spotlightRunning = false;
  const rooms = new Map();
  const userVoice = new Map();

  const api = async (route, options = {}) => {
    const response = await fetch(`${API}${route}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    const body = await response.text();
    let parsed = {};
    try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = {}; }
    if (!response.ok) throw new Error(`DISCORD_HTTP_${response.status}:${text(parsed?.message || body, 240)}`);
    return parsed;
  };
  const alertStatus = (title, description, color = 0x30c7ff) => statusChannelId ? api(`/channels/${statusChannelId}/messages`, {
    method: "POST",
    body: JSON.stringify({ embeds: [{ author: { name: "Astra | SirensVoid", icon_url: `${siteUrl}/logo.png` }, title, description, color, timestamp: new Date().toISOString(), footer: { text: "Hosted Discord operations" } }] })
  }).catch(() => null) : Promise.resolve();

  const commands = [
    { name: "latest", description: "Show Astra's latest SirensVoid drop" },
    { name: "random", description: "Pull a random SirensVoid drop from the recent vault" },
    { name: "category", description: "Show the latest drop from a category", options: [{ type: 3, name: "name", description: "Content category", required: true, choices: ["3d-futa", "real", "cumshot", "trans", "gay", "lesbian", "comics"].map((name) => ({ name, value: name })) }] },
    { name: "request", description: "Send a content or server request to the SirensVoid team", options: [{ type: 3, name: "idea", description: "What would you like to see?", required: true, max_length: 500 }] },
    { name: "site", description: "Open SirensVoid and the Vault" },
    { name: "astra-status", description: "Show Astra's live Discord publishing health" },
    { name: "create-room", description: "Create your own temporary private voice/video room", options: [{ type: 3, name: "name", description: "Optional room name", required: false, max_length: 40 }] },
    { name: "profile", description: "Choose your optional SirensVoid identity tags" },
    { name: "xp", description: "Show your SirensVoid community XP and level" },
    { name: "rank", description: "Show your branded SirensVoid rank card" },
    { name: "daily", description: "Claim your daily SirensVoid EXP reward" },
    { name: "gamble", description: "Risk spendable EXP on a fair coin flip", options: [{ type: 4, name: "amount", description: "EXP to wager (10-100)", required: true, min_value: 10, max_value: 100 }] },
    { name: "leaderboard", description: "Show the SirensVoid community XP leaders" },
    { name: "link", description: "Connect Discord to your SirensVoid EXP profile" },
    { name: "void-watcher", description: "Show the latest SirensVoid creator promotions" }
    ,{ name: "top-creators", description: "Show this week's leading SirensVoid creators" }
  ];

  const bridge = async (payload) => {
    if (!bridgeUrl || !bridgeKey) return { ok: false, linked: false, error: "BRIDGE_NOT_CONFIGURED" };
    const response = await fetch(bridgeUrl, { method: "POST", headers: { authorization: `Bearer ${bridgeKey}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`SITE_BRIDGE_${response.status}:${text(result?.error || "request failed", 120)}`);
    return result;
  };
  const syncEntitlements = async () => {
    if (entitlementsRunning || !supporterRoleId || !bridgeKey) return;
    entitlementsRunning = true;
    try {
      const response = await fetch(`${siteUrl}/api/internal/discord/entitlements`, { headers: { authorization: `Bearer ${bridgeKey}` } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok || !Array.isArray(result.entitlements)) throw new Error(`ENTITLEMENTS_HTTP_${response.status}`);
      const previous = await readJson(entitlementsFile, { version: 1, managedIds: [] });
      const active = new Set(result.entitlements.filter((item) => item?.supporter === true).map((item) => String(item.discordUserId || "")).filter(Boolean));
      const known = new Set([...(previous.managedIds || []).map(String), ...result.entitlements.map((item) => String(item?.discordUserId || ""))].filter(Boolean));
      let added = 0;
      let removed = 0;
      for (const userId of known) {
        try {
          if (active.has(userId)) {
            await api(`/guilds/${guildId}/members/${userId}/roles/${supporterRoleId}`, { method: "PUT" });
            if (!(previous.managedIds || []).includes(userId)) added += 1;
          } else {
            await api(`/guilds/${guildId}/members/${userId}/roles/${supporterRoleId}`, { method: "DELETE" });
            if ((previous.managedIds || []).includes(userId)) removed += 1;
          }
        } catch (error) {
          if (!String(error?.message || error).includes("DISCORD_HTTP_404")) await audit("discord.entitlement_member_failed", { userId, error: text(error?.message || error, 240) });
        }
      }
      const syncedAt = new Date().toISOString();
      await writeJson(entitlementsFile, { version: 1, managedIds: [...active], lastSyncAt: syncedAt, activeCount: active.size, added, removed });
      await audit("discord.entitlements_synced", { activeCount: active.size, added, removed, linkedCount: result.entitlements.length });
    } finally {
      entitlementsRunning = false;
    }
  };
  const fetchTopCreators = async () => {
    const response = await fetch(`${siteUrl}/api/internal/discord/top-creators`, { headers: { authorization: `Bearer ${bridgeKey}` } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok || !Array.isArray(result.creators)) throw new Error(`TOP_CREATORS_HTTP_${response.status}`);
    return result;
  };
  const spotlightEmbed = (result, preview = false) => {
    const leaders = result.creators || [];
    const winner = leaders[0];
    return {
      author: { name: preview ? "Astra staff preview" : "SirensVoid Creator Spotlight", icon_url: `${siteUrl}/logo.png` },
      title: winner ? `${preview ? "Preview: " : ""}${text(winner.displayName || winner.handle, 80)} is Creator of the Week` : "Creator Spotlight is gathering momentum",
      url: winner?.profileUrl || `${siteUrl}/creators`,
      description: leaders.length ? leaders.map((item, index) => `**${index + 1}. @${text(item.handle, 50)}** — ${item.score} points · ${item.posts} posts · ${item.likes} likes · ${item.comments} comments · ${item.saves} saves`).join("\n") : "No eligible creator reached the two-post minimum this week.",
      color: preview ? 0xffc857 : 0x9b59ff,
      thumbnail: { url: winner?.avatarUrl ? new URL(winner.avatarUrl, siteUrl).toString() : `${siteUrl}/logo.png` },
      footer: { text: `${result.week} | Staff, Astra, feeder accounts and self-comments excluded` },
      timestamp: result.generatedAt || new Date().toISOString()
    };
  };
  const runSpotlight = async () => {
    if (spotlightRunning || !bridgeKey || !creatorCornerChannelId || !reviewChannelId) return;
    spotlightRunning = true;
    try {
      const result = await fetchTopCreators();
      const state = await readJson(spotlightFile, { version: 1, previewWeek: "", publishedWeek: "", blockedWeeks: [], winnerUserId: "" });
      if (creatorSpotlightRoleId && state.winnerUserId && state.publishedAt && Date.now() - Date.parse(state.publishedAt) >= 7 * 24 * 60 * 60_000) {
        await api(`/guilds/${guildId}/members/${state.winnerUserId}/roles/${creatorSpotlightRoleId}`, { method: "DELETE" }).catch(() => null);
        state.winnerUserId = "";
        await audit("discord.creator_spotlight_role_expired", { previousWinner: state.winnerHandle || "" });
      }
      if (state.winnerHandle && result.creators.length > 1 && String(result.creators[0]?.handle || "").toLowerCase() === String(state.winnerHandle).toLowerCase()) {
        result.creators.push(result.creators.shift());
      }
      if (state.previewWeek !== result.week) {
        await api(`/channels/${reviewChannelId}/messages`, { method: "POST", body: JSON.stringify({
          embeds: [spotlightEmbed(result, true)],
          components: [{ type: 1, components: [{ type: 2, style: 4, label: "Block this week's result", custom_id: `spotlight_skip:${result.week}` }] }],
          allowed_mentions: { parse: [] }
        }) });
        state.previewWeek = result.week;
        await audit("discord.creator_spotlight_previewed", { week: result.week, candidates: result.creators.length });
      }
      const now = new Date();
      const publishReady = now.getUTCDay() === 0 && now.getUTCHours() >= 18;
      if (publishReady && state.publishedWeek !== result.week && !(state.blockedWeeks || []).includes(result.week) && result.creators.length) {
        const winner = result.creators[0];
        await api(`/channels/${creatorCornerChannelId}/messages`, { method: "POST", body: JSON.stringify({
          embeds: [spotlightEmbed(result, false)],
          components: [{ type: 1, components: [
            { type: 2, style: 5, label: "Winner profile", url: winner.profileUrl },
            ...(winner.bestPostUrl ? [{ type: 2, style: 5, label: "Best post", url: winner.bestPostUrl }] : [])
          ] }], allowed_mentions: { parse: [] }
        }) });
        if (creatorSpotlightRoleId && state.winnerUserId && state.winnerUserId !== winner.discordUserId) await api(`/guilds/${guildId}/members/${state.winnerUserId}/roles/${creatorSpotlightRoleId}`, { method: "DELETE" }).catch(() => null);
        if (creatorSpotlightRoleId && winner.discordUserId) await api(`/guilds/${guildId}/members/${winner.discordUserId}/roles/${creatorSpotlightRoleId}`, { method: "PUT" }).catch(() => null);
        state.winnerUserId = winner.discordUserId || "";
        state.winnerHandle = winner.handle;
        state.publishedWeek = result.week;
        state.publishedAt = new Date().toISOString();
        await audit("discord.creator_spotlight_published", { week: result.week, creator: winner.handle, discordRoleApplied: Boolean(winner.discordUserId) });
      }
      state.lastCheckedAt = new Date().toISOString();
      await writeJson(spotlightFile, state);
    } finally { spotlightRunning = false; }
  };
  const runVoidWatcher = async () => {
    if (watcherRunning || !voidWatcherChannelId || !bridgeKey) return;
    watcherRunning = true;
    try {
      const now = Date.now();
      const state = await readJson(watcherFile, { version: 1, cursor: new Date(now).toISOString(), queue: [], postedIds: [], history: [], lastCreator: "" });
      const feedUrl = `${siteUrl}/api/internal/discord/void-watcher?after=${encodeURIComponent(state.cursor || new Date(now).toISOString())}&take=30`;
      const response = await fetch(feedUrl, { headers: { authorization: `Bearer ${bridgeKey}` } });
      const feed = await response.json().catch(() => ({}));
      if (!response.ok || !feed.ok) throw new Error(`VOID_WATCHER_HTTP_${response.status}`);
      const posted = new Set(state.postedIds || []);
      const queued = new Set((state.queue || []).map((item) => item.id));
      for (const post of feed.posts || []) if (!posted.has(post.id) && !queued.has(post.id)) state.queue.push(post);
      if (feed.posts?.length) state.cursor = feed.posts[feed.posts.length - 1].createdAt;
      if (state.canaryOnly && state.queue.length) {
        state.queue = [state.queue[state.queue.length - 1]];
        state.canaryOnly = false;
      }
      state.history = (state.history || []).filter((item) => now - Date.parse(item.at) < 60 * 60_000);
      if (state.history.length < 3 && state.queue.length) {
        let index = state.queue.findIndex((item) => item.creator?.supporter === true && String(item.creator?.handle || "") !== state.lastCreator);
        if (index < 0) index = state.queue.findIndex((item) => String(item.creator?.handle || "") !== state.lastCreator);
        if (index < 0) index = 0;
        const post = state.queue.splice(index, 1)[0];
        const handle = text(post.creator?.handle || "member", 80);
        const display = text(post.creator?.displayName || handle, 80);
        let creatorIcon = `${siteUrl}/logo.png`;
        try { if (post.creator?.avatarUrl) creatorIcon = new URL(post.creator.avatarUrl, siteUrl).toString(); } catch {}
        const trackedPostUrl = `${post.postUrl}${post.postUrl.includes("?") ? "&" : "?"}utm_source=discord&utm_medium=void_watcher&utm_campaign=creator_promotion`;
        const trackedCreatorUrl = `${post.creatorUrl}${post.creatorUrl.includes("?") ? "&" : "?"}utm_source=discord&utm_medium=void_watcher&utm_campaign=creator_promotion`;
        const embed = {
          author: { name: `${display} (@${handle})`, url: post.creatorUrl, icon_url: creatorIcon },
          title: "Fresh from the Void",
          url: trackedPostUrl,
          description: text(post.content || "New public SirensVoid post", 700),
          color: 0x9b59ff,
          footer: { text: `Void Watcher | ${post.creator?.supporter === true ? "Supporter spotlight | " : ""}Public SirensVoid post | 18+` },
          timestamp: post.createdAt
        };
        if (post.mediaUrl && String(post.mediaMime || "").startsWith("image/")) embed.image = { url: post.mediaUrl };
        if (post.mediaUrl && String(post.mediaMime || "").startsWith("video/")) embed.fields = [{ name: "Video", value: "Open the post to play the original video on SirensVoid." }];
        await api(`/channels/${voidWatcherChannelId}/messages`, { method: "POST", body: JSON.stringify({
          embeds: [embed],
          components: [{ type: 1, components: [
            { type: 2, style: 5, label: "View on SirensVoid", url: trackedPostUrl },
            { type: 2, style: 5, label: "More from creator", url: trackedCreatorUrl }
          ] }],
          allowed_mentions: { parse: [] }
        }) });
        state.postedIds = [post.id, ...(state.postedIds || [])].slice(0, 5000);
        state.history.unshift({ id: post.id, creator: handle, at: new Date(now).toISOString() });
        state.lastCreator = handle;
        await audit("discord.void_watcher_posted", { postId: post.id, creator: handle, channelId: voidWatcherChannelId });
      }
      await writeJson(watcherFile, state);
    } finally {
      watcherRunning = false;
    }
  };

  const xpLevel = (xp) => Math.floor(Math.max(0, xp) / 100) + 1;
  const awardMessageXpCore = async (message) => {
    const userId = message?.author?.id;
    if (!userId || message.author?.bot || message.guild_id !== guildId) return;
    if (verifiedRoleId && !message.member?.roles?.includes(verifiedRoleId)) return;
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const store = await readJson(xpFile, { version: 1, users: {} });
    const user = store.users[userId] || { xp: 0, messages: 0, lastAwardAt: 0, daily: {} };
    if (now - Number(user.lastAwardAt || 0) < 5 * 60_000) return;
    const earnedToday = Number(user.daily?.[day] || 0);
    if (earnedToday >= 60) return;
    const siteAward = await bridge({ action: "award", discordUserId: userId, amount: 5, eventId: message.id }).catch(() => ({ ok: false, linked: false }));
    if (!siteAward.ok && bridgeUrl && bridgeKey) throw new Error("SITE_XP_BRIDGE_UNAVAILABLE");
    if (!siteAward.linked) user.xp += 5;
    else user.siteExp = Number(siteAward.exp?.exp || 0);
    user.messages += 1;
    user.lastAwardAt = now;
    user.username = text(message.author?.global_name || message.author?.username || "member", 80);
    user.daily = { [day]: earnedToday + 5 };
    store.users[userId] = user;
    await writeJson(xpFile, store);
    await audit("discord.xp_awarded", { userId, amount: 5, total: siteAward.linked ? user.siteExp : user.xp, linked: siteAward.linked === true, source: "eligible_message" });
  };
  const awardMessageXp = (message) => {
    xpWrite = xpWrite.then(() => awardMessageXpCore(message));
    return xpWrite;
  };

  const xpResponse = async (interaction) => {
    const userId = interaction.member?.user?.id || interaction.user?.id;
    const store = await readJson(xpFile, { version: 1, users: {} });
    const user = store.users[userId] || { xp: 0, messages: 0 };
    const site = await bridge({ action: "status", discordUserId: userId }).catch(() => ({ linked: false }));
    const total = site.linked ? Number(site.profile?.voidExp || 0) : Number(user.xp || 0);
    const level = site.linked ? Number(site.profile?.voidLevel || xpLevel(total)) : xpLevel(total);
    const nextAt = level * 100;
    const supporter = site.linked && site.profile?.supporter === true;
    return respond(interaction, { embeds: [{ author: { name: supporter ? "SirensVoid Supporter" : "SirensVoid Member", icon_url: `${siteUrl}/logo.png` }, title: supporter ? "Supporter Rank Card" : "Void Rank Card", color: supporter ? 0x9b59ff : 0x30c7ff, thumbnail: { url: `${siteUrl}/logo.png` }, fields: [
      { name: "Level", value: String(level), inline: true },
      { name: "XP", value: String(total), inline: true },
      { name: "Next level", value: `${Math.max(0, nextAt - total)} XP`, inline: true },
      { name: "Rank", value: text(site.profile?.voidRank || `Level ${level}`, 80), inline: true },
      { name: "Spendable", value: site.linked ? `${Number(site.profile?.availableExp || 0)} EXP` : "Link required", inline: true },
      { name: "Tier", value: supporter ? "Supporter" : "Member", inline: true },
      { name: "Account", value: site.linked ? `Linked to @${site.profile?.handle}` : "Not linked - use /link", inline: false }
    ], footer: { text: "One SirensVoid EXP balance | Discord and site stay synchronized" } }], flags: 64 });
  };

  const dailyResponse = async (interaction) => {
    const userId = interaction.member?.user?.id || interaction.user?.id;
    const result = await bridge({ action: "daily", discordUserId: userId });
    if (!result.linked) return respond(interaction, { content: "Link your SirensVoid account first with `/link`.", flags: 64 });
    return respond(interaction, { content: result.duplicate ? "You have already claimed today's daily reward." : `Daily claimed: **+${Number(result.gained || 0)} EXP**.`, flags: 64 });
  };

  const gambleResponse = async (interaction) => {
    const userId = interaction.member?.user?.id || interaction.user?.id;
    const amount = Number(interaction.data.options?.find((item) => item.name === "amount")?.value || 0);
    const result = await bridge({ action: "gamble", discordUserId: userId, amount, eventId: interaction.id });
    if (!result.linked) return respond(interaction, { content: "Link your SirensVoid account first with `/link`.", flags: 64 });
    if (result.insufficient) return respond(interaction, { content: `You need more spendable EXP. Current wallet: **${Number(result.availableExp || 0)} EXP**.`, flags: 64 });
    return respond(interaction, { embeds: [{ title: result.won ? "You won the Void flip" : "The Void took the wager", color: result.won ? 0x9b59ff : 0x2f3136, description: result.won ? `You wagered **${result.wager} EXP** and received **${result.payout} EXP**.` : `You lost **${result.wager} spendable EXP**.`, fields: [{ name: "Wallet", value: `${Number(result.availableExp || 0)} EXP`, inline: true }], footer: { text: "Lifetime rank XP is never reduced by gambling" } }], flags: 64 });
  };

  const leaderboardResponse = async (interaction) => {
    const site = await bridge({ action: "leaderboard" }).catch(() => ({ ok: false, leaders: [] }));
    if (site.ok && Array.isArray(site.leaders) && site.leaders.length) {
      const description = site.leaders.map((user, index) => `**${index + 1}.** @${text(user.handle, 40)} - ${Number(user.voidExp || 0)} XP (Level ${Number(user.voidLevel || 1)})`).join("\n");
      return respond(interaction, { embeds: [{ title: "SirensVoid XP leaderboard", description, color: 0x30c7ff, footer: { text: "One EXP leaderboard across SirensVoid and Discord" } }] });
    }
    const store = await readJson(xpFile, { version: 1, users: {} });
    const leaders = Object.entries(store.users || {}).sort((a, b) => Number(b[1].xp || 0) - Number(a[1].xp || 0)).slice(0, 10);
    const description = leaders.length ? leaders.map(([id, user], index) => `**${index + 1}.** <@${id}> - ${user.xp} XP (Level ${xpLevel(user.xp)})`).join("\n") : "No community XP has been earned yet.";
    return respond(interaction, { embeds: [{ title: "SirensVoid XP leaderboard", description, color: 0x30c7ff, footer: { text: "Activity rewards are rate-limited to prevent spam" } }] });
  };

  const respond = (interaction, data) => api(`/interactions/${interaction.id}/${interaction.token}/callback`, {
    method: "POST",
    body: JSON.stringify({ type: 4, data: { allowed_mentions: { parse: [] }, ...data } })
  });
  const deferEphemeral = (interaction) => api(`/interactions/${interaction.id}/${interaction.token}/callback`, {
    method: "POST",
    body: JSON.stringify({ type: 5, data: { flags: 64 } })
  });
  const editDeferred = (interaction, data) => api(`/webhooks/${applicationId}/${interaction.token}/messages/@original`, {
    method: "PATCH",
    body: JSON.stringify({ allowed_mentions: { parse: [] }, ...data })
  });
  const linkRow = (url, lane = "") => ({ type: 1, components: [
    { type: 2, style: 5, label: "Watch on SirensVoid", url },
    { type: 2, style: 5, label: "More like this", url: `${siteUrl}/sirens-vault${lane ? `?category=${encodeURIComponent(lane)}` : ""}` }
  ] });
  const dropResponse = (entry, heading) => entry ? {
    embeds: [{ author: { name: "Astra | SirensVoid", icon_url: `${siteUrl}/logo.png`, url: siteUrl }, title: heading, url: entry.sourceUrl, description: `${text(entry.lane || "vault")} | 18+ only`, color: 0x9b59ff, footer: { text: "SirensVoid | Enter the Void" }, timestamp: entry.postedAt }],
    components: [linkRow(entry.sourceUrl, entry.lane)]
  } : { content: "The Vault has no matching recent drop yet. Try again shortly.", flags: 64 };

  const profileGroups = {
    profile_gender: [
      ["gender_man", "Man"], ["gender_woman", "Woman"], ["gender_nonbinary", "Non-binary"],
      ["gender_trans_man", "Trans Man"], ["gender_trans_woman", "Trans Woman"], ["gender_genderfluid", "Genderfluid"]
    ],
    profile_pronouns: [["pronouns_he", "He / Him"], ["pronouns_she", "She / Her"], ["pronouns_they", "They / Them"], ["pronouns_any", "Any Pronouns"]],
    profile_orientation: [
      ["orientation_straight", "Straight"], ["orientation_gay", "Gay"], ["orientation_lesbian", "Lesbian"],
      ["orientation_bisexual", "Bisexual"], ["orientation_pansexual", "Pansexual"], ["orientation_asexual", "Asexual"],
      ["orientation_queer", "Queer"], ["orientation_questioning", "Questioning"]
    ],
    profile_age: [["age_18_24", "18-24"], ["age_25_34", "25-34"], ["age_35_44", "35-44"], ["age_45_plus", "45+"]]
  };
  const profileComponents = () => Object.entries(profileGroups).map(([customId, options]) => ({ type: 1, components: [{
    type: 3, custom_id: customId, placeholder: customId === "profile_gender" ? "Gender (optional)" : customId === "profile_pronouns" ? "Pronouns (optional)" : customId === "profile_orientation" ? "Orientation (optional)" : "Adult age band (optional)",
    min_values: 0, max_values: 1, options: options.filter(([key]) => profileRoleIds[key]).map(([key, label]) => ({ label, value: key }))
  }] })).filter((row) => row.components[0].options.length);

  const setProfileRole = async (interaction) => {
    const customId = interaction.data?.custom_id;
    const group = profileGroups[customId] || [];
    const userId = interaction.member?.user?.id || interaction.user?.id;
    if (!userId || !group.length) return;
    await deferEphemeral(interaction);
    const selectedKey = text(interaction.data?.values?.[0] || "", 80);
    for (const [key] of group) {
      const roleId = profileRoleIds[key];
      if (roleId && roleId !== profileRoleIds[selectedKey]) await api(`/guilds/${guildId}/members/${userId}/roles/${roleId}`, { method: "DELETE" }).catch(() => null);
    }
    if (profileRoleIds[selectedKey]) await api(`/guilds/${guildId}/members/${userId}/roles/${profileRoleIds[selectedKey]}`, { method: "PUT" });
    await editDeferred(interaction, { content: selectedKey ? "Your profile tag has been updated." : "That profile tag has been cleared." });
  };

  const verifyAdult = async (interaction) => {
    const userId = interaction.member?.user?.id || interaction.user?.id;
    if (!userId || !verifiedRoleId) throw new Error("VERIFIED_ROLE_MISSING");
    await deferEphemeral(interaction);
    await api(`/guilds/${guildId}/members/${userId}/roles/${verifiedRoleId}`, { method: "PUT" });
    await editDeferred(interaction, { content: "Verified. The adult channels are now unlocked. Use `/profile` if you want to add optional tags - nothing beyond 18+ verification is required." });
    await audit("discord.member_verified", { userId });
  };

  const createRoom = async (interaction, requestedName) => {
    const ownerId = interaction.member?.user?.id || interaction.user?.id;
    if (!ownerId) throw new Error("ROOM_OWNER_MISSING");
    if (verifiedRoleId && !interaction.member?.roles?.includes(verifiedRoleId)) throw new Error("ROOM_REQUIRES_18_PLUS_VERIFICATION");
    const room = await api(`/guilds/${guildId}/channels`, { method: "POST", body: JSON.stringify({
      name: text(requestedName || `Private room | ${interaction.member?.user?.username || "guest"}`, 40),
      type: 2,
      parent_id: categoryId,
      user_limit: 6,
      nsfw: true,
      permission_overwrites: [
        { id: guildId, type: 0, deny: String(VIEW_CHANNEL | CONNECT), allow: "0" },
        { id: ownerId, type: 1, allow: String(VIEW_CHANNEL | CONNECT | MANAGE_CHANNELS | MOVE_MEMBERS), deny: "0" }
      ]
    }) });
    rooms.set(room.id, { ownerId, createdAt: Date.now(), members: new Set(), joined: false });
    await persistRooms();
    setTimeout(() => removeIfEmpty(room.id, true).catch(() => {}), 10 * 60_000);
    return room;
  };

  const persistRooms = () => writeJson(botStateFile, { version: 1, rooms: [...rooms].map(([id, room]) => ({ id, ownerId: room.ownerId, createdAt: room.createdAt, joined: room.joined })) });
  const removeIfEmpty = async (channelId, neverJoined = false) => {
    const room = rooms.get(channelId);
    if (!room || room.members.size || (neverJoined && room.joined)) return;
    await api(`/channels/${channelId}`, { method: "DELETE" }).catch(() => null);
    rooms.delete(channelId);
    await persistRooms();
    await audit("discord.temp_room_deleted", { channelId, ownerId: room.ownerId });
  };

  const handleInteraction = async (interaction) => {
    if (interaction.type === 3 && String(interaction.data?.custom_id || "").startsWith("spotlight_skip:")) {
      const permissions = BigInt(interaction.member?.permissions || "0");
      if ((permissions & MANAGE_GUILD) !== MANAGE_GUILD) return respond(interaction, { content: "Only server managers can block a spotlight result.", flags: 64 });
      const week = text(String(interaction.data.custom_id).split(":")[1], 20);
      const state = await readJson(spotlightFile, { version: 1, blockedWeeks: [] });
      state.blockedWeeks = [week, ...(state.blockedWeeks || []).filter((item) => item !== week)].slice(0, 52);
      await writeJson(spotlightFile, state);
      await audit("discord.creator_spotlight_blocked", { week, userId: interaction.member?.user?.id || "" });
      return respond(interaction, { content: `${week} has been blocked and will not be announced.`, flags: 64 });
    }
    if (interaction.type === 3 && interaction.data?.custom_id === "verify_adult") return verifyAdult(interaction).catch(async (error) => {
      await audit("discord.verification_failed", { error: text(error?.message || error, 300) });
      await editDeferred(interaction, { content: "Astra could not apply the verified role. Staff have been alerted." }).catch(() => {});
    });
    if (interaction.type === 3 && profileGroups[interaction.data?.custom_id]) return setProfileRole(interaction).catch(async (error) => {
      await audit("discord.profile_role_failed", { error: text(error?.message || error, 300) });
      await editDeferred(interaction, { content: "Astra could not update that tag. Please try again shortly." }).catch(() => {});
    });
    if (interaction.type !== 2 || !interaction.data?.name) return;
    const name = interaction.data.name;
    try {
      const publisher = await readJson(publisherFile, { history: [] });
      const recent = (publisher.history || []).filter((item) => item?.messageId && item?.sourceUrl);
      if (name === "latest") return await respond(interaction, dropResponse(recent[0], "Latest from the Void"));
      if (name === "random") return await respond(interaction, dropResponse(recent[Math.floor(Math.random() * Math.max(1, recent.length))], "Random pull from the Vault"));
      if (name === "category") {
        const lane = text(interaction.data.options?.find((item) => item.name === "name")?.value, 40);
        return await respond(interaction, dropResponse(recent.find((item) => item.lane === lane || (lane === "trans" && item.lane === "shemale")), `Latest ${lane.replaceAll("-", " ")} drop`));
      }
      if (name === "site") return await respond(interaction, { content: "Enter SirensVoid.", components: [linkRow(`${siteUrl}/sirens-vault`)] });
      if (name === "void-watcher") {
        const watcher = await readJson(watcherFile, { queue: [], history: [] });
        const recent = (watcher.history || []).slice(0, 5);
        return await respond(interaction, { embeds: [{ title: "Void Watcher", color: 0x9b59ff, description: recent.length ? recent.map((item) => `@${item.creator} - <t:${Math.floor(Date.parse(item.at) / 1000)}:R>`).join("\n") : "Watching for the next new public SirensVoid post.", fields: [
          { name: "Queued", value: String((watcher.queue || []).length), inline: true },
          { name: "Hourly use", value: `${(watcher.history || []).filter((item) => Date.now() - Date.parse(item.at) < 60 * 60_000).length}/3`, inline: true },
          { name: "Privacy", value: "Public posts only", inline: true }
        ], footer: { text: "Private, paid, group and expired posts are excluded" } }] });
      }
      if (name === "top-creators") {
        const result = await fetchTopCreators();
        return await respond(interaction, { embeds: [spotlightEmbed(result, false)] });
      }
      if (name === "link") {
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const store = await readJson(xpFile, { version: 1, users: {} });
        const result = await bridge({ action: "create_link", discordUserId: userId, pendingXp: Number(store.users?.[userId]?.xp || 0) });
        if (result.linked) return await respond(interaction, { content: `Already connected to SirensVoid profile @${result.profile?.handle}.`, flags: 64 });
        return await respond(interaction, { content: "Use this private link within 15 minutes to connect your logged-in SirensVoid profile.", components: [{ type: 1, components: [{ type: 2, style: 5, label: "Connect SirensVoid EXP", url: result.url }] }], flags: 64 });
      }
      if (name === "xp" || name === "rank") return await xpResponse(interaction);
      if (name === "daily") return await dailyResponse(interaction);
      if (name === "gamble") return await gambleResponse(interaction);
      if (name === "leaderboard") return await leaderboardResponse(interaction);
      if (name === "profile") return await respond(interaction, { content: "Choose any tags you want displayed. These are optional; select only what you are comfortable sharing.", components: profileComponents(), flags: 64 });
      if (name === "astra-status") {
        const watcher = await readJson(watcherFile, { queue: [], history: [] });
        const entitlements = await readJson(entitlementsFile, { activeCount: 0, lastSyncAt: "" });
        const last = Date.parse(publisher.lastPostAt || 0);
        const next = Number.isFinite(last) ? new Date(last + 20 * 60_000).toISOString() : "unknown";
        return await respond(interaction, { embeds: [{ title: "Astra status", color: 0x30c7ff, thumbnail: { url: `${siteUrl}/logo.png` }, fields: [
          { name: "Publishing", value: publisher.enabled === true ? "Online" : "Paused", inline: true },
          { name: "Last drop", value: publisher.lastPostAt ? `<t:${Math.floor(last / 1000)}:R>` : "None", inline: true },
          { name: "Next drop", value: next === "unknown" ? next : `<t:${Math.floor(Date.parse(next) / 1000)}:R>`, inline: true },
          { name: "Retries", value: String(Object.keys(publisher.failures || {}).length), inline: true },
          { name: "Quarantined", value: String((publisher.quarantinedApprovalIds || []).length), inline: true },
          { name: "Dead letter", value: String((publisher.deadLetter || []).length), inline: true },
          { name: "Void Watcher", value: `${(watcher.queue || []).length} queued | ${(watcher.history || []).filter((item) => Date.now() - Date.parse(item.at) < 60 * 60_000).length}/3 this hour`, inline: false },
          { name: "Supporters", value: `${Number(entitlements.activeCount || 0)} active | ${entitlements.lastSyncAt ? `synced <t:${Math.floor(Date.parse(entitlements.lastSyncAt) / 1000)}:R>` : "waiting for first sync"}`, inline: false }
        ], footer: { text: "Astra | SirensVoid operations" }, timestamp: new Date().toISOString() }] });
      }
      if (name === "request") {
        const idea = text(interaction.data.options?.find((item) => item.name === "idea")?.value, 500);
        const store = await readJson(requestsFile, { version: 1, requests: [] });
        store.requests = [{ id: `req_${Date.now().toString(36)}`, idea, userId: interaction.member?.user?.id || interaction.user?.id || "", username: interaction.member?.user?.username || interaction.user?.username || "", createdAt: new Date().toISOString(), status: "new" }, ...(store.requests || [])].slice(0, 2000);
        await writeJson(requestsFile, store);
        return await respond(interaction, { content: "Request captured. Astra has added it to the SirensVoid review queue.", flags: 64 });
      }
      if (name === "create-room") {
        const requested = interaction.data.options?.find((item) => item.name === "name")?.value;
        const room = await createRoom(interaction, requested);
        await audit("discord.temp_room_created", { channelId: room.id, ownerId: interaction.member?.user?.id || interaction.user?.id });
        return await respond(interaction, { content: `Your private room is ready: <#${room.id}>. You control its name, limit and members; Astra removes it after it becomes empty.`, flags: 64 });
      }
    } catch (error) {
      await audit("discord.command_failed", { command: name, error: text(error?.message || error, 300) });
      await respond(interaction, { content: "Astra hit a temporary problem handling that command. It has been logged for review.", flags: 64 }).catch(() => {});
    }
  };

  const welcomeMember = async (member) => {
    const userId = member?.user?.id;
    if (!welcomeChannelId || !userId || member?.user?.bot) return;
    await api(`/channels/${welcomeChannelId}/messages`, { method: "POST", body: JSON.stringify({
      content: `Welcome <@${userId}> - Astra has opened the door to SirensVoid.`,
      allowed_mentions: { users: [userId], parse: [] },
      embeds: [{ author: { name: "Astra | SirensVoid", icon_url: `${siteUrl}/logo.png` }, title: "Welcome to the Void", description: "Read the rules, confirm that you are 18+, then explore. Optional identity tags are available through `/profile`.", color: 0x9b59ff, footer: { text: "Respect privacy | No recording | Adults only" } }],
      components: [{ type: 1, components: [{ type: 2, style: 3, label: "I confirm I am 18+", custom_id: "verify_adult" }, { type: 2, style: 5, label: "Open SirensVoid", url: siteUrl }] }]
    }) });
    await audit("discord.member_welcomed", { userId });
  };

  const handleVoice = async (event) => {
    const userId = event.user_id;
    const previous = userVoice.get(userId);
    const current = event.channel_id || "";
    if (previous && rooms.has(previous)) {
      rooms.get(previous).members.delete(userId);
      setTimeout(() => removeIfEmpty(previous).catch(() => {}), 60_000);
    }
    if (current) userVoice.set(userId, current); else userVoice.delete(userId);
    if (current && rooms.has(current)) {
      const room = rooms.get(current);
      room.members.add(userId);
      room.joined = true;
      await persistRooms();
    }
  };

  const connect = async () => {
    if (stopped || !token || !guildId) return;
    try {
      const me = await api("/users/@me");
      applicationId = me.id;
      await api(`/applications/${applicationId}/guilds/${guildId}/commands`, { method: "PUT", body: JSON.stringify(commands) }).catch((error) => {
        audit("discord.command_registration_deferred", { error: text(error?.message || error, 300) });
        setTimeout(() => api(`/applications/${applicationId}/guilds/${guildId}/commands`, { method: "PUT", body: JSON.stringify(commands) }).then(() => audit("discord.command_registration_ready", { commands: commands.length })).catch((retryError) => audit("discord.command_registration_retry_failed", { error: text(retryError?.message || retryError, 300) })), 60_000);
      });
      const gateway = await api("/gateway/bot");
      socket = new WebSocket(`${gateway.url}/?v=10&encoding=json`);
      socket.addEventListener("message", async ({ data }) => {
        const packet = JSON.parse(String(data));
        if (packet.s != null) sequence = packet.s;
        if (packet.op === 10) {
          clearInterval(heartbeat);
          heartbeat = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ op: 1, d: sequence })), packet.d.heartbeat_interval);
          socket.send(JSON.stringify({ op: 2, d: { token, intents: 643, properties: { os: "linux", browser: "astra-hosted", device: "astra-hosted" } } }));
        }
        if (packet.t === "INTERACTION_CREATE") await handleInteraction(packet.d);
        if (packet.t === "VOICE_STATE_UPDATE") await handleVoice(packet.d);
        if (packet.t === "GUILD_MEMBER_ADD") await welcomeMember(packet.d).catch((error) => audit("discord.welcome_failed", { error: text(error?.message || error, 300) }));
        if (packet.t === "MESSAGE_CREATE") await awardMessageXp(packet.d).catch((error) => audit("discord.xp_award_failed", { error: text(error?.message || error, 300) }));
        if (packet.t === "READY") {
          await audit("discord.bot_ready", { user: packet.d?.user?.username || "Astra", commands: commands.length });
          if (!announcedReady) {
            announcedReady = true;
            await alertStatus("Astra Discord is online", `Hosted gateway connected with ${commands.length} commands.`, 0x2ecc71);
          }
          clearInterval(watcherTimer);
          watcherTimer = setInterval(() => runVoidWatcher().catch((error) => audit("discord.void_watcher_failed", { error: text(error?.message || error, 300) })), 2 * 60_000);
          await runVoidWatcher().catch((error) => audit("discord.void_watcher_failed", { error: text(error?.message || error, 300) }));
          clearInterval(entitlementsTimer);
          entitlementsTimer = setInterval(() => syncEntitlements().catch((error) => audit("discord.entitlements_failed", { error: text(error?.message || error, 300) })), 5 * 60_000);
          await syncEntitlements().catch((error) => audit("discord.entitlements_failed", { error: text(error?.message || error, 300) }));
          clearInterval(spotlightTimer);
          spotlightTimer = setInterval(() => runSpotlight().catch((error) => audit("discord.creator_spotlight_failed", { error: text(error?.message || error, 300) })), 30 * 60_000);
          await runSpotlight().catch((error) => audit("discord.creator_spotlight_failed", { error: text(error?.message || error, 300) }));
        }
      });
      socket.addEventListener("close", (event) => {
        clearInterval(heartbeat);
        audit("discord.gateway_closed", { code: event?.code || 0, reason: text(event?.reason || "", 200) });
        alertStatus("Astra gateway disconnected", `Code ${event?.code || 0}${event?.reason ? ` | ${text(event.reason, 160)}` : ""}. Automatic reconnect is active.`, 0xe67e22);
        if (!stopped) reconnect = setTimeout(connect, 5000);
      });
      socket.addEventListener("error", (event) => audit("discord.gateway_error", { error: text(event?.message || "gateway error", 300) }));
    } catch (error) {
      await audit("discord.bot_start_failed", { error: text(error?.message || error, 300) });
      if (!stopped) reconnect = setTimeout(connect, 30_000);
    }
  };

  return {
    start: connect,
    stop() { stopped = true; clearInterval(heartbeat); clearInterval(watcherTimer); clearInterval(entitlementsTimer); clearInterval(spotlightTimer); clearTimeout(reconnect); socket?.close(); }
  };
}
