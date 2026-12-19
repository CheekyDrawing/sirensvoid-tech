const clean = (value, limit = 2000) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);

export const REPOST_CLASSES = Object.freeze({
  NATIVE_REPOST: "native_repost",
  NATIVE_QUOTE: "native_quote",
  SIRENSVOID_PROMOTIONAL_CROSSPOST: "sirensvoid_promotional_crosspost",
  DOWNLOADED_MEDIA_INGESTION: "downloaded_media_ingestion"
});

export function repostClassFor(item = {}) {
  if (item.kind === "social_repost") return item.distributionMode === "native_repost"
    ? REPOST_CLASSES.NATIVE_REPOST : REPOST_CLASSES.NATIVE_QUOTE;
  if (item.kind === "outbound_reddit") return REPOST_CLASSES.SIRENSVOID_PROMOTIONAL_CROSSPOST;
  if (item.kind === "inbound_reddit") return REPOST_CLASSES.NATIVE_REPOST;
  if (item.kind === "downloaded_ingestion" || item.downloadedMedia === true) return REPOST_CLASSES.DOWNLOADED_MEDIA_INGESTION;
  return "";
}

export function phase4CompletionStatus({ curatorEntries = [], outboundEntries = [], now = Date.now() } = {}) {
  const external = (outboundEntries || []).filter((entry) => entry && entry.postingMode === "native_crosspost");
  const published = external.filter((entry) => Boolean(entry.publishedAt));
  const firstAt = Math.min(...published.map((entry) => Date.parse(entry.publishedAt)).filter(Number.isFinite));
  const cleanDays = Number.isFinite(firstAt) ? Math.max(0, (now - firstAt) / 86400000) : 0;
  const violationStates = new Set(["filtered", "moderator_removed", "reddit_removed", "deleted", "moderator_warning"]);
  const violations = external.filter((entry) => violationStates.has(clean(entry.state, 40).toLowerCase()) || entry.noAutoRetry === true);
  const uncertain = external.filter((entry) => ["submitting", "uncertain"].includes(clean(entry.state, 40).toLowerCase()));
  const incompleteVisibility = published.filter((entry) => entry.state === "published"
    && (!Array.isArray(entry.visibilityCheckpointsCompleted) || entry.visibilityCheckpointsCompleted.length < 4));
  const classes = [...(curatorEntries || []), ...external].reduce((acc, entry) => {
    const key = entry.repostClass || repostClassFor(entry) || "unclassified";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const complete = published.length > 0 && cleanDays >= 14 && violations.length === 0
    && uncertain.length === 0 && incompleteVisibility.length === 0;
  return {
    complete,
    requiredCleanDays: 14,
    cleanDays: Number(cleanDays.toFixed(2)),
    externalPublished: published.length,
    violations: violations.length,
    uncertain: uncertain.length,
    incompleteVisibility: incompleteVisibility.length,
    classes,
    reason: complete ? "clean_14_day_external_record" : published.length === 0 ? "no_external_publication_evidence"
      : violations.length ? "rule_or_enforcement_violation"
        : uncertain.length ? "uncertain_external_submission"
          : incompleteVisibility.length ? "visibility_checkpoints_incomplete"
            : "clean_record_still_calibrating"
  };
}

