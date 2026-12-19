import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewVaultForVip } from './vip-review-result.mjs';

test('review denials are terminal results, never server errors or admissions', async () => {
  for (const reason of ['VIDEO_QUALITY_NOT_EXPLICIT:0/4', 'VIDEO_QUALITY_BLACK_OR_BLANK:4/4', 'VIDEO_QUALITY_FROZEN:0.001', 'VIDEO_QUALITY_INSUFFICIENT_MOTION:1', 'VIDEO_QUALITY_PARTIAL_BLACK_OR_BLANK:1/4', 'VIDEO_ADULT_SOURCE_EVIDENCE_MISSING']) {
    const result = await reviewVaultForVip('/private/source.mp4', 'real', async () => { throw new Error(reason); });
    assert.equal(result.ok, true);
    assert.equal(result.accepted, false);
    assert.equal(result.review.reason, reason);
  }
});
test('runtime failures remain retryable errors', async () => {
  for (const reason of ['OLLAMA_503:unavailable', 'VISION_JSON_MISSING:', 'VISION_FRAMES_MISSING', 'VISUAL_REVIEW_TIMEOUT', 'EIO', 'VIDEO_QUALITY_UNKNOWN']) {
    await assert.rejects(reviewVaultForVip('/private/source.mp4', 'real', async () => { throw new Error(reason); }), { message: reason });
  }
});
test('passes the existing source-evidence gate and review result unchanged', async () => {
  const review = { accepted: true, evidence: { tested: true } };
  const result = await reviewVaultForVip('/private/source.mp4', '3d-futa', async (file, lane, options) => {
    assert.equal(file, '/private/source.mp4'); assert.equal(lane, '3d-futa');
    assert.deepEqual(options, { adultSourceVerified: true });
    return review;
  });
  assert.equal(result.review, review); assert.equal(result.accepted, true);
});
