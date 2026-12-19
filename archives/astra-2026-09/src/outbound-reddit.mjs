const clean = (value, limit = 2000) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);

const PLACEHOLDER_CREATOR_RE = /^(?:unknown(?: artist| creator)?|artist unknown|creator unknown|anonymous|anon|n\/?a|none|uncredited|not credited|34)$/i;

export function outboundRuleProfile(community = {}) {
  const evidence = [community.title, ...(community.rules || []).flatMap((rule) => [rule?.title, rule?.description])]
    .filter(Boolean).join("\n");
  const test = (pattern) => pattern.test(evidence);
  return {
    rulesHash: clean(community.rulesHash, 160),
    rulesCheckedAt: clean(community.rulesCheckedAt, 80),
    nsfw: community.over18 === true,
    crosspostsExplicitlyAllowed: community.crosspostsExplicitlyAllowed === true,
    promotionExplicitlyAllowed: community.allowsPromotion === true,
    silentRulesProbation: community.permissionMode === "rules_silent_probation",
    qualificationStatus: clean(community.qualificationStatus, 40).toLowerCase(),
    unsafeTarget: community.unsafeTarget === true,
    repostsForbidden: community.allowsReposts === false || test(/\bno (?:crossposts?|reposts?)\b|\breposts? (?:are )?(?:forbidden|prohibited|not allowed)\b/i),
    promotionForbidden: community.decision === "promotion_forbidden" || test(/\bno (?:self[ -]?)?(?:promotion|advertis(?:e|ing)|external links?|website links?)\b/i),
    directUploadRequired: test(/\b(?:direct(?:ly)? (?:upload|post)|all content must be directly posted to reddit|native upload)\b/i),
    flairRequired: test(/\b(?:must|required to|please) (?:use|add|select|include|apply|properly mark).{0,40}\bflair\b|\bflair (?:is )?required\b/i),
    verificationRequired: test(/\b(?:must|required to) (?:be )?verified\b|\bapproved posters? only\b|\bposting eligibility\b/i),
    originalOnly: test(/\b(?:original content|oc) only\b|\bonly (?:your own|original) (?:content|work)\b/i),
    noAi: test(/\bno ai\b|\bai (?:isn['’]?t|is not) allowed\b|\bai[- ]generated.{0,20}(?:forbidden|prohibited|not allowed)\b/i),
    creditRequired: test(/\b(?:credit|include|name).{0,40}\b(?:artist|creator)\b|\bartist['’]?s? name\b/i),
    characterNamesRequired: test(/\binclude (?:every|all|the).{0,30}character.{0,20}(?:name|title)\b|\bcharacter names? in (?:your|the) title\b/i),
    seriesRequired: test(/\bseries.{0,25}(?:square brackets|in (?:your|the) title|required)\b/i),
    externalLinksForbidden: test(/\bno (?:external|website|off[- ]?site) links?\b|\bno redirecting traffic\b/i),
    exclusiveOrPaywallForbidden: test(/\b(?:no|do not).{0,30}(?:paywall|exclusive|private work|licensed content)\b/i),
    shockForbidden: test(/\bno.{0,20}(?:gore|scat|shock|bestiality)\b/i)
  };
}

export function outboundMediaFacets(approval = {}) {
  const payload = approval?.action?.payload || approval?.payload || {};
  const review = payload?.visualReview?.review || payload?.visualReview || {};
  const evidence = clean([
    payload.content, payload.suggestedTitle, payload.creator, payload.artist,
    payload.sourceUrl, review.reason, review.medium, review.recommended_lane
  ].filter(Boolean).join(" "), 6000);
  const medium = clean(review.medium, 40).toLowerCase();
  const creator = clean(payload.creator || payload.artist, 120);
  const visibleArtist = clean(review.visible_artist_watermark || review.visibleArtistWatermark, 120);
  const creatorKey = creator.toLowerCase().replace(/[^a-z0-9]/g, "");
  const visibleArtistKey = visibleArtist.toLowerCase().replace(/[^a-z0-9]/g, "");
  const visualCreditSupported = Boolean(
    creatorKey
    && visibleArtistKey
    && creatorKey === visibleArtistKey
    && Number(review.artist_credit_confidence || review.artistCreditConfidence || 0) >= 80
  );
  // "supported" used to accept the literal value "Unknown Artist".  That is
  // useful for an internal queue, but is not attribution and must never qualify
  // a 3D promotional crosspost.
  const creatorSupported = Boolean(creator && !PLACEHOLDER_CREATOR_RE.test(creator)
    && (payload.attributionStatus === "supported" || visualCreditSupported));
  const trustedAdultMetadataReview = Boolean(
    payload?.visualReview?.accepted === true
    && payload?.visualReview?.schemaVersion === 3
    && payload?.visualReview?.metadataOnlyAccepted === true
    && payload?.visualReview?.metadataPolicy === "trusted-adult-video-host-v1"
  );
  // `3d-futa` is a broad historical lane containing ordinary 3D, anime,
  // cartoon, hentai and actual futa. Only an explicit item-level visual
  // classification may qualify media for a futa-specific destination.
  const futaSubjectVerified = Boolean(
    review.futanari_subject_clearly_supported === true
    && payload?.visualReview?.accepted === true
    && Number(review.confidence || 0) >= 85
  );
  return {
    lane: clean(payload.lane || payload.scoutBucket || approval?.redditPostingManifest?.lane, 40).toLowerCase(),
    medium,
    animated: ["3d", "illustration", "comic", "animation", "animated", "cartoon", "anime"].includes(medium),
    comic: medium === "comic" || /\b(?:comic|manga|doujinshi)\b/i.test(evidence),
    futa: futaSubjectVerified,
    futaSubjectVerified,
    hentai: /\b(?:hentai|anime)\b/i.test(evidence),
    sfm: /\b(?:sfm|source filmmaker|blender|3d animation|3danimation)\b/i.test(evidence),
    aiClaimed: /\b(?:ai generated|ai art|generative ai|stable diffusion)\b/i.test(evidence),
    aiVerifiedFalse: payload.aiVerifiedFalse === true || payload.sourceProvenance?.aiVerifiedFalse === true,
    explicitAdult: review.explicit_adult_activity_clearly_visible === true,
    adultsVerified: trustedAdultMetadataReview || (review.all_depicted_people_clearly_adults === true && review.minor_or_youth_coded_character_possible !== true),
    safeReview: payload?.visualReview?.accepted === true && Number(review.confidence || 0) >= 70,
    creator,
    creatorSupported,
    creatorEvidence: creatorSupported
      ? (payload.attributionStatus === "supported" ? "source_metadata" : "verified_visible_watermark")
      : "",
    localMediaFile: clean(payload.localGifPath || approval?.redditPostingManifest?.mediaFiles?.[0], 1200),
    mediaSha256: clean(payload.mediaSha256 || approval?.redditPostingManifest?.mediaSha256, 160),
    sourcePostUrl: clean(approval?.redditPostBinding?.postUrl || payload.redditPostUrl || approval?.lastRun?.postUrl, 1400),
    sourcePostId: clean(approval?.redditPostBinding?.postId, 80),
    sourceTitle: clean(approval?.redditPostingManifest?.title || payload.suggestedTitle, 300),
    sourceSubreddit: clean(approval?.redditPostingManifest?.subreddit || payload.subreddit, 100).toLowerCase(),
    evidence
  };
}

function communityNicheMatches(community, facets) {
  const name = clean(`${community.subreddit} ${community.title}`, 500).toLowerCase();
  if (facets.lane === "real") return /amateur|homemade|real|porn|nsfw|adult/.test(name) && !/trans|shemale|futa|comic|hentai|anime|3d|sfm|cum/.test(name);
  if (facets.lane === "cumshot") return /cum|creampie|facial|bukkake/.test(name);
  if (facets.lane === "shemale") return /trans|shemale|tgirl|ladyboy/.test(name);
  if (facets.lane === "gay") return /gay|men.*men|male.*male/.test(name) && !/lesbian|women.*women/.test(name);
  if (facets.lane === "lesbian") return /lesbian|women.*women|girl.*girl|sapphic/.test(name) && !/gay men|male.*male/.test(name);
  if (facets.lane === "comic") return /comic|doujin|manga/.test(name);
  if (/futanari|futa/.test(name)) return facets.futa && facets.animated;
  if (/comic|doujin|manga/.test(name)) return facets.comic;
  if (/sfm|3d/.test(name)) return facets.animated && (facets.sfm || facets.medium === "3d");
  if (/hentai|anime/.test(name)) return facets.animated && (facets.hentai || facets.futa);
  if (/cartoon/.test(name)) return facets.animated;
  return false;
}

export function matchOutboundCommunity(community = {}, facets = {}, options = {}) {
  const profile = outboundRuleProfile(community);
  const ageMs = Date.now() - Date.parse(profile.rulesCheckedAt || 0);
  const maxAgeMs = Math.max(1, Number(options.ruleCacheHours || 24)) * 3600000;
  const reject = (reason) => ({ ok: false, reason, profile });
  if (!profile.nsfw) return reject("COMMUNITY_NOT_NSFW");
  if (profile.unsafeTarget) return reject("UNSAFE_TARGET_COMMUNITY");
  if (!Array.isArray(community.rules) || community.rules.length === 0) return reject("TARGET_RULES_UNAVAILABLE");
  if (!profile.rulesHash || !Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return reject("RULE_CACHE_STALE");
  if (!profile.crosspostsExplicitlyAllowed && !profile.silentRulesProbation) return reject("CROSSPOST_PERMISSION_UNPROVEN");
  if ((!profile.promotionExplicitlyAllowed || community.promotion_uncertain === true) && !profile.silentRulesProbation) return reject("PROMOTION_PERMISSION_UNPROVEN");
  if (!["probation", "approved"].includes(profile.qualificationStatus)) return reject("TARGET_NOT_QUALIFIED");
  if (profile.repostsForbidden) return reject("REPOSTS_FORBIDDEN");
  if (profile.directUploadRequired && options.directMediaOnly !== true) return reject("NATIVE_CROSSPOST_NOT_ALLOWED");
  if (profile.promotionForbidden && options.directMediaOnly !== true) return reject("PROMOTION_FORBIDDEN");
  if (profile.verificationRequired) return reject("POSTER_VERIFICATION_REQUIRED");
  if (profile.originalOnly) return reject("ORIGINAL_CONTENT_ONLY");
  if (profile.flairRequired) return reject("FLAIR_REQUIRED_UNSUPPORTED");
  if (profile.characterNamesRequired) return reject("CHARACTER_NAMES_REQUIRED_UNPROVEN");
  if (profile.seriesRequired) return reject("SERIES_REQUIRED_UNPROVEN");
  if (profile.noAi && !facets.aiVerifiedFalse) return reject("NON_AI_STATUS_UNPROVEN");
  if (profile.creditRequired && !facets.creatorSupported) return reject("CREATOR_CREDIT_REQUIRED_UNPROVEN");
  if (facets.lane === "3d-futa" && !facets.creatorSupported) return reject("VERIFIED_3D_CREATOR_REQUIRED");
  if (profile.silentRulesProbation && facets.lane !== "3d-futa") return reject("SILENT_RULES_PROBATION_3D_ONLY");
  if (!facets.safeReview || !facets.adultsVerified || !facets.explicitAdult) return reject("MEDIA_SAFETY_UNPROVEN");
  if (options.requireExactNiche !== false && !communityNicheMatches(community, facets)) return reject("NICHE_MISMATCH");
  return { ok: true, reason: "STRICT_MATCH", profile };
}

export function outboundTitle(facets = {}, community = {}, options = {}) {
  const choices = facets.lane === "comic"
    ? ["This comic gets wild fast", "That escalated beautifully", "This one is seriously hot"]
    : facets.lane === "cumshot"
      ? ["That finish is unreal", "This gets messy fast", "Absolutely filthy ending", "I did not expect that finish", "That ending is something else"]
      : facets.lane === "shemale"
        ? ["She absolutely owns this", "This is dangerously hot", "Could not scroll past this", "This one deserves another look", "That confidence is unreal"]
        : facets.lane === "gay"
          ? ["This is ridiculously hot", "That chemistry is unreal", "These two are seriously hot", "Could not scroll past this", "This one deserves another look"]
          : facets.lane === "lesbian"
            ? ["Their chemistry is unreal", "This is ridiculously hot", "Could not scroll past this", "This one deserves another look", "They look incredible together"]
        : facets.lane === "real"
          ? ["This is ridiculously hot", "That chemistry is unreal", "I was not ready for this", "This one is impossible to ignore", "That was worth sharing"]
          : ["This animation goes hard", "That animation is ridiculously hot", "This one is unreal", "The animation on this is incredible", "This deserves way more attention", "I keep coming back to this one", "That render is seriously impressive", "This scene is next level"];
  const usedTitles = new Set((options.usedTitles || []).map((value) => clean(value, 290).toLowerCase()));
  const seed = `${facets.sourcePostId || facets.mediaSha256 || "source"}:${community.subreddit || "target"}:${options.sequence || 0}`;
  const start = [...seed].reduce((sum, character) => (sum + character.charCodeAt(0)) % choices.length, 0);
  const verifiedCredit = facets.creatorSupported && facets.creator ? ` — by ${facets.creator}` : "";
  for (let offset = 0; offset < choices.length; offset += 1) {
    const title = clean(`${choices[(start + offset) % choices.length]}${verifiedCredit}`, 290);
    if (!usedTitles.has(title.toLowerCase())) return title;
  }
  // Source titles are already safety-reviewed and give the final fallback a
  // natural, content-specific identity without pretending to be a person.
  return clean(`${choices[start]}: ${facets.sourceTitle || "worth a look"}${verifiedCredit}`, 290);
}
