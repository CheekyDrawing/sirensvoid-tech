// Content decisions are terminal queue results. Infrastructure errors must retry.
const REJECTION = /^(?:VIDEO_QUALITY_(?:NOT_EXPLICIT|BLACK_OR_BLANK|FROZEN|INSUFFICIENT_MOTION|PARTIAL_BLACK_OR_BLANK)(?::|$)|VIDEO_ADULT_SOURCE_EVIDENCE_MISSING$)/;

export async function reviewVaultForVip(file, lane, reviewLocalMediaForLane) {
  try {
    const review = await reviewLocalMediaForLane(file, lane, { adultSourceVerified: true });
    return { ok: true, accepted: review.accepted === true, review };
  } catch (error) {
    const reason = String(error?.message || '');
    if (!REJECTION.test(reason)) throw error;
    return { ok: true, accepted: false, review: { accepted: false, reason: reason.slice(0, 600) } };
  }
}
