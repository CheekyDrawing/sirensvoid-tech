// Scheduling and failure bookkeeping only. This module never approves media.
const stamp = value => Date.parse(value || "") || 0;
export function selectComicPublications(items, { now = Date.now(), limit = 5, safetyReject = () => false } = {}) {
  return items.filter(item => item.kind === "comic" &&
    ["candidate", "publishing"].includes(item.status) && !item.siteUrl &&
    !item.publicationRetryExhausted && !item.reject && !safetyReject(item) &&
    (!item.nextPublishAttemptAt || (Number.isFinite(Date.parse(item.nextPublishAttemptAt)) && stamp(item.nextPublishAttemptAt) <= now)) &&
    (item.status !== "publishing" || stamp(item.publishClaimedAt || item.updatedAt) <= now - 6 * 60_000)
  ).sort((a, b) =>
    Number(b.status === "publishing") - Number(a.status === "publishing") ||
    stamp(a.createdAt || a.updatedAt) - stamp(b.createdAt || b.updatedAt) || String(a.id).localeCompare(String(b.id))
  ).slice(0, Math.max(0, Math.min(5, limit)));
}

export function comicPublicationFailure(item, error, { now = Date.now(), transientReview = false } = {}) {
  const message = String(error?.message || error || "UNKNOWN_PUBLICATION_ERROR").slice(0, 500);
  // Never roll a recorded site publication or an owner's decision backwards.
  if (item.siteUrl || !["candidate", "publishing"].includes(item.status)) return {};
  const terminal = /COMIC_(?:VISUAL_SAFETY_REJECTED|SOURCE_SAFETY|TOO_SHORT|PAGES_REQUIRED|PAGE_NOT_IMAGE)|CONTENT_SAFETY_REJECTED|PERMANENT_POSTED_DUPLICATE/.test(message);
  const transport = transientReview || /COMIC_FULL_SOURCE_REFRESH_FAILED|VISUAL_REVIEW_FAILED|timeout|timed out|AbortError|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|UND_ERR|HTTP[^\d]*(?:401|403|404|408|429|451|5\d\d)|COMIC_PAGE_DOWNLOAD_(?:401|403|404|408|429|451|5\d\d)/i.test(message);
  if (terminal) return { status: "rejected", error: message, reject: message, nextPublishAttemptAt: "", publicationFailureKind: "content-rejection" };
  const attempts = Math.max(0, Number(item.publicationFailureCount) || 0) + 1;
  const exhausted = !transport || attempts >= 3;
  const accessBlocked = /(?:401|403|451)/.test(message);
  const missing = /404/.test(message);
  const waitMs = missing ? 24 * 3600_000 : accessBlocked ? 6 * 3600_000 : Math.min(60, 10 * 2 ** (attempts - 1)) * 60_000;
  return {
    status: item.status, error: message, reject: "", publicationFailureCount: attempts,
    publicationFailureKind: exhausted ? "technical-hold" : "technical-retry",
    publicationRetryExhausted: exhausted,
    nextPublishAttemptAt: exhausted ? "" : new Date(now + waitMs).toISOString(),
  };
}
