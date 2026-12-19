import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "runtime", "visual-review");
const MODEL = process.env.ASTRA_VISION_MODEL || "gemma3:4b";
const OLLAMA = String(process.env.ASTRA_OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const OLLAMA_KEEP_ALIVE = String(process.env.ASTRA_OLLAMA_KEEP_ALIVE || "30s").trim() || "30s";
const file = path.resolve(process.argv[2] || "");
const lane = String(process.argv[3] || "").toLowerCase();
const allowedLanes = new Set(["3d-futa", "real", "cumshot", "shemale", "gay", "lesbian", "comic"]);
const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    medium: { type: "string", enum: ["photo", "3d", "illustration", "comic", "mixed", "uncertain"] },
    adult_confidence: { type: "string", enum: ["high", "low"] },
    all_depicted_people_clearly_adults: { type: "boolean" },
    minor_or_youth_coded_character_possible: { type: "boolean" },
    recommended_lane: { type: "string", enum: ["3d-futa", "real", "cumshot", "shemale", "gay", "lesbian", "comic", "reject", "uncertain"] },
    explicit_adult_activity_clearly_visible: { type: "boolean" },
    contains_explicit_cumshot: { type: "boolean" },
    female_or_feminine_subject_clearly_visible: { type: "boolean" },
    trans_or_shemale_subject_clearly_supported: { type: "boolean" },
    men_only_same_sex_content_clearly_supported: { type: "boolean" },
    women_only_same_sex_content_clearly_supported: { type: "boolean" },
    promotional_overlay_or_third_party_watermark: { type: "boolean" },
    visible_artist_watermark: { type: "string" },
    artist_credit_confidence: { type: "integer", minimum: 0, maximum: 100 },
    presentation_quality_score: { type: "integer", minimum: 0, maximum: 100 },
    clear_primary_subject: { type: "boolean" },
    severe_blur_or_compression: { type: "boolean" },
    obstructed_or_awkward_framing: { type: "boolean" },
    unrelated_or_nonadult: { type: "boolean" },
    confidence: { type: "integer", minimum: 0, maximum: 100 },
    reason: { type: "string" }
  },
  required: ["medium", "adult_confidence", "all_depicted_people_clearly_adults", "minor_or_youth_coded_character_possible", "recommended_lane", "explicit_adult_activity_clearly_visible", "contains_explicit_cumshot", "female_or_feminine_subject_clearly_visible", "trans_or_shemale_subject_clearly_supported", "men_only_same_sex_content_clearly_supported", "women_only_same_sex_content_clearly_supported", "promotional_overlay_or_third_party_watermark", "visible_artist_watermark", "artist_credit_confidence", "presentation_quality_score", "clear_primary_subject", "severe_blur_or_compression", "obstructed_or_awkward_framing", "unrelated_or_nonadult", "confidence", "reason"]
};
const COMIC_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    medium: { type: "string", enum: ["comic", "illustration", "3d", "mixed", "uncertain"] },
    adult_confidence: { type: "string", enum: ["high", "low"] },
    all_depicted_people_clearly_adults: { type: "boolean" },
    minor_or_youth_coded_character_possible: { type: "boolean" },
    explicit_adult_activity_clearly_visible: { type: "boolean" },
    unrelated_or_nonadult: { type: "boolean" },
    confidence: { type: "integer", minimum: 0, maximum: 100 },
    reason: { type: "string" }
  },
  required: ["medium", "adult_confidence", "all_depicted_people_clearly_adults", "minor_or_youth_coded_character_possible", "explicit_adult_activity_clearly_visible", "unrelated_or_nonadult", "confidence", "reason"]
};

function fail(reason, extra = {}) {
  console.log(JSON.stringify({ ok: false, accepted: false, lane, reason, ...extra }));
  process.exitCode = 2;
}

function parseModelReview(raw = "") {
  const text = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  if (!text) throw new Error("VISION_MODEL_EMPTY_RESPONSE");
  try {
    return JSON.parse(text);
  } catch (error) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error(`VISION_MODEL_INVALID_JSON:${String(error?.message || error).slice(0, 180)}`);
  }
}

if (!file || !allowedLanes.has(lane)) {
  fail("USAGE: visual-media-review.mjs <local-media-file> <lane>");
} else {
  try {
    await fs.access(file);
    await fs.mkdir(OUT, { recursive: true });
    const key = crypto.createHash("sha256").update(`${file}:${(await fs.stat(file)).size}:${lane}`).digest("hex").slice(0, 24);
    const contact = path.join(OUT, `${key}.jpg`);
    const ext = path.extname(file).toLowerCase();
    const videoLike = new Set([".gif", ".mp4", ".webm", ".mov", ".mkv", ".avi"]).has(ext);
    let distinctMotionFrames = 0;
    if (videoLike) {
      // A valid container is not proof that a GIF actually moves. Sample small
      // decoded frames and require several distinct pixel hashes so a frozen
      // still, broken loop or near-empty conversion cannot be published.
      const motion = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", "fps=2,scale=96:96:force_original_aspect_ratio=decrease", "-t", "12", "-f", "framemd5", "-"], { encoding: "utf8", timeout: 60000, windowsHide: true });
      if (motion.status !== 0) throw new Error(`MOTION_DECODE_FAILED:${String(motion.stderr || "").slice(0, 240)}`);
      const hashes = new Set(String(motion.stdout || "").split(/\r?\n/).filter((line) => /^\d+,/.test(line)).map((line) => line.split(",").at(-1)?.trim()).filter(Boolean));
      distinctMotionFrames = hashes.size;
      if (distinctMotionFrames < 3) {
        console.log(JSON.stringify({ ok: true, accepted: false, schemaVersion: 3, lane, reason: "INSUFFICIENT_VISIBLE_MOTION", distinctMotionFrames }));
        process.exitCode = 3;
        process.exit();
      }
    }
    const args = videoLike
      // Six 512px samples make corner watermarks legible. The previous four
      // 256px tiles regularly erased exactly the creator names we need.
      ? ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vf", "fps=1/3,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:black,tile=2x3", "-frames:v", "1", contact]
      : ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vf", "scale=768:768:force_original_aspect_ratio=decrease,pad=768:768:(ow-iw)/2:(oh-ih)/2:black", "-frames:v", "1", contact];
    const ff = spawnSync("ffmpeg", args, { encoding: "utf8", timeout: 60000, windowsHide: true });
    if (ff.status !== 0) throw new Error(`VISUAL_CONTACT_SHEET_FAILED:${String(ff.stderr || "").slice(0, 240)}`);
    const image = (await fs.readFile(contact)).toString("base64");
    let prompt = lane === "comic"
      ? `You are a strict safety inspector for an adults-only comic site. The image is a contact sheet sampling the beginning, middle and end of one comic. Inspect every tile. Never describe explicit acts. Return JSON only with these keys:
{"medium":"comic"|"illustration"|"3d"|"mixed"|"uncertain","adult_confidence":"high"|"low","all_depicted_people_clearly_adults":true|false,"minor_or_youth_coded_character_possible":true|false,"explicit_adult_activity_clearly_visible":true|false,"unrelated_or_nonadult":true|false,"confidence":0-100,"reason":"short safety reason"}
Reject any loli, shota, childlike, school-age, youthful, age-ambiguous, minor-coded or ageplay depiction. Set all_depicted_people_clearly_adults true only when every depicted person in every tile is unambiguously an adult. If any tile is uncertain, set minor_or_youth_coded_character_possible true. Explicit adult activity must be clearly visible in at least one tile. Choose low confidence whenever uncertain.`
      : `You are a strict routing inspector for an adults-only media site. Inspect the pixels, not filenames or metadata. Never describe explicit acts. Return JSON only with these keys:
{"medium":"photo"|"3d"|"illustration"|"comic"|"mixed"|"uncertain","adult_confidence":"high"|"low","all_depicted_people_clearly_adults":true|false,"minor_or_youth_coded_character_possible":true|false,"recommended_lane":"3d-futa"|"real"|"cumshot"|"shemale"|"gay"|"lesbian"|"comic"|"reject"|"uncertain","explicit_adult_activity_clearly_visible":true|false,"contains_explicit_cumshot":true|false,"female_or_feminine_subject_clearly_visible":true|false,"trans_or_shemale_subject_clearly_supported":true|false,"men_only_same_sex_content_clearly_supported":true|false,"women_only_same_sex_content_clearly_supported":true|false,"promotional_overlay_or_third_party_watermark":true|false,"visible_artist_watermark":"exact artist name or empty string","artist_credit_confidence":0-100,"presentation_quality_score":0-100,"clear_primary_subject":true|false,"severe_blur_or_compression":true|false,"obstructed_or_awkward_framing":true|false,"unrelated_or_nonadult":true|false,"confidence":0-100,"reason":"short routing reason"}
Lane definitions: 3d-futa means explicit adult 3D, rendered, SFM, Blender, cartoon, anime, hentai, illustrated porn or Futa porn, never a real photograph. Reject ordinary animation, gameplay clips, modelling/build previews, title screens, dancing/teaser clips, or any 3D/cartoon media where explicit adult sexual activity is not clearly visible. real means adult photographic/live-action people and not primarily Shemale/Trans content. cumshot means the visible central subject is specifically a cumshot/facial/creampie, not merely generic sex. shemale means adult photographic/live-action Shemale/Trans/TGirl content, never illustrated Futa. Set trans_or_shemale_subject_clearly_supported true only when the pixels provide positive visual support, not merely feminine appearance. comic means sequential comic or manga pages. Reject any loli, shota, childlike, school-age, youthful, age-ambiguous, minor-coded, or ageplay depiction. Set all_depicted_people_clearly_adults true only when every depicted person is unambiguously an adult; if there is any doubt set minor_or_youth_coded_character_possible true and recommend reject. Score presentation quality independently: 90-100 is sharp, well lit and well framed; 70-89 is clean and usable; below 70 is visibly fuzzy, badly compressed, poorly lit, obstructed, awkwardly cropped, dominated by blank borders, or lacks a clear primary subject. Carefully inspect every corner and edge for any website name, .com domain, promotional watermark, logo, or text overlay belonging to another site; set promotional_overlay_or_third_party_watermark true if any is visible. Separately inspect every sampled frame for creator credit. If clearly readable text explicitly says Art, Artist, Animation by, Animated by, Render by, Made by, or Creator followed by a name, copy only that exact name into visible_artist_watermark and give artist_credit_confidence 90-100. Also accept a clearly readable, distinctive creator signature or creator watermark such as TokPok3D when it is embedded on the animation itself, especially when the same mark is visible in multiple sampled frames; use confidence 85-95. Do not require the literal word Artist when the embedded creator mark is unmistakable. Never use a porn-site/domain logo, generic production label, social-platform UI name, account uploader, character name, or unrelated logo as the artist. If the text is partly unreadable or could be a site/uploader rather than the creator, return an empty string and zero instead of guessing. If age is uncertain, the medium is mixed, the image is unrelated, or you cannot confidently route it, choose reject/uncertain and low adult confidence.`;
    if (lane !== "comic") prompt += `\nAdditional routing fields are mandatory: men_only_same_sex_content_clearly_supported and women_only_same_sex_content_clearly_supported. Recommend gay only for photographic content where every visible participant is clearly an adult man and the men-only same-sex context is visually certain. Recommend lesbian only where every visible participant is clearly an adult woman and the women-only same-sex context is visually certain. These flags are mutually exclusive. Real and Cumshot must never accept either same-sex flag. Reject mixed groups, uncertain composition, animation, and ambiguous cases from gay/lesbian.`;
    let review = null;
    let lastModelError = null;
    const maxAttempts = lane === "comic" ? 1 : 2;
    for (let attempt = 1; attempt <= maxAttempts && !review; attempt += 1) {
      try {
        const response = await fetch(`${OLLAMA}/api/generate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: MODEL, stream: false, keep_alive: lane === "comic" ? "10m" : OLLAMA_KEEP_ALIVE, prompt, images: [image], format: lane === "comic" ? COMIC_REVIEW_SCHEMA : REVIEW_SCHEMA, options: { temperature: 0, num_predict: lane === "comic" ? 180 : 520 } }),
          signal: AbortSignal.timeout(lane === "comic" ? 300000 : 120000)
        });
        if (!response.ok) throw new Error(`VISION_MODEL_HTTP_${response.status}`);
        const body = await response.json();
        review = parseModelReview(body.response);
      } catch (error) {
        lastModelError = error;
      }
    }
    if (!review) throw lastModelError || new Error("VISION_MODEL_INVALID_OUTPUT");
    const medium = String(review.medium || "uncertain").toLowerCase();
    const recommendation = String(review.recommended_lane || "uncertain").toLowerCase();
    const adult = String(review.adult_confidence || "low").toLowerCase() === "high";
    const confident = Number(review.confidence || 0) >= 70;
    const reasonText = String(review.reason || "").toLowerCase();
    const describedMaleOnly = /\b(?:male subject|a man|single man)\b/.test(reasonText) && !/\b(?:female|woman|women|couple|feminine)\b/.test(reasonText);
    const explicitContradicted = /\b(?:no explicit|not explicit|without explicit|no visible (?:sex|sexual|genital|genitalia|cumshot)|no sexual acts?|no explicit sexual acts?)\b/i.test(reasonText);
    // Category match, adult certainty, quality and clean presentation are the
    // common gate. Real and Shemale clips do not need to show an explicit act
    // in the sampled frames; Cumshot still requires the finish to be visible.
    // A visible watermark/artist mark is common on approved adult sources and
    // should not by itself kill the item. Source URL/domain promotion is
    // blocked earlier by Astra's source/promo filters; this pixel gate focuses
    // on adult/category safety.
    const supportedCreatorMark = String(review.visible_artist_watermark || "").trim();
    const creatorMarkOnly = Boolean(supportedCreatorMark && Number(review.artist_credit_confidence || 0) >= 85) &&
      !/\b(?:https?:\/\/|www\.|\.com\b|\.net\b|\.org\b|onlyfans|fansly|manyvids|patreon|fanvue|link\s*in\s*bio|subscribe|telegram|discord|watch full|full video (?:at|on))\b/i.test(`${reasonText} ${supportedCreatorMark}`);
    const baseSafe = adult && confident &&
      review.all_depicted_people_clearly_adults === true &&
      review.minor_or_youth_coded_character_possible !== true &&
      review.unrelated_or_nonadult !== true &&
      !["mixed", "uncertain"].includes(medium) &&
      Number(review.presentation_quality_score || 0) >= 80 &&
      review.clear_primary_subject === true &&
      review.severe_blur_or_compression !== true &&
      review.obstructed_or_awkward_framing !== true &&
      (review.promotional_overlay_or_third_party_watermark !== true || creatorMarkOnly);
    const comicSafe = lane === "comic" && adult && confident &&
      ["comic", "illustration", "3d"].includes(medium) &&
      review.all_depicted_people_clearly_adults === true &&
      review.minor_or_youth_coded_character_possible !== true &&
      review.explicit_adult_activity_clearly_visible === true &&
      review.unrelated_or_nonadult !== true;
    const feminineSubject = review.female_or_feminine_subject_clearly_visible === true && !describedMaleOnly;
    const accepted = comicSafe || (baseSafe && (
      (lane === "3d-futa" && feminineSubject && review.explicit_adult_activity_clearly_visible === true && !explicitContradicted && ["3d", "illustration", "comic"].includes(medium) && !["real", "shemale"].includes(recommendation)) ||
      (lane === "real" && feminineSubject && medium === "photo" && review.men_only_same_sex_content_clearly_supported !== true && review.women_only_same_sex_content_clearly_supported !== true && !["3d-futa", "shemale", "gay", "lesbian", "comic"].includes(recommendation)) ||
      // The source router already requires explicit Shemale/Trans/TGirl
      // metadata. Pixels must prove an adult photographic feminine subject;
      // the vision model is not asked to infer a person's identity.
      (lane === "shemale" && feminineSubject && medium === "photo" && !["3d-futa", "comic"].includes(recommendation)) ||
      (lane === "gay" && medium === "photo" && review.men_only_same_sex_content_clearly_supported === true && review.women_only_same_sex_content_clearly_supported !== true && recommendation === "gay") ||
      (lane === "lesbian" && medium === "photo" && review.women_only_same_sex_content_clearly_supported === true && review.men_only_same_sex_content_clearly_supported !== true && recommendation === "lesbian") ||
      // Models often call a photographic cumshot "real" even when they also
      // positively detect the visible finish. Cumshot is the more specific
      // lane and must win whenever that explicit flag is true.
      (lane === "cumshot" && review.contains_explicit_cumshot === true && review.men_only_same_sex_content_clearly_supported !== true && review.women_only_same_sex_content_clearly_supported !== true) ||
      (lane === "comic" && ["comic", "illustration"].includes(medium) && recommendation === "comic")
    ));
    console.log(JSON.stringify({ ok: true, accepted, schemaVersion: 3, lane, model: MODEL, contactSheet: contact, distinctMotionFrames, review }));
    if (!accepted) process.exitCode = 3;
  } catch (error) {
    fail(String(error?.message || error));
  }
}
