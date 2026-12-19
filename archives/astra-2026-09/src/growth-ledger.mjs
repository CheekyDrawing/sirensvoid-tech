const clean = (value, max = 1800) => String(value || "").trim().slice(0, max);
const list = (value) => Array.isArray(value) ? value : [];
const approvalsList = (value) => Array.isArray(value) ? value : list(value?.approvals);

function postId(value = "") {
  const match = clean(value).match(/\/comments\/([a-z0-9]+)(?:\/|$)/i);
  return match?.[1] || "";
}

function approvalTitle(approval) {
  const payload = approval?.action?.payload || {};
  return clean(
    approval?.draft?.title || payload.suggestedTitle || payload.title || payload.content || "",
    300
  );
}

function approvalCreator(approval, fallback = "") {
  const payload = approval?.action?.payload || {};
  return clean(payload.artist || payload.supportedCreator || payload.creatorName || payload.creator || payload.performer || fallback, 160);
}

function approvalSource(approval, fallback = "") {
  const payload = approval?.action?.payload || {};
  return clean(payload.sourceUrl || payload.originalSourceUrl || payload.originalXUrl || fallback, 1200);
}

function metrics(value = {}) {
  return {
    sessions: Number(value.sessions || 0),
    plays: Number(value.plays || 0),
    completions: Number(value.completions || 0),
    saves: Number(value.saves || 0),
    comments: Number(value.comments || 0),
    shares: Number(value.shares || 0),
    registrations: Number(value.registrations || 0),
    returningSessions: Number(value.returningSessions || value.returnVisits || 0),
    creatorProConversions: Number(value.creatorProConversions || 0),
    adRevenueCents: Number(value.adRevenueCents || 0)
  };
}

function publisherDestination(platform, item) {
  if (!item) return null;
  return {
    platform,
    state: clean(item.state, 40),
    postId: clean(item.tweetId || item.uri || item.cid || "", 300),
    postUrl: clean(item.postUrl, 1200),
    postedAt: clean(item.postedAt, 80),
    caption: clean(item.caption, 600),
    attempts: Number(item.attempts || 0),
    error: clean(item.error, 500)
  };
}

export function buildGrowthLedger({ decisionsDoc = {}, approvalsDoc = [], xDoc = {}, blueskyDoc = {} } = {}) {
  const approvals = approvalsList(approvalsDoc);
  const approvalById = new Map(approvals.map((item) => [clean(item?.id, 160), item]));
  const xRows = [...list(xDoc.history), ...list(xDoc.items)];
  const bskyRows = [...list(blueskyDoc.history), ...list(blueskyDoc.items)];
  const xByApproval = new Map(xRows.map((item) => [clean(item?.approvalId, 160), item]));
  const bskyByApproval = new Map(bskyRows.map((item) => [clean(item?.approvalId, 160), item]));
  const redditAttribution = new Map(list(decisionsDoc.redditAttribution).map((item) => [clean(item?.campaignId, 160).replace(/^reddit-/, ""), item]));
  const records = [];

  for (const decision of list(decisionsDoc.decisions)) {
    const approvalId = clean(decision.approvalId, 160);
    const approval = approvalById.get(approvalId) || {};
    const payload = approval?.action?.payload || {};
    const lastRun = approval?.lastRun || {};
    const reddit = lastRun.type === "reddit.posted" || lastRun.postUrl ? {
      platform: "reddit",
      state: clean(lastRun.redditVisibilityStatus || approval?.scheduler?.redditVisibilityStatus || "posted", 60),
      subreddit: clean(lastRun.subreddit || payload.subreddit || payload.targetSubreddit, 100),
      postId: postId(lastRun.postUrl || payload.redditPostUrl),
      postUrl: clean(lastRun.postUrl || payload.redditPostUrl, 1200),
      commentId: postId(lastRun.commentUrl || payload.redditCommentUrl) ? clean((lastRun.commentUrl || payload.redditCommentUrl).split("/").filter(Boolean).at(-1), 100) : "",
      commentUrl: clean(lastRun.commentUrl || payload.redditCommentUrl, 1200),
      postedAt: clean(lastRun.postedAt, 80),
      visibilityCheckedAt: clean(lastRun.visibilityCheckedAt, 80),
      mediaVerified: Boolean(lastRun.mediaVerified),
      commentVerified: Boolean(lastRun.commentVerified),
      error: clean(lastRun.error || lastRun.commentError, 500)
    } : null;
    const xItem = xByApproval.get(approvalId);
    const bskyItem = bskyByApproval.get(approvalId);
    const destinations = [reddit, publisherDestination("x", xItem), publisherDestination("bluesky", bskyItem)].filter(Boolean);
    const attributed = decision.attribution || {};
    const redditMetrics = redditAttribution.get(approvalId) || {};
    const exactUrl = clean(decision.vaultUrl || payload.vaultUrl || payload.siteUrl || payload.url || payload.sirensVaultUrl, 1800);
    const interactiveCampaign = ["community-games", "winner-stays"].includes(clean(payload.source || decision.source, 60).toLowerCase());
    // Games intentionally send social users to the live Reddit voting thread;
    // ordinary campaigns send them to the exact SirensVoid item. Compare each
    // campaign against its actual canonical destination instead of falsely
    // flagging every correctly-linked game as a vault URL mismatch.
    const expectedSocialUrl = interactiveCampaign && reddit?.postUrl ? reddit.postUrl : exactUrl;
    const urlMismatch = destinations.some((destination) => destination.platform !== "reddit"
      && destination.state === "posted" && destination.caption && expectedSocialUrl && !destination.caption.includes(expectedSocialUrl));
    records.push({
      id: clean(decision.id, 180),
      hour: clean(decision.hour, 40),
      approvalId,
      lane: clean(decision.lane || payload.lane || payload.scoutBucket || payload.contentKind || "unknown", 60),
      source: approvalSource(approval, decision.source),
      sourceId: clean(payload.sourceId || payload.source || "", 100).toLowerCase(),
      creator: approvalCreator(approval, decision.creator),
      mediaFingerprint: clean(decision.mediaFingerprint || payload.mediaSha256 || xItem?.mediaSha256 || bskyItem?.mediaSha256, 300),
      title: approvalTitle(approval),
      titleFamily: clean(approval?.scheduler?.titleFamily || payload.titleFamily || "", 200),
      selectedAt: clean(decision.selectedAt, 80),
      score: Number(decision.score || 0),
      exactSirensVoidUrl: exactUrl,
      expectedSocialUrl,
      destinations,
      visibility: reddit?.state || "not-posted",
      removed: Boolean(reddit && ["filtered", "moderator_removed", "reddit_removed", "deleted"].includes(reddit.state)),
      metrics: metrics(attributed),
      redditMetrics: metrics(redditMetrics),
      integrity: {
        hasExactUrl: Boolean(exactUrl),
        hasFingerprint: Boolean(decision.mediaFingerprint || payload.mediaSha256 || xItem?.mediaSha256 || bskyItem?.mediaSha256),
        hasDestination: destinations.length > 0,
        publisherUrlMismatch: urlMismatch,
        attributionReceived: Object.values(metrics(attributed)).some((value) => value > 0) || Object.values(metrics(redditMetrics)).some((value) => value > 0)
      }
    });
  }

  const summary = {
    records: records.length,
    exactUrls: records.filter((item) => item.integrity.hasExactUrl).length,
    fingerprints: records.filter((item) => item.integrity.hasFingerprint).length,
    destinations: records.filter((item) => item.integrity.hasDestination).length,
    attributed: records.filter((item) => item.integrity.attributionReceived).length,
    publisherUrlMismatches: records.filter((item) => item.integrity.publisherUrlMismatch).length,
    removed: records.filter((item) => item.removed).length
  };
  return { version: 1, generatedAt: new Date().toISOString(), summary, records };
}
