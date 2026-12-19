const clean = (value, max = 1800) => String(value || "").trim().slice(0, max);
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, Number(value || 0)));
const records = (ledger) => Array.isArray(ledger?.records) ? ledger.records : [];

function sourceKey(value) {
  const raw = clean(value, 1200);
  try { return new URL(raw).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return raw.toLowerCase() || "unknown"; }
}

function titleFamily(value) {
  return clean(value, 400)
    .replace(/\blink in comments\b/gi, " ")
    .replace(/\b(?:artist|performer|creator)\s*:\s*[^|]+/gi, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[@#][\w.-]+/g, " ")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim().toLowerCase().split(/\s+/).slice(0, 6).join(" ");
}

function combinedMetrics(record) {
  const a = record?.metrics || {};
  const b = record?.redditMetrics || {};
  const number = (key) => Number(a[key] || 0) + Number(b[key] || 0);
  return {
    sessions: number("sessions"), completions: number("completions"), saves: number("saves"),
    comments: number("comments"), shares: number("shares"), registrations: number("registrations"),
    returningSessions: number("returningSessions"), creatorProConversions: number("creatorProConversions")
  };
}

function quality(metrics) {
  if (!metrics.sessions) return 0;
  return (metrics.completions * 4 + metrics.saves * 3 + metrics.comments * 2 + metrics.shares * 2 +
    metrics.returningSessions * 5 + metrics.registrations * 8 + metrics.creatorProConversions * 20) / metrics.sessions;
}

function groupRows(items, keyFor) {
  const grouped = new Map();
  for (const item of items) {
    const key = keyFor(item);
    if (!key || key === "unknown") continue;
    const current = grouped.get(key) || { key, campaigns: 0, sessions: 0, scoreTotal: 0, removals: 0 };
    const metrics = combinedMetrics(item);
    current.campaigns += 1;
    current.sessions += metrics.sessions;
    current.scoreTotal += quality(metrics) * metrics.sessions;
    if (item.removed) current.removals += 1;
    grouped.set(key, current);
  }
  return [...grouped.values()].map((row) => ({ ...row, quality: row.sessions ? row.scoreTotal / row.sessions : 0 }));
}

export function buildBoundedOptimizer({ ledger = {}, recentRemovedByLane = {}, laneStock = {}, laneOffsets = {}, now = Date.now() } = {}) {
  const items = records(ledger).filter((item) => {
    const at = Date.parse(item.selectedAt || item.hour || "");
    return !Number.isFinite(at) || now - at <= 30 * 86400000;
  });
  // Broken destination bindings must never produce positive learning. Keep
  // their removal evidence below, but exclude their engagement metrics.
  const trustedItems = items.filter((item) => item?.integrity?.attributionReceived === true && item?.integrity?.publisherUrlMismatch !== true);
  const totalSessions = trustedItems.reduce((sum, item) => sum + combinedMetrics(item).sessions, 0);
  const attributedRecords = trustedItems.length;
  const evidenceReady = totalSessions >= 100 && attributedRecords >= 5;
  const sourceRows = groupRows(trustedItems, (item) => clean(item.sourceId, 100).toLowerCase() || sourceKey(item.source));
  const familyRows = groupRows(trustedItems, (item) => clean(item.titleFamily, 200) || titleFamily(item.title));
  const laneRows = groupRows(trustedItems, (item) => clean(item.lane, 60) || "unknown");
  const eligibleLanes = laneRows.filter((row) => row.sessions >= 20 && row.campaigns >= 3);
  const averageLaneQuality = eligibleLanes.length
    ? eligibleLanes.reduce((sum, row) => sum + row.quality, 0) / eligibleLanes.length : 0;
  const laneBoosts = {};
  const inventoryPriority = {};
  for (const lane of ["3d-futa", "real", "cumshot", "shemale", "gay", "lesbian", "comic"]) {
    const row = laneRows.find((item) => item.key === lane);
    let boost = evidenceReady && row?.sessions >= 20 && row?.campaigns >= 3 ? clamp(Math.round((row.quality - averageLaneQuality) * 3), -10, 10) : 0;
    if (Number(recentRemovedByLane[lane] || 0) >= 2) boost = Math.min(boost, -15);
    laneBoosts[lane] = boost;
    const stock = Number(laneStock[lane] || 0);
    inventoryPriority[lane] = evidenceReady ? clamp(5 - stock, 0, 5) : 0;
  }
  const sourceAdjustments = Object.fromEntries(sourceRows.map((row) => [row.key,
    evidenceReady && row.sessions >= 20 && row.campaigns >= 3
      ? clamp(Math.round((row.quality - averageLaneQuality) * 2) - Math.min(10, row.removals * 5), -10, 10)
      : 0
  ]));
  const titleFamilyPenalties = Object.fromEntries(familyRows.map((row) => [row.key,
    evidenceReady && row.campaigns >= 2 ? -clamp((row.campaigns - 1) * 2 + row.removals * 3, 0, 10) : 0
  ]));
  const postingWindowAdjustments = {};
  for (const row of laneRows) {
    const laneItems = items.filter((item) => clean(item.lane, 60) === row.key && combinedMetrics(item).sessions > 0);
    const weighted = laneItems.reduce((state, item) => {
      const at = Date.parse(item.selectedAt || item.hour || "");
      if (!Number.isFinite(at)) return state;
      const weight = Math.max(1, combinedMetrics(item).sessions * Math.max(0.1, quality(combinedMetrics(item))));
      state.total += new Date(at).getUTCMinutes() * weight; state.weight += weight; return state;
    }, { total: 0, weight: 0 });
    const observedMinute = weighted.weight ? weighted.total / weighted.weight : Number(laneOffsets[row.key] || 0);
    postingWindowAdjustments[row.key] = evidenceReady && laneItems.length >= 3
      ? clamp(Math.round(observedMinute - Number(laneOffsets[row.key] || 0)), -10, 10) : 0;
  }
  return {
    version: 4, generatedAt: new Date(now).toISOString(), evidenceReady, totalSessions, attributedRecords,
    minimumSessions: 100, minimumAttributedRecords: 5, minimumCampaignsPerAdaptiveGroup: 3, laneBoosts, inventoryPriority,
    sourceAdjustments, titleFamilyPenalties, postingWindowAdjustments,
    evidence: { sources: sourceRows, titleFamilies: familyRows, lanes: laneRows },
    decisions: {
      eligibleContent: { enabled: evidenceReady, maximumChange: 10, rollback: "restore neutral content score" },
      postingWindow: { enabled: evidenceReady, maximumChangeMinutes: 10, currentChanges: postingWindowAdjustments, rollback: "restore configured stagger" },
      weakSourceReduction: { enabled: evidenceReady, maximumReductionPercent: 25, rollback: "restore configured source weight" },
      inventoryPriority: { enabled: evidenceReady, maximumTargetIncrease: 5, publishingVolumeMayIncrease: false, rollback: "restore configured lane target" },
      repetitionPenalty: { enabled: evidenceReady, maximumPenalty: 10, rollback: "restore neutral title-family score" }
    },
    guards: {
      postingVolumeMayIncrease: false, filteredPostsMayRetry: false, enforcementAppealsAllowed: false,
      uncertainAttributionAllowed: false, ageJudgementAllowed: false, removalOverrideAllowed: false,
      unclearCommunityRulesAllowed: false, safetyGateOverrideAllowed: false, duplicateGateOverrideAllowed: false
    }
  };
}
