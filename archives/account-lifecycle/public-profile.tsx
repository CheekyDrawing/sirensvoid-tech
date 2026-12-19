import { SvTierBadge } from "@/components/VerifiedBadge";
import { expNameGlowStyle, expTitleStyle, EXP_ANIMATION_CSS } from '@/lib/expCosmeticStyles';
import { expLayoutStyle } from '@/lib/expCosmeticStyles';
import ChatAppHomeBar from "@/components/ChatAppHomeBar";
import CaptionedVideo from "@/components/media/CaptionedVideo";
import ProfileActionsClient from "@/components/ProfileActionsClient";
import { isCreatorProActive } from "@/lib/creatorProAccess";
/* ============================================================
  PUBLIC USER PROFILE PAGE
  Route: /u/[handle]
============================================================ */

import Link from "next/link";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { creatorHubLinksToPublic, profileSocialLinksToPublic } from "@/lib/profileSocialLinks";
import { validateSessionToken } from "@/lib/session";
import { activeVoidTitleForProfile } from "@/lib/voidTitles";
import { activeExpCosmeticsFromProfile } from "@/lib/expCosmetics";
import { createUserNotification } from "@/lib/notify";


/* SV_BADGE_HELPERS_BEGIN */
function svTierToBadgePath(tierId: number | null | undefined) {
  // Vault access flag

  const CREATOR = Number(process.env.SV_CREATOR_TIER_ID || process.env.NEXT_PUBLIC_SV_CREATOR_TIER_ID || 135141);
  const PRO = Number(process.env.SV_PRO_TIER_ID || process.env.NEXT_PUBLIC_SV_PRO_TIER_ID || 135142);
  const ELITE = Number(process.env.SV_ELITE_TIER_ID || process.env.NEXT_PUBLIC_SV_ELITE_TIER_ID || 135144);
  const PARTNER = Number(process.env.SV_PARTNER_TIER_ID || process.env.NEXT_PUBLIC_SV_PARTNER_TIER_ID || 135309);

  if (!tierId) return null;
  if (tierId === PARTNER) return "/badges/pro.png";
  if (tierId === ELITE) return "/badges/pro.png";
  if (tierId === PRO) return "/badges/pro.png";
  if (tierId === CREATOR) return null;
  return null;
}

function svIsDigits(x: string): boolean {
  if (!x) return false;
  for (let i = 0; i < x.length; i++) {
    const c = x.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function svParseUntilMs(v: any): number {
  if (!v) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v instanceof Date) return v.getTime();

  const raw = String(v).trim();
  if (!raw) return 0;

  // epoch ms as string
  if (svIsDigits(raw)) {
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : 0;
  }

  // sqlite-like "YYYY-MM-DD HH:MM:SS" -> treat as UTC
  const iso = (raw.includes(" ") && !raw.includes("T")) ? (raw.replace(" ", "T") + "Z") : raw;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function svBadgeUrlFromProfile(p: any): string | null {
  return isCreatorProActive(p) ? "/badges/pro.png" : null;
}
/* SV_BADGE_HELPERS_END */

const SV_BADGE_ASSET_VERSION = "20260528b";
const PROFILE_POST_MAX_LIVE_MS = 49 * 60 * 60 * 1000;
const PROFILE_FREE_POST_MAX_LIVE_MS = 25 * 60 * 60 * 1000;

function svBadgeAssetUrl(src: string | null | undefined) {
  const raw = String(src || "").trim();
  if (!raw) return "";
  return raw.includes("?") ? `${raw}&v=${SV_BADGE_ASSET_VERSION}` : `${raw}?v=${SV_BADGE_ASSET_VERSION}`;
}

async function svTopExpRank(profileId: string): Promise<number> {
  if (!profileId) return 0;

  const rows = await prisma.profile.findMany({
    where: {
      isBanned: false,
      isShadowbanned: false,
      handle: { notIn: ["sirens", "voidfeeder", "sirensai"], mode: "insensitive" },
    } as any,
    select: { id: true } as any,
    orderBy: [
      { voidExp: "desc" as const },
      { followers: "desc" as const },
      { createdAt: "asc" as const },
    ] as any,
    take: 10,
  }).catch(() => []);

  const index = (rows || []).findIndex((row: any) => String(row?.id || "") === String(profileId));
  return index >= 0 ? index + 1 : 0;
}


function svCreatorActiveProfile(p: any): boolean {
  return isCreatorProActive(p);
}


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ handle: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

type SubTier = { name: string; price: number };

function safeJson<T>(s: any, fallback: T): T {
  try {
    const v = JSON.parse(String(s ?? ""));
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function fixUrl(u?: string | null) {
  const s = String(u || "").trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  if (s.startsWith("/")) return s;
  return "/" + s;
}

function mediaIdFromUrl(raw: any) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s, "https://sirensvoid.local");
    if (u.pathname === "/api/media/file") return String(u.searchParams.get("id") || "").trim();
  } catch {}
  return "";
}

async function svSeasonTopExpRank(profileId: string): Promise<number> {
  if (!profileId) return 0;

  const rows = await prisma.profile.findMany({
    where: {
      isBanned: false,
      isShadowbanned: false,
      handle: { notIn: ["sirens", "voidfeeder", "sirensai"], mode: "insensitive" },
    } as any,
    select: { id: true } as any,
    orderBy: [
      { voidSeasonExp: "desc" as const },
      { voidExp: "desc" as const },
      { followers: "desc" as const },
      { createdAt: "asc" as const },
    ] as any,
    take: 10,
  }).catch(() => []);

  const index = (rows || []).findIndex((row: any) => String(row?.id || "") === String(profileId));
  return index >= 0 ? index + 1 : 0;
}

async function svTypedExpForProfile(profileId: string) {
  if (!profileId) return {};
  const rows: any[] = await (prisma as any).$queryRaw`
    SELECT COALESCE("creatorExp", 0) AS "creatorExp", COALESCE("socialExp", 0) AS "socialExp", COALESCE("groupExp", 0) AS "groupExp"
    FROM "Profile"
    WHERE "id" = ${profileId}
    LIMIT 1
  `.catch(() => []);
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return {};
  return {
    creatorExp: Number(row.creatorExp || 0),
    socialExp: Number(row.socialExp || 0),
    groupExp: Number(row.groupExp || 0),
  };
}

function svVoidTitleClass(title: any): string {
  const rarity = String(title?.rarity || "").toLowerCase();
  const effect = String(title?.effect || "").toLowerCase();
  return `svVoidTitle svVoidTitle--${rarity || "common"} ${effect === "voidpulse" ? "svVoidTitle--pulse" : ""} ${effect === "greenpulse" ? "svVoidTitle--greenpulse" : ""}`;
}


function svCosmeticProfileState(profile: any) {
  const active = activeExpCosmeticsFromProfile(profile);
  const colourStudio = active?.colourStudio || null;
  const nameGlow = active?.nameGlow || null;
  const profileBackground = active?.profileBackground || null;
  const avatarFrame = active?.avatarFrame || null;
  const bannerOverlay = active?.bannerOverlay || null;
  const buttonStyle = active?.buttonStyle || null;
  const titleEffect = active?.voidTitleEffect || null;
  const layoutSkin = active?.layoutSkin || null;
  const gifAvatar = active?.gifAvatar || null;
  const gifBanner = active?.gifBanner || null;
  const profileMusic = active?.profileMusic || null;
  const profileTrailer = active?.profileTrailer || null;
  const voidBarSkin = active?.voidBarSkin || null;
  const accent = svCleanHex(colourStudio?.color || nameGlow?.color || profileBackground?.color, "#ec4899");
  return { accent, colourStudio, nameGlow, profileBackground, avatarFrame, bannerOverlay, buttonStyle, titleEffect, layoutSkin, gifAvatar, gifBanner, profileMusic, profileTrailer, voidBarSkin };
}


function searchValue(sp: Record<string, string | string[] | undefined>, key: string) {
  const value = sp?.[key];
  return Array.isArray(value) ? value[0] : value;
}

function appModeFromSearch(sp: Record<string, string | string[] | undefined> | null | undefined) {
  const app = searchValue(sp || {}, "app");
  const svApp = searchValue(sp || {}, "sv_app");
  const source = searchValue(sp || {}, "source");
  const platform = searchValue(sp || {}, "platform");
  return ["sv", "app", "chat"].includes(String(app || "").toLowerCase())
    || ["sv", "app", "chat"].includes(String(svApp || "").toLowerCase())
    || ["app", "profile"].includes(String(source || "").toLowerCase())
    || ["ios", "android"].includes(String(platform || "").toLowerCase());
}

function mediaPosterFromUrl(raw: any) {
  const id = mediaIdFromUrl(raw);
  return id ? `/api/media/file?id=${encodeURIComponent(id)}&poster=1` : "";
}

function usableProfileMediaUrl(raw: any) {
  return fixUrl(raw);
}

function profileMediaRecordHasUrl(raw: any) {
  const data = safeMediaJson(raw?.dataJson);
  const candidates = [
    data?.playbackUrl,
    raw?.url,
    data?.posterUrl,
    data?.thumbUrl,
  ].map(fixUrl).filter(Boolean);
  return candidates.length > 0;
}

function profileMediaKey(raw: any) {
  const data = safeMediaJson(raw?.dataJson);
  const candidates = [
    data?.playbackUrl,
    raw?.url,
    data?.cdnUrl,
    data?.originalUrl,
    data?.publicUrl,
    data?.signedUrl,
    data?.posterUrl,
    data?.thumbUrl,
  ].map(fixUrl).filter(Boolean);

  for (const candidate of candidates) {
    const id = mediaIdFromUrl(candidate);
    if (id) return `media:${id.toLowerCase()}`;
    try {
      const url = new URL(candidate, "https://sirensvoid.local");
      url.searchParams.delete("poster");
      return `${url.pathname}${url.search}`.toLowerCase();
    } catch {
      return String(candidate || "").toLowerCase();
    }
  }

  return "";
}

function dedupeProfilePosts(rows: any[]) {
  const seen = new Set<string>();
  const out: any[] = [];

  for (const row of rows || []) {
    const media = Array.isArray(row?.media) ? row.media : [];
    const key = media.map(profileMediaKey).find(Boolean) || `post:${String(row?.id || "")}`;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(row);
  }

  return out;
}

function safeMediaJson(raw: any) {
  if (!raw) return {} as any;
  if (typeof raw === "object") return raw as any;
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function profileMediaItem(raw: any) {
  const data = safeMediaJson(raw?.dataJson);
  const playbackUrl = fixUrl(data?.playbackUrl || raw?.url || data?.cdnUrl || data?.originalUrl);
  let posterUrl = fixUrl(data?.posterUrl || data?.thumbUrl || "");
  const fallbackUrl = fixUrl(raw?.url || data?.playbackUrl || data?.cdnUrl || data?.originalUrl || "");
  const url = playbackUrl || fallbackUrl;
  const mime = String(raw?.mime || data?.mime || "").toLowerCase();
  const urlLower = String(url || fallbackUrl || posterUrl || "").toLowerCase();
  const looksLikeImg = /\.(jpg|jpeg|png|webp|gif|avif)(?:$|[?&#])/i.test(urlLower);
  const looksLikeVid = /\.(mp4|webm|mov|m4v|ogg)(?:$|[?&#])/i.test(urlLower);
  const isVid = mime.startsWith("video/") || ((!mime || mime === "application/octet-stream") && looksLikeVid);
  const isImg = mime.startsWith("image/") || ((!mime || mime === "application/octet-stream") && looksLikeImg);
  if (isVid && !posterUrl) posterUrl = mediaPosterFromUrl(url || fallbackUrl);
  return { id: String(raw?.id || ""), url, posterUrl, mime, isVid, isImg };
}

function coerceInt(n: any) {
  const x = Math.floor(Number(n));
  return Number.isFinite(x) ? x : 0;
}

function fmtGBPFromPence(pence: number) {
  const v = Math.max(0, Math.floor(Number(pence || 0)));
  return "Â£" + (v / 100).toFixed(2);
}

function svVoidStatusText(v: any) {
  const s = String(v || "ACTIVE").toUpperCase();
  if (s === "FADING") return "Fading";
  if (s === "DORMANT") return "Dormant";
  if (s === "RECLAIMED") return "Reclaimed";
  return "Active";
}

function pickSubTiers(m: any): SubTier[] {
  if (Array.isArray(m?.subTiers)) {
    const out = m.subTiers
      .map((t: any) => ({
        name: String(t?.name || "MONTHLY").slice(0, 20),
        price: coerceInt(t?.price),
      }))
      .filter((t: any) => t.name && t.price > 0);
    if (out.length) return out;
  }

  const single =
    coerceInt(m?.subscriptionPrice) ||
    coerceInt(m?.subPrice) ||
    coerceInt(m?.monthlyPrice) ||
    coerceInt(m?.price);

  if (single > 0) return [{ name: "MONTHLY", price: single }];
  return [];
}

function Badge({ text }: { text: string }) {
  return (
    <span
      style={{
        fontWeight: 950,
        fontSize: 12,
        padding: "4px 8px",
        borderRadius: 999,
        border: "1px solid rgba(255,255,255,0.14)",
        background: "rgba(0,0,0,0.35)",
        backdropFilter: "blur(10px)",
        letterSpacing: 0.3,
      }}
    >
      {text}
    </span>
  );
}

function Stat({ label, value }: { label: string; value: any }) {
  return (
    <div
      style={{
        border: "1px solid rgba(255,255,255,0.10)",
        background: "rgba(0,0,0,0.30)",
        borderRadius: 16,
        padding: "10px 12px",
        minWidth: 120,
        backdropFilter: "blur(10px)",
      }}
    >
      <div style={{ opacity: 0.7, fontSize: 12, fontWeight: 900 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 1050, marginTop: 2 }}>{String(value ?? 0)}</div>
    </div>
  );
}

function pill(active: boolean) {
  return {
    textDecoration: "none",
    color: "rgba(255,255,255,0.92)",
    fontWeight: 950,
    fontSize: 13,
    padding: "10px 12px",
    borderRadius: 999,
    border: active ? "1px solid rgba(168,85,247,0.55)" : "1px solid rgba(255,255,255,0.10)",
    background: active
      ? "linear-gradient(180deg, rgba(168,85,247,0.22), rgba(0,0,0,0.25))"
      : "rgba(0,0,0,0.25)",
    backdropFilter: "blur(10px)",
  } as any;
}

function btnBase() {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    verticalAlign: "middle",
    appearance: "none",
    height: 44,
    minHeight: 44,
    minWidth: 116,
    maxWidth: "100%",
    borderRadius: 12,
    padding: "0 16px",
    fontSize: 12,
    fontFamily: "inherit",
    lineHeight: 1.1,
    fontWeight: 900,
    letterSpacing: 0,
    border: "1px solid rgba(255,255,255,0.12)",
    background: "rgba(0,0,0,0.25)",
    color: "rgba(255,255,255,0.92)",
    cursor: "pointer",
    textAlign: "center",
    textDecoration: "none",
    whiteSpace: "nowrap",
    margin: 0,
  } as any;
}

function btnGhost() {
  return {
    ...btnBase(),
    background: "rgba(0,0,0,0.30)",
  } as any;
}

function btnPrimary() {
  return {
    ...btnBase(),
    border: "1px solid rgba(168,85,247,0.55)",
    background: "linear-gradient(135deg, rgba(168,85,247,0.75), rgba(236,72,153,0.55))",
    color: "white",
    boxShadow: "0 12px 35px rgba(168,85,247,0.25)",
  } as any;
}

function btnDisabled() {
  return {
    ...btnBase(),
    opacity: 0.45,
    cursor: "not-allowed",
  } as any;
}

function btnCompact() {
  return {
    ...btnGhost(),
    height: 36,
    minHeight: 36,
    minWidth: 82,
    borderRadius: 999,
    padding: "0 13px",
    fontSize: 12,
    lineHeight: "12px",
    fontWeight: 950,
  } as any;
}

function cleanProfileText(v: any, limit = 180) {
  const s = String(v || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > limit ? s.slice(0, limit).trimEnd() + "..." : s;
}

function storyPayload(v: any) {
  const raw = safeJson<any>(v || "{}", {});
  return {
    title: cleanProfileText(raw?.title || "Story drop", 72),
    body: cleanProfileText(raw?.body || "", 150),
    hashtags: Array.isArray(raw?.hashtags)
      ? raw.hashtags.map((x: any) => cleanTag(x)).filter(Boolean).slice(0, 8)
      : [],
  };
}

function cleanTag(v: any) {
  return String(v || "")
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9_ -]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 32);
}

function inlineTags(text: any) {
  const out = new Set<string>();
  const re = /(^|\s)#([a-zA-Z0-9_]{2,32})/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(text || ""))) !== null) {
    const tag = cleanTag(match[2]);
    if (tag) out.add(tag);
  }
  return Array.from(out);
}

function tagsFromPost(p: any) {
  const out = new Set<string>();
  for (const tag of safeJson<string[]>((p as any)?.secretTags || "[]", [])) {
    const clean = cleanTag(tag);
    if (clean) out.add(clean);
  }
  for (const tag of inlineTags((p as any)?.content)) out.add(tag);
  if (String((p as any)?.visibility || "").toUpperCase() === "STORY") {
    const payload = storyPayload((p as any)?.content);
    for (const tag of payload.hashtags) out.add(tag);
  }
  return Array.from(out).filter((tag) => tag.length >= 3).slice(0, 12);
}

function destinationBadgeForPost(p: any) {
  const tags = new Set(tagsFromPost(p));
  const media = Array.isArray(p?.media) ? p.media : [];
  const hasAudio = media.some((m: any) => String(m?.mime || "").toLowerCase().startsWith("audio/"));
  const hasVideo = media.some((m: any) => String(m?.mime || "").toLowerCase().startsWith("video/"));

  if (
    tags.has("destination_audio_porn") ||
    tags.has("audioporn") ||
    tags.has("audio-porn") ||
    tags.has("voice") ||
    tags.has("bot_local_gif_maker_audio") ||
    (hasAudio && !hasVideo)
  ) {
    return { kind: "audio", label: "Audio Porn" };
  }

  if (
    tags.has("destination_void") ||
    tags.has("voiddrop") ||
    tags.has("local_gif") ||
    tags.has("bot_local_gif_maker")
  ) {
    return { kind: "void", label: "Void" };
  }

  if (tags.has("destination_vault") || tags.has("sirensvault") || tags.has("vaultfeed")) {
    return { kind: "vault", label: "Sirens Vault" };
  }

  return null;
}

function destinationBadgeStyle(kind: string) {
  const base = {
    fontWeight: 1050,
    fontSize: 11,
    letterSpacing: 0.3,
    padding: "4px 8px",
    borderRadius: 999,
    textTransform: "uppercase",
    backdropFilter: "blur(12px)",
  } as any;
  if (kind === "vault") {
    return {
      ...base,
      color: "rgba(207,250,254,0.98)",
      border: "1px solid rgba(34,211,238,0.42)",
      background: "linear-gradient(135deg, rgba(8,47,73,0.78), rgba(88,28,135,0.56))",
      boxShadow: "0 0 18px rgba(34,211,238,0.28)",
    };
  }
  if (kind === "audio") {
    return {
      ...base,
      color: "rgba(255,228,230,0.98)",
      border: "1px solid rgba(251,113,133,0.44)",
      background: "linear-gradient(135deg, rgba(136,19,55,0.78), rgba(124,45,18,0.52))",
      boxShadow: "0 0 18px rgba(244,63,94,0.26)",
    };
  }
  return {
    ...base,
    color: "rgba(250,232,255,0.98)",
    border: "1px solid rgba(217,70,239,0.44)",
    background: "linear-gradient(135deg, rgba(112,26,117,0.78), rgba(8,47,73,0.56))",
    boxShadow: "0 0 18px rgba(217,70,239,0.28)",
  };
}

function platformLabel(v: any) {
  const s = String(v || "").replace(/[_-]+/g, " ").trim();
  if (!s) return "Link";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function timeAgo(v: any) {
  const t = v ? new Date(v).getTime() : 0;
  if (!t || Number.isNaN(t)) return "";
  const diff = Math.max(1, Math.floor((Date.now() - t) / 1000));
  if (diff < 60) return "just now";
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function LockCard({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div
      style={{
        border: "1px solid rgba(255,255,255,0.10)",
        background: "rgba(0,0,0,0.30)",
        borderRadius: 18,
        padding: 16,
        backdropFilter: "blur(10px)",
      }}
    >
      <div style={{ fontWeight: 1050, letterSpacing: 0.2 }}>{title}</div>
      <div style={{ opacity: 0.75, marginTop: 6, lineHeight: 1.35 }}>{subtitle}</div>
</div>
  );
}

function formatUsd(value: number) {
  const amount = Number(value || 0);
  if (!(amount > 0)) return "";
  return `$${amount.toFixed(2)}`;
}

function vaultCtaLabel(opts: { isSubbed: boolean; canSell: boolean; priceUsd: number }) {
  if (opts.isSubbed) return "Open Vault";
  if (opts.canSell) {
    const price = formatUsd(opts.priceUsd);
    return price ? `Subscribe to Vault - ${price}` : "Subscribe to Vault - Free";
  }
  return "View Vault";
}

function vaultCtaHint(opts: { isSubbed: boolean; canSell: boolean; priceUsd: number; handle: string }) {
  if (opts.isSubbed) return `Your access to @${opts.handle} is already live.`;
  if (opts.canSell) {
    const price = formatUsd(opts.priceUsd);
    return price
      ? `Buy @${opts.handle}'s vault on Patreon for ${price}. The creator keeps the Patreon money; SirensVoid verifies access here.`
      : `@${opts.handle}'s vault is free. Open it here and SirensVoid will verify access when needed.`;
  }
  return "Open the vault page to see pricing and access options.";
}

function vaultAmountLine(summary: { total: number; images: number; videos: number; links: number; usedBytes: number }) {
  if (!summary.total) return "No live vault drops yet.";
  const parts = [
    `${summary.total.toLocaleString("en-GB")} ${summary.total === 1 ? "vault drop" : "vault drops"}`,
    `${summary.videos.toLocaleString("en-GB")} video`,
    `${summary.images.toLocaleString("en-GB")} image`,
  ];
  if (summary.links) parts.push(`${summary.links.toLocaleString("en-GB")} links`);
  return parts.join(" - ");
}

function PostCard({ p, locked }: { p: any; locked: boolean }) {
  const contentKind = profilePostKind(p);
  const displayText = profilePostText(p);
  const mediaItems = Array.isArray(p?.media) ? p.media.map(profileMediaItem).filter((m: any) => m.url || m.posterUrl).slice(0, 6) : [];
  const first = mediaItems[0] || null;
  const gridColumns = mediaItems.length > 1 ? "repeat(2, minmax(0, 1fr))" : "1fr";
  const destinationBadge = destinationBadgeForPost(p);
  return (
    <div
      style={{
        position: "relative",
        border: "1px solid rgba(255,255,255,0.10)",
        background: "rgba(0,0,0,0.28)",
        borderRadius: 18,
        overflow: "hidden",
        backdropFilter: "blur(10px)",
      }}
    >
      <div style={{ aspectRatio: mediaItems.length ? "16/10" : undefined, minHeight: mediaItems.length ? undefined : 170, background: "linear-gradient(135deg, rgba(34,211,238,0.08), rgba(168,85,247,0.12))", position: "relative" }}>
        {mediaItems.length ? (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "grid",
              gridTemplateColumns: gridColumns,
              gap: mediaItems.length > 1 ? 2 : 0,
            }}
          >
            {mediaItems.map((item: any, index: number) => {
              const showVideo = item.isVid && index === 0 && !locked;
              const showPoster = item.posterUrl || (item.isImg ? item.url : "");
              return (
                <div key={item.id || `${item.url}-${index}`} style={{ position: "relative", minWidth: 0, minHeight: 0, overflow: "hidden", background: "rgba(255,255,255,0.035)" }}>
                  {showVideo ? (
                    <CaptionedVideo
                      preload="metadata"
                      src={item.url}
                      poster={item.posterUrl || undefined}
                      muted
                      playsInline
                      controls
                      showCaptionToggle
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                      }}
                    />
                  ) : showPoster ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      loading="lazy"
                      decoding="async"
                      src={showPoster}
                      alt=""
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        filter: locked ? "blur(10px) brightness(0.75)" : "none",
                        transform: locked ? "scale(1.06)" : "none",
                      }}
                    />
                  ) : item.mime?.startsWith("audio/") || contentKind === "audio" ? (
                    <div style={{ padding: 16, display: "grid", gap: 16 }}><strong>Audio post</strong>{!locked ? <audio controls preload="none" src={item.url} style={{ width: "100%" }} /> : <span>Subscriber audio</span>}</div>
                  ) : (
                    <div style={{ padding: 18, opacity: 0.7 }}>Media preview unavailable</div>
                  )}
                  {item.isVid && !showVideo ? (
                    <span
                      style={{
                        position: "absolute",
                        right: 8,
                        bottom: 8,
                        padding: "3px 7px",
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 1000,
                        background: "rgba(0,0,0,0.62)",
                        border: "1px solid rgba(255,255,255,0.14)",
                      }}
                    >
                      Video
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ padding: 20, display: "grid", gap: 12 }}>
            <span style={{ color: "#67e8f9", fontSize: 11, fontWeight: 900, letterSpacing: 1.4, textTransform: "uppercase" }}>{contentKind === "stories" ? "Story" : "Post"}</span>
            <strong style={{ fontSize: 19, lineHeight: 1.35 }}>{locked ? "Subscriber post" : displayText.title}</strong>
            {!locked && displayText.body && displayText.body !== displayText.title ? <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "rgba(255,255,255,.65)" }}>{displayText.body}</p> : null}
            {contentKind === "stories" && !locked ? <Link href={`/stories/${encodeURIComponent(String(p.id))}`} style={{ color: "#c4b5fd", fontSize: 13, fontWeight: 800 }}>Read story â†’</Link> : null}
          </div>
        )}

        {mediaItems.length > 1 ? (
          <span
            style={{
              position: "absolute",
              right: 10,
              top: 10,
              padding: "3px 8px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 1050,
              border: "1px solid rgba(255,255,255,0.14)",
              background: "rgba(0,0,0,0.55)",
              backdropFilter: "blur(10px)",
            }}
          >
            {mediaItems.length} media
          </span>
        ) : null}

        {destinationBadge ? (
          <div style={{ position: "absolute", left: 10, top: 10, display: "flex", gap: 8, maxWidth: "calc(100% - 92px)", flexWrap: "wrap" }}>
            <span style={destinationBadgeStyle(destinationBadge.kind)}>{destinationBadge.label}</span>
          </div>
        ) : null}

        {locked && first ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "grid",
              placeItems: "center",
              background: "linear-gradient(to top, rgba(0,0,0,0.70), rgba(0,0,0,0.20))",
            }}
          >
            <div
              data-sv-profile-right="1"
              style={{
                border: "1px solid rgba(168,85,247,0.35)",
                background: "rgba(0,0,0,0.55)",
                borderRadius: 16,
                padding: "10px 12px",
                textAlign: "center",
                backdropFilter: "blur(12px)",
                maxWidth: 240,
              }}
            >
              <div style={{ fontWeight: 1050 }}>Locked</div>
              <div style={{ opacity: 0.8, fontSize: 12, marginTop: 4 }}>Unlock vault access.</div>
            </div>
          </div>
        ) : null}
      </div>

      {mediaItems.length && !locked ? <div style={{ padding: "14px 14px 0", fontWeight: 800, fontSize: 14, lineHeight: 1.45 }}>{displayText.title}</div> : null}
      <div style={{ padding: 12, display: "flex", justifyContent: "space-between", gap: 10 }}>
        <div style={{ opacity: 0.75, fontSize: 12 }}>
          {p?.createdAt ? new Date(p.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""}
        </div>
        <div style={{ display: "flex", gap: 10, opacity: 0.85, fontSize: 12, fontWeight: 900 }}>
          <span>â™¥ {Number(p?._count?.likes || 0)}</span>
          <span>ðŸ’¬ {Number(p?._count?.comments || 0)}</span>
        </div>
      </div>
    </div>
  );
}

// Robust: accept active sub record from Subscription OR VaultSubscription
async function hasActiveSubscription(viewerProfileId: string, creatorProfileId: string) {
  const p: any = prisma as any;
  const now = new Date();

  try {
    const sub = await p.subscription?.findFirst?.({
      where: {
        subscriberProfileId: viewerProfileId,
        creatorProfileId,
        status: "ACTIVE",
        OR: [{ expiresAt: { gt: now } }],
      },
      select: { id: true },
    });
    if (sub?.id) return true;
  } catch {}

  try {
    const sub = await p.vaultSubscription?.findFirst?.({
      where: {
        viewerProfileId: viewerProfileId,
        creatorProfileId,
        status: "ACTIVE",
        OR: [{ expiresAt: { gt: now } }],
      },
      select: { id: true },
    });
    if (sub?.id) return true;
  } catch {}

  return false;
}

// ---- Creator badge â†’ icon (SubscribeStar tier IDs) ----
const TIER_CREATOR = 135141;
const TIER_PRO     = 135142;
const TIER_ELITE   = 135144;
const TIER_PARTNER = 135309;

function tierToPath(tierId: number | null | undefined) {
  if (!tierId) return null;
  if (tierId === TIER_PARTNER) return "/badges/pro.png";
  if (tierId === TIER_ELITE) return "/badges/pro.png";
  if (tierId === TIER_PRO) return "/badges/pro.png";
  if (tierId === TIER_CREATOR) return null;
  return null;
}

function badgeUrlForProfile(p: any): string | null {
  return isCreatorProActive(p) ? "/badges/pro.png" : null;
}

export default async function UserProfilePage({
 params, searchParams }: PageProps) {
  let svBadgeUrl: string | null = null;

  const { handle } = await params;
  const sp = (await searchParams) || {};
  const tabRaw = String(searchValue(sp, "tab") || "posts").toLowerCase();
  const appMode = appModeFromSearch(sp);
  const tab = tabRaw === "subscribers" ? "subscribers" : "posts";
  const contentFilter = ["media", "stories", "audio", "all"].includes(String(searchValue(sp, "content"))) ? String(searchValue(sp, "content")) : "all";

  const h = String(handle || "").trim().toLowerCase();
  if (!h) {
return (
      <main data-sv-mobile-profile="1" style={{ position: "relative", minHeight: "100vh", background: "#050507", color: "white", padding: 24, paddingBottom: appMode ? 122 : 24 }}>



        Missing handle
        {appMode ? <ChatAppHomeBar active="explore" /> : null}
      </main>
    );
  }

  const profile = await prisma.profile.findFirst({


    where: { handle: h, isBanned: false, isShadowbanned: false, OR: [{state:null},{state:{not:'DEACTIVATED'}}] } as any,
    select: {

    creatorBadgeTierId: true,

    creatorBadgeUntil: true,
    creatorProStatus: true,
    creatorProUntil: true,

      id: true,
      userId: true,
      handle: true,
      displayName: true,
      bio: true,
      avatarUrl: true,
      bannerUrl: true,
      followers: true,
      following: true,
      allowDMs: true,
      verified: true,
      isCreator: true,
      voidExp: true,
      voidSeasonExp: true,
      voidLevel: true,
      voidRank: true,
      voidBadges: true,
      voidStreak: true,
      voidBestStreak: true,
      voidStatus: true,
      socialLinks: true,
      monetization: true,
    } as any,
  });

  // Vault access flag
  let hasVaultAccess = false;
  if (profile) {
    hasVaultAccess = Boolean(profile.vaultAccess || profile.creatorProActive);
  }

// Vault access flag


// Vault access flag



svBadgeUrl = svBadgeUrlFromProfile(profile as any);

const prof = profile as any;
const voidExp = Math.max(0, Number((prof as any)?.voidExp || 0));
const voidLevel = Math.max(1, Number((prof as any)?.voidLevel || 1));
const voidRank = String((prof as any)?.voidRank || "Void Spawn");
const voidBadges = safeJson<string[]>((prof as any)?.voidBadges || "[]", []).filter(Boolean).slice(0, 4);
const voidStatusText = svVoidStatusText((prof as any)?.voidStatus || "ACTIVE");
const profileIdForStats = profile?.id ? String((profile as any).id) : "";
const [topExpRank, seasonTopExpRank, typedExpStats] = profileIdForStats
  ? await Promise.all([
      svTopExpRank(profileIdForStats),
      svSeasonTopExpRank(profileIdForStats),
      svTypedExpForProfile(profileIdForStats),
    ])
  : [0, 0, {} as any];
const profForTitles = profileIdForStats ? { ...prof, ...(typedExpStats as any) } : prof;
const activeVoidTitle = activeVoidTitleForProfile(profForTitles, { topExpRank, seasonTopExpRank, trustStoredActive: true });
const isTopExpProfile = topExpRank > 0;
  if (!profile) {
    return (
      <main style={{ minHeight: "100vh", background: "#050507", color: "white", padding: 24, paddingBottom: appMode ? 122 : 24 }}>





      {/* SV_BADGE_OVERLAY_BEGIN */}
      {svBadgeUrl ? (
        <div
          style={{
            position: "absolute",
            top: 18,
            left: 18,
            zIndex: 30,
            width: 56,
            height: 56,
            borderRadius: 16,
            background: "rgba(0,0,0,0.35)",
            border: "1px solid rgba(255,255,255,0.12)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backdropFilter: "blur(10px)",
          }}
        >
          <img loading="lazy" decoding="async" src={svBadgeUrl} alt="badge" style={{ width: 44, height: 44, objectFit: "contain" }} />
        </div>
      ) : null}
      {/* SV_BADGE_OVERLAY_END */}

        This siren never surfaced.
        {appMode ? <ChatAppHomeBar active="explore" /> : null}
      </main>
    );
  }

  // Viewer session
  const cookieStore = await cookies();
  const token = cookieStore.get("session")?.value ?? null;
  const viewerSession: any = await validateSessionToken(token);

  let viewerProfileId: string | null = null;
  let viewerHandle: string | null = null;
  let viewerShowNsfw = false;

  if (viewerSession?.userId) {
    // IMPORTANT: force vp to any to avoid Prisma weird union typing on id
    const vp: any = await prisma.profile.findUnique({
      where: { userId: viewerSession.userId } as any,
      select: { id: true, handle: true, showNsfw: true } as any,
    });

    viewerProfileId = vp?.id ? String(vp.id) : null;
    viewerHandle = vp?.handle ? String(vp.handle) : null;
    viewerShowNsfw = !!vp?.showNsfw;
  }

  const isOwner = !!viewerProfileId && String(viewerProfileId) === String((profile as any).id);
  const canFollow = !isOwner;
  const canSub = Boolean(viewerProfileId) && !isOwner;

  // A profile view is private account activity. Keep it useful without making
  // repeat visits noisy: the notification helper updates the same unread item
  // during the current UTC day, and a fresh day creates a fresh alert.
  if (viewerProfileId && !isOwner) {
    const viewedProfileId = String((profile as any).id);
    const day = new Date().toISOString().slice(0, 10);
    await createUserNotification({
      toProfileId: viewedProfileId,
      fromProfileId: viewerProfileId,
      type: "PROFILE_VIEW",
      title: viewerHandle ? `@${viewerHandle} viewed your profile` : "Someone viewed your profile",
      body: viewerHandle ? `@${viewerHandle} had a look at your profile.` : "Someone had a look at your profile.",
      url: viewerHandle ? `/u/${encodeURIComponent(viewerHandle)}` : "/notifications",
      tag: "sv-profile-view",
      dedupeKey: `${viewedProfileId}:PROFILE_VIEW:${viewerProfileId}:${day}`,
    }).catch(() => null);
  }

  // monetization (SUB TIERS ONLY)
  const monet = safeJson<any>((profile as any).monetization || "{}", {});
  const patreonCreator = monet?.patreonCreator || {};
  const showSubscribeOnProfile =
    typeof patreonCreator.showSubscribeOnProfile === "boolean" ? patreonCreator.showSubscribeOnProfile : true;
  const patreonMembershipUrl = String(patreonCreator.membershipUrl || "").trim();
  const patreonUnlockTierReady = Boolean(
    (Array.isArray(patreonCreator.vaultTierIds) && patreonCreator.vaultTierIds.length > 0) ||
      (Array.isArray(patreonCreator.vaultTierLabels) && patreonCreator.vaultTierLabels.length > 0)
  );



/* SV_CREATOR_HUB_SECTION_BEGIN */
  // viewer 18+ gate cookie (set by /api/age-gate/accept)
  const svCookieStore: any = await (cookies() as any);
  const svViewerNsfwOk = svCookieStore?.get?.("sv_nsfw")?.value === "1";

  // creator hub lives inside monetization JSON
  const svHub2: any = (monet && typeof monet === "object") ? (monet as any).creatorHub : null;
  // compat alias (keep older references working)
  const svHub = svHub2;
  const svHub2LockedHidden = !!(svHub2 && svHub2.public === false);
  const svHubLockedHidden = svHub2LockedHidden;

  const svProfileLinks = profileSocialLinksToPublic((profile as any).socialLinks || "[]", 50);
  const svHubLinks = creatorHubLinksToPublic(svHub?.links || [], 50);
  const svUseProfileLinks = svProfileLinks.length > 0;
  const svAllLinks = svUseProfileLinks ? svProfileLinks : svHubLinks;

  // feature selection only applies to the legacy creatorHub fallback
  const svFeaturedId = svUseProfileLinks ? "" : String(svHub?.featuredId || "");
  const svFeatured = svAllLinks.find((l: any) => String(l?.id) === svFeaturedId) || svAllLinks[0] || null;

  // apply 18+ visibility
  const svHiddenNsfwCount = svAllLinks.filter((l: any) => l?.nsfw).length;
  const svVisibleLinks = svAllLinks.filter((l: any) => !l?.nsfw || svViewerNsfwOk);

  // The old creatorHub public flag only hides the legacy hub fallback, not free profile social links.
  const svLinksPublicHidden = !svUseProfileLinks && svHubLockedHidden;
  const svShowCreatorLinks = !svLinksPublicHidden && (svVisibleLinks.length > 0 || (svHiddenNsfwCount > 0 && !svViewerNsfwOk));

  const svCreatorLinksTitle = String(svUseProfileLinks ? "Links" : (svHub && svHub.title) ? svHub.title : "Links").slice(0, 40);
  const svCreatorLinksTagline = String(svUseProfileLinks ? "" : (svHub && svHub.tagline) ? svHub.tagline : "").slice(0, 90);

  // prevent huge profile pages if someone adds tons of links
  const svDisplayLinks = svVisibleLinks.slice(0, 20);
  const svMoreCount = Math.max(0, svVisibleLinks.length - svDisplayLinks.length);
/* SV_CREATOR_HUB_SECTION_END */

  const subTiers: SubTier[] = pickSubTiers(monet);
  const cheapest = subTiers.slice().sort((a, b) => a.price - b.price)[0] || null;
  const subLabel = cheapest ? `${fmtGBPFromPence(cheapest.price)}/mo` : "";

  const profileId = String((profile as any).id);
  const followStatusPromise = viewerProfileId && !isOwner
    ? prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: viewerProfileId, followingId: profileId } } as any,
        select: { followerId: true } as any,
      }).then(Boolean).catch(() => false)
    : Promise.resolve(false);
  const subscriptionGatePromise = viewerProfileId && !isOwner
    ? hasActiveSubscription(String(viewerProfileId), profileId).catch(() => false)
    : Promise.resolve(false);
  const vaultPlanPromise = prisma.vaultPlan.findFirst({
    where: { profileId } as any,
    select: { status: true, isPublic: true } as any,
  }).catch(() => null);
  const activeSubsPromise = prisma.subscription.count({
    where: { creatorProfileId: profileId, OR: [{ expiresAt: { gt: new Date() } }] } as any,
  }).catch(() => 0);
  const postsPromise = prisma.post.findMany({
    where: {
      profileId,
      state: "ACTIVE",
      expiresAt: { gt: new Date() },
      // Fetch stories separately so a busy story feed cannot crowd media out.
      ...(isOwner ? { visibility: { not: "STORY" } } : { visibility: { in: ["FREE", "SUB"] } }),
    } as any,
    orderBy: { createdAt: "desc" } as any,
    take: 60,
    select: {
      id: true,
      createdAt: true,
      expiresAt: true,
      boostUntil: true,
      visibility: true,
      content: true,
      secretTags: true,
      views: true,
      isNsfw: true,
      _count: { select: { likes: true, comments: true } },
      media: { take: 8, orderBy: { createdAt: "asc" }, select: { id: true, url: true, mime: true, dataJson: true } },
    } as any,
  }).catch(() => [] as any[]);
  const storyRowsPromise = prisma.post.findMany({
    where: {
      profileId,
      state: "ACTIVE",
      visibility: "STORY",
      ...(isOwner || viewerShowNsfw ? {} : { isNsfw: false }),
      expiresAt: { gt: new Date() },
    } as any,
    orderBy: { createdAt: "desc" } as any,
    take: 60,
    select: {
      id: true,
      createdAt: true,
      content: true,
      views: true,
      _count: { select: { likes: true, comments: true } },
    } as any,
  }).catch(() => [] as any[]);
  const publicVaultPlanPromise = prisma.vaultPlan.findFirst({
    where: { profileId, status: "ACTIVE", isPublic: true } as any,
    select: { priceSC: true, monthlyPriceSC: true, usedBytes: true, updatedAt: true } as any,
  }).catch(() => null);
  const [
    isFollowing,
    isSubbedToCreator,
    vaultPlan,
    activeSubs,
    rawPosts,
    storyRows,
    publicVaultPlan,
  ] = await Promise.all([
    followStatusPromise,
    subscriptionGatePromise,
    vaultPlanPromise,
    activeSubsPromise,
    postsPromise,
    storyRowsPromise,
    publicVaultPlanPromise,
  ]);

  const vaultIsPublic = !!(vaultPlan as any)?.isPublic;
  const vaultIsActive = String((vaultPlan as any)?.status || "").toUpperCase() === "ACTIVE";
  const creatorProCurrentlyActive = isCreatorProActive(profile);
  const creatorCanSellVault =
    Boolean(vaultIsPublic) &&
    Boolean(vaultIsActive) &&
    Boolean(patreonMembershipUrl) &&
    patreonUnlockTierReady &&
    creatorProCurrentlyActive;
  const showVaultTab = false;
  const creatorHasVaultAccess = vaultIsActive && creatorProCurrentlyActive;
  const showVaultSubscribeButton = false;

  // Posts (partition FREE vs SUB)
  let posts = rawPosts as any[];
  // SV: hide expired posts on profile. EXP/supporter upgrades are already baked into expiresAt.
  const __nowMs = new Date().getTime();
  posts = (posts || []).map((pp: any) => {
    const exp = svParseUntilMs((pp as any).expiresAt);
    const boost = svParseUntilMs((pp as any).boostUntil);
    if (boost && boost > __nowMs) return pp;
    if (!exp || exp <= __nowMs) return null;
    return pp;
  }).filter(Boolean);
  posts = (posts || []).map((pp: any) => {
    const media = Array.isArray(pp?.media) ? pp.media : [];
    const cleanMedia = media.filter(profileMediaRecordHasUrl);
    return { ...pp, media: cleanMedia };
  }).filter((pp: any) => String(pp?.content || "").trim() || (Array.isArray(pp?.media) && pp.media.length));
  posts = dedupeProfilePosts(posts as any[]);


  const visiblePosts = (posts || []).filter((p: any) => {
    if (!p) return false;
    if (!!p.isNsfw && !(viewerShowNsfw || isOwner)) return false;
    return true;
  });

  const freePosts = visiblePosts.filter((p: any) => String(p.visibility || "FREE").toUpperCase() !== "SUB");
  const subPosts = visiblePosts.filter((p: any) => String(p.visibility || "").toUpperCase() === "SUB");
  // Reuse Lite's public, member-owned uploads; never the subscriber Vault.
  const publicUploads = isOwner || viewerShowNsfw ? await liteVaultPosts(h, [], 24).catch(() => []) : [];
  const uploadedMedia = publicUploads.map((item: any) => ({
    id: `vault:${item.id}`, createdAt: item.createdAt, content: item.title || "Media post", visibility: "FREE",
    media: [{ id: String(item.id), mime: item.kind === "video" ? "video/mp4" : "image/jpeg", url: `/api/media/file?id=${encodeURIComponent(String(item.id))}`, dataJson: JSON.stringify({ posterUrl: item.thumbUrl || item.posterUrl || (item.kind === "video" ? `/api/media/file?id=${encodeURIComponent(String(item.id))}&poster=1` : "") }) }],
  }));
  const postedContent = uniqueProfilePosts([...uploadedMedia, ...freePosts, ...storyRows.map((p: any) => ({ ...p, visibility: "STORY" }))]);
  const filteredContent = postedContent.filter(p => contentFilter === "all" || profilePostKind(p) === contentFilter);

  const latestActivity = [
    ...freePosts.slice(0, 4).map((p: any) => ({
      id: String(p.id),
      kind: String(p.visibility || "").toUpperCase() === "PUBLIC" ? "Void drop" : "Public post",
      title: cleanProfileText((p as any).content || "Public media drop", 86) || "Public media drop",
      href: "/void",
      at: (p as any).createdAt,
      views: Number((p as any).views || 0),
      likes: Number((p as any)._count?.likes || 0),
      comments: Number((p as any)._count?.comments || 0),
    })),
    ...storyRows.slice(0, 4).map((p: any) => {
      const story = storyPayload((p as any).content);
      return {
        id: String(p.id),
        kind: "Story",
        title: story.title,
        href: `/stories/${encodeURIComponent(String(p.id))}`,
        at: (p as any).createdAt,
        views: Number((p as any).views || 0),
        likes: Number((p as any)._count?.likes || 0),
        comments: Number((p as any)._count?.comments || 0),
      };
    }),
  ]
    .sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime())
    .slice(0, 6);

  const profileTags = Array.from(
    new Set([
      ...freePosts.flatMap((p: any) => tagsFromPost(p)),
      ...storyRows.flatMap((p: any) => storyPayload((p as any).content).hashtags),
      ...svDisplayLinks.map((l: any) => cleanTag(l?.platform || l?.label)).filter(Boolean),
      showVaultTab ? "creator-vault" : "",
      svBadgeUrl ? "creator-pro" : "",
      (profile as any).verified ? "verified" : "",
    ].filter(Boolean))
  ).slice(0, 14);

  // Vault items only when needed
  let vaultItems: any[] = [];
  if ((tab as string) === "vault" && showVaultTab && (isOwner || isSubbedToCreator)) {
    try {
      const rows = await prisma.vaultItem.findMany({
        where: { profileId: (profile as any).id, isDeleted: false } as any,
        orderBy: { createdAt: "desc" } as any,
        take: 60,
        select: { id: true, filename: true, mime: true, path: true } as any,
      });
      vaultItems = rows as any[];
    } catch {
      vaultItems = [];
    }
  }

  const vaultPriceUsd = Number((((publicVaultPlan as any)?.monthlyPriceSC || (publicVaultPlan as any)?.priceSC || 0)) / 100);
  const vaultSummaryWhere = { profileId: (profile as any).id, isDeleted: false } as any;
  const [vaultSummaryTotal, vaultSummaryImages, vaultSummaryVideos, vaultSummaryLinks] = vaultIsActive
    ? await Promise.all([
        prisma.vaultItem.count({ where: vaultSummaryWhere } as any).catch(() => 0),
        prisma.vaultItem.count({ where: { ...vaultSummaryWhere, mime: { startsWith: "image/" } } as any }).catch(() => 0),
        prisma.vaultItem.count({ where: { ...vaultSummaryWhere, mime: { startsWith: "video/" } } as any }).catch(() => 0),
        prisma.vaultItem.count({ where: { ...vaultSummaryWhere, path: { startsWith: "link:" } } as any }).catch(() => 0),
      ])
    : [0, 0, 0, 0];
  const vaultSummary = {
    total: Number(vaultSummaryTotal || 0),
    images: Number(vaultSummaryImages || 0),
    videos: Number(vaultSummaryVideos || 0),
    links: Number(vaultSummaryLinks || 0),
    usedBytes: Number((publicVaultPlan as any)?.usedBytes || 0),
  };
  const vaultSummaryText = vaultAmountLine(vaultSummary);
  const vaultUnlockHref = `/v/${encodeURIComponent(String((profile as any).handle))}/subscribe`;
  const vaultActionLabel = vaultCtaLabel({
    isSubbed: isSubbedToCreator,
    canSell: creatorCanSellVault,
    priceUsd: vaultPriceUsd,
  });
  const vaultActionHint = vaultCtaHint({
    isSubbed: isSubbedToCreator,
    canSell: creatorCanSellVault,
    priceUsd: vaultPriceUsd,
    handle: String((profile as any).handle),
  });

  const expCosmetics = svCosmeticProfileState(profile);
  const banner = await usableProfileMediaUrl(expCosmetics.gifBanner?.url || (profile as any).bannerUrl);
  const avatar = await usableProfileMediaUrl(expCosmetics.gifAvatar?.url || (profile as any).avatarUrl);
  const cosmeticAccent = svCleanHex(expCosmetics.accent, "#ec4899");
  const cosmeticButtonPrimary = svCosmeticButtonStyle(btnPrimary(), expCosmetics, true);
  const cosmeticButtonGhost = svCosmeticButtonStyle(btnGhost(), expCosmetics);
  const cosmeticAvatarStyle = svCosmeticAvatarStyle(expCosmetics);
  const titleEffectChoice = String(expCosmetics.titleEffect?.choice || "");
  const layoutSkinChoice = String(expCosmetics.layoutSkin?.choice || "classic");
  const baseUrl = `/u/${encodeURIComponent(String((profile as any).handle))}`;
  const appHref = (href: string) => {
    const raw = String(href || "");
    if (!appMode || !raw || raw.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
    const hashIndex = raw.indexOf("#");
    const base = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    const hash = hashIndex >= 0 ? raw.slice(hashIndex) : "";
    return /[?&](app|sv_app)=/i.test(base) ? raw : `${base}${base.includes("?") ? "&" : "?"}app=sv${hash}`;
  };
  const appNext = appHref(baseUrl);
  const profileShareHref = `https://sirensvoid.com${baseUrl}`;

  return (
    <main
      data-sv-mobile-profile="1"
      data-sv-cosmetic-phase="4"
      data-sv-layout-skin={layoutSkinChoice}
      style={{ minHeight: "100vh", background: svCosmeticMainBackground(expCosmetics), color: "rgba(255,255,255,0.92)", paddingBottom: appMode ? 96 : 0, ...expLayoutStyle(layoutSkinChoice, "root") }}
    >
      {/* SV_BADGE_SQUASH_FIX_BEGIN */}
      <style>{EXP_ANIMATION_CSS}</style>
      <style>{`
        [data-sv-mobile-profile="1"] [data-exp-profile-section="activity"] [data-sv-profile-stats="1"] {
          display: grid !important; grid-template-columns: repeat(5, minmax(0, 1fr)) !important; gap: 8px !important;
        }
        [data-sv-mobile-profile="1"] [data-exp-profile-section="activity"] [data-sv-profile-stats="1"] > div {
          width: auto !important; min-width: 0 !important; box-sizing: border-box;
        }
        [data-sv-mobile-profile="1"] [data-exp-profile-section="activity"] [data-profile-tags="1"] {
          display: flex !important; flex-direction: row !important; flex-wrap: wrap !important; justify-content: flex-start !important;
        }
        [data-sv-mobile-profile="1"] [data-exp-profile-section="activity"] [data-profile-tags="1"] a {
          width: auto !important; min-width: 0 !important; height: 32px !important; min-height: 32px !important; padding: 0 12px !important;
        }
        @media(max-width: 640px) {
          [data-sv-mobile-profile="1"] [data-exp-profile-section="activity"] [data-sv-profile-stats="1"] { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }
        }
      `}</style>
      <style>{`
        @keyframes svVoidTitlePulse {
          0%, 100% { transform: translateZ(0) scale(1); box-shadow: 0 0 20px rgba(34,211,238,.22), 0 0 40px rgba(236,72,153,.18); }
          50% { transform: translateZ(0) scale(1.025); box-shadow: 0 0 30px rgba(34,211,238,.52), 0 0 70px rgba(236,72,153,.38); }
        }
        .svVoidTitle {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 34px;
          padding: 8px 12px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,.14);
          background: linear-gradient(135deg, rgba(255,255,255,.08), rgba(0,0,0,.28));
          color: rgba(255,255,255,.88);
          font-size: 11px;
          font-weight: 1000;
          letter-spacing: .12em;
          text-transform: uppercase;
          white-space: nowrap;
        }
        .svVoidTitle::before {
          content: "";
          width: 8px;
          height: 8px;
          border-radius: 999px;
          background: currentColor;
          box-shadow: 0 0 14px currentColor;
        }
        .svVoidTitle--epic { border-color: rgba(236,72,153,.30); color: #fbcfe8; background: linear-gradient(135deg, rgba(236,72,153,.16), rgba(34,211,238,.08)); }
        .svVoidTitle--legendary { border-color: rgba(251,191,36,.36); color: #fde68a; background: linear-gradient(135deg, rgba(251,191,36,.17), rgba(236,72,153,.08)); }
        .svVoidTitle--mythic { border-color: rgba(34,211,238,.38); color: #a5f3fc; background: linear-gradient(135deg, rgba(34,211,238,.18), rgba(168,85,247,.12)); }
        .svVoidTitle--transcendent { border-color: rgba(255,255,255,.28); color: #fff; background: linear-gradient(135deg, rgba(34,211,238,.22), rgba(236,72,153,.18), rgba(251,191,36,.12)); }
        .svVoidTitle--oneofone { border-color: rgba(110,255,172,.40); color: #bbf7d0; background: linear-gradient(135deg, rgba(16,185,129,.24), rgba(34,211,238,.10), rgba(0,0,0,.22)); box-shadow: 0 0 26px rgba(16,185,129,.20); }
        .svVoidTitle--pulse { animation: svVoidTitlePulse 1.8s ease-in-out infinite; }
        .svVoidTitle--greenpulse { animation: svVoidTitlePulse 1.8s ease-in-out infinite; box-shadow: 0 0 34px rgba(16,185,129,.28); }
        .svCosmeticTitle--pulse { animation: svVoidTitlePulse 1.65s ease-in-out infinite; }
        .svCosmeticTitle--shimmer {
          background: linear-gradient(100deg, rgba(34,211,238,.18), rgba(236,72,153,.22), rgba(251,191,36,.18), rgba(34,211,238,.18));
          background-size: 220% 100%;
          animation: svCosmeticShimmer 3s linear infinite;
        }
        .svCosmeticTitle--electric {
          box-shadow: 0 0 24px ${svRgb(cosmeticAccent, 0.34)}, 0 0 42px rgba(34,211,238,.18);
          text-shadow: 0 0 14px ${svRgb(cosmeticAccent, 0.58)};
        }
        .svCosmeticTitle--rare {
          border-color: ${svRgb(cosmeticAccent, 0.52)};
          box-shadow: inset 0 0 0 1px ${svRgb(cosmeticAccent, 0.14)}, 0 0 30px ${svRgb(cosmeticAccent, 0.24)};
        }
        .svCosmeticTitle--blackGold {
          color: #fde68a;
          border-color: rgba(251,191,36,.46);
          background: linear-gradient(135deg, rgba(0,0,0,.62), rgba(113,63,18,.32));
          box-shadow: 0 0 32px rgba(251,191,36,.20);
        }
        @keyframes svCosmeticShimmer {
          0% { background-position: 0% 50%; }
          100% { background-position: 220% 50%; }
        }
        [data-sv-cosmetic-phase="4"][data-sv-layout-skin="cyberdeck"] [data-sv-profile-shell="1"] {
          box-shadow: inset 0 0 0 1px rgba(34,211,238,.08);
        }
        [data-sv-cosmetic-phase="4"][data-sv-layout-skin="cinematic"] [data-sv-profile-hero="1"] {
          min-height: 300px !important;
        }
        [data-sv-cosmetic-phase="4"][data-sv-layout-skin="minimal"] [data-sv-profile-about="1"],
        [data-sv-cosmetic-phase="4"][data-sv-layout-skin="minimal"] [data-sv-profile-signal="1"] {
          display: none !important;
        }
        /* SV_PROFILE_MOBILE_PASS1 */
        @media (max-width: 768px){
          [data-sv-mobile-profile="1"]{
            overflow-x:hidden !important;
          }

          [data-sv-mobile-profile="1"] img,
          [data-sv-mobile-profile="1"] video,
          [data-sv-mobile-profile="1"] canvas{
            max-width:100% !important;
            height:auto !important;
          }

          [data-sv-mobile-profile="1"] [class*="grid-cols-2"],
          [data-sv-mobile-profile="1"] [class*="grid-cols-3"],
          [data-sv-mobile-profile="1"] [class*="grid-cols-4"]{
            grid-template-columns:1fr !important;
          }

          [data-sv-mobile-profile="1"] [style*="grid-template-columns"]{
            grid-template-columns:1fr !important;
          }

          /* SV_PROFILE_MOBILE_FIT_V2 */
          [data-sv-mobile-profile="1"]{
            overflow-x: hidden !important;
          }

          [data-sv-mobile-profile="1"] [style*="minWidth: 120"],
          [data-sv-mobile-profile="1"] [style*="min-width: 120px"]{
            min-width: 0 !important;
          }

          [data-sv-mobile-profile="1"] [style*="display: flex"][style*="gap: 12"],
          [data-sv-mobile-profile="1"] [style*="display:flex"][style*="gap:12px"]{
            flex-wrap: wrap !important;
          }

          [data-sv-mobile-profile="1"] [style*="display: flex"][style*="justify-content: space-between"],
          [data-sv-mobile-profile="1"] [style*="display:flex"][style*="justify-content:space-between"]{
            flex-wrap: wrap !important;
            gap: 10px !important;
          }

          [data-sv-mobile-profile="1"] a,
          [data-sv-mobile-profile="1"] button,
          [data-sv-mobile-profile="1"] form{
            max-width: 100% !important;
          }

          [data-sv-mobile-profile="1"] form[action="/api/profile/follow"]{
            flex: 1 1 calc(50% - 6px) !important;
          }

          [data-sv-mobile-profile="1"] a[href^="/profile/"],
          [data-sv-mobile-profile="1"] a[href^="/dms"],
          [data-sv-mobile-profile="1"] form[action="/api/dms/start"]{
            flex: 1 1 calc(50% - 6px) !important;
          }

          [data-sv-mobile-profile="1"] form[action="/api/profile/follow"] button,
          [data-sv-mobile-profile="1"] a[href^="/profile/"],
          [data-sv-mobile-profile="1"] a[href^="/dms"],
          [data-sv-mobile-profile="1"] form[action="/api/dms/start"] button{
            width: 100% !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            box-sizing: border-box !important;
          }

          [data-sv-mobile-profile="1"] [style*="maxWidth: 980"],
          [data-sv-mobile-profile="1"] [style*="max-width: 980px"]{
            max-width: 100% !important;
          }

          [data-sv-mobile-profile="1"] img,
          [data-sv-mobile-profile="1"] video{
            max-width: 100% !important;
            height: auto !important;
          }

          [data-sv-mobile-profile="1"] [class*="md:flex-row"],
          [data-sv-mobile-profile="1"] [class*="lg:flex-row"],
          [data-sv-mobile-profile="1"] [class*="xl:flex-row"]{
            flex-direction:column !important;
          }

          [data-sv-mobile-profile="1"] [style*="display: flex"]{
            flex-wrap:wrap !important;
          }

          [data-sv-mobile-profile="1"] [class*="gap-6"],
          [data-sv-mobile-profile="1"] [class*="gap-8"],
          [data-sv-mobile-profile="1"] [class*="gap-10"],
          [data-sv-mobile-profile="1"] [class*="gap-12"]{
            gap:.8rem !important;
          }

          [data-sv-mobile-profile="1"] [class*="p-6"],
          [data-sv-mobile-profile="1"] [class*="p-8"],
          [data-sv-mobile-profile="1"] [class*="p-10"],
          [data-sv-mobile-profile="1"] [class*="px-6"],
          [data-sv-mobile-profile="1"] [class*="px-8"],
          [data-sv-mobile-profile="1"] [class*="px-10"],
          [data-sv-mobile-profile="1"] [class*="py-6"],
          [data-sv-mobile-profile="1"] [class*="py-8"],
          [data-sv-mobile-profile="1"] [class*="py-10"]{
            padding-left:.9rem !important;
            padding-right:.9rem !important;
            padding-top:.9rem !important;
            padding-bottom:.9rem !important;
          }

          [data-sv-mobile-profile="1"] [class*="rounded-2xl"],
          [data-sv-mobile-profile="1"] [class*="rounded-3xl"]{
            border-radius:1rem !important;
          }

          [data-sv-mobile-profile="1"] [class*="text-4xl"],
          [data-sv-mobile-profile="1"] [class*="text-5xl"],
          [data-sv-mobile-profile="1"] [class*="text-6xl"]{
            font-size:clamp(1.4rem, 6vw, 2rem) !important;
            line-height:1.05 !important;
          }

          [data-sv-mobile-profile="1"] [class*="text-3xl"]{
            font-size:clamp(1.2rem, 5vw, 1.6rem) !important;
          }

          [data-sv-mobile-profile="1"] button,
          [data-sv-mobile-profile="1"] a,
          [data-sv-mobile-profile="1"] input,
          [data-sv-mobile-profile="1"] select,
          [data-sv-mobile-profile="1"] textarea{
            min-height:44px;
          }

          [data-sv-mobile-profile="1"] textarea{
            min-height:110px;
          }

          [data-sv-mobile-profile="1"] [style*="position: fixed"]{
            position:static !important;
          }

          [data-sv-mobile-profile="1"] [style*="width: 9"],
          [data-sv-mobile-profile="1"] [style*="width:1"],
          [data-sv-mobile-profile="1"] [style*="width: 4"],
          [data-sv-mobile-profile="1"] [style*="max-width"]{
            width:100% !important;
            max-width:100% !important;
          }
        }

          /* SV_PROFILE_HEADER_MOBILE_FIX_V2 */
          @media (max-width: 767px) {
            [data-sv-profile-shell="1"] {
              padding: 0 12px !important;
            }

            [data-sv-profile-grid="1"] {
              grid-template-columns: 1fr !important;
              gap: 14px !important;
              align-items: start !important;
              margin-top: 82px !important;
              padding-bottom: 14px !important;
            }

            [data-sv-profile-head="1"] {
              display: flex !important;
              flex-direction: column !important;
              align-items: center !important;
              justify-content: center !important;
              text-align: center !important;
              gap: 10px !important;
              flex-wrap: nowrap !important;
            }

            [data-sv-avatar-wrap="1"] {
              width: 88px !important;
              height: 88px !important;
              margin: 0 auto !important;
            }

            [data-sv-profile-copy="1"] {
              width: 100% !important;
              padding-bottom: 0 !important;
              text-align: center !important;
            }

            [data-sv-profile-title-row="1"] {
              display: flex !important;
              flex-direction: column !important;
              align-items: center !important;
              justify-content: center !important;
              gap: 8px !important;
              text-align: center !important;
            }

            [data-sv-profile-title-row="1"] > div:first-child {
              font-size: 28px !important;
              line-height: 1.08 !important;
              word-break: break-word !important;
            }

            [data-sv-badges="1"] {
              justify-content: center !important;
              gap: 10px !important;
              margin-top: 10px !important;
            }

            [data-sv-badgewrap] {
              width: 42px !important;
              height: 42px !important;
            }

            [data-sv-profile-bio="1"] {
              margin-top: 12px !important;
              max-width: 100% !important;
              text-align: center !important;
            }

            [data-sv-profile-stats="1"] {
              justify-content: center !important;
              gap: 10px !important;
            }

            [data-sv-profile-right="1"] {
              width: 100% !important;
              max-width: 100% !important;
            }
          }


        /* Make badge images keep their aspect ratio without hijacking the hero */
        [data-sv-badges] img {
          width: 100% !important;
          height: 100% !important;
          object-fit: contain !important;
          display: block !important;
        }

        [data-sv-handle-tier] img {
          width: 10px !important;
          height: 10px !important;
          object-fit: contain !important;
          display: block !important;
          flex: 0 0 auto !important;
        }

        /* Force each badge slot to be a true square so nothing stretches */
        [data-sv-badgewrap] {
          width: 54px !important;
          height: 54px !important;
          display: grid !important;
          place-items: center !important;
          flex: 0 0 auto !important;
        }
      `}</style>
      {/* SV_BADGE_SQUASH_FIX_END */}

      {/* HERO */}
      <div data-sv-profile-shell="1" style={{ position: "relative", overflow: "hidden", borderBottom: "1px solid rgba(255,255,255,0.06)", ...expLayoutStyle(layoutSkinChoice, "shell") }}>
        <div
          data-sv-profile-hero="1"
          style={{
            position: "relative",
            minHeight: 220,
            ...expLayoutStyle(layoutSkinChoice, "hero"),
            background: banner
              ? `${svBannerOverlayLayers(expCosmetics.bannerOverlay?.choice, cosmeticAccent)}, url(${banner}) center/cover no-repeat`
              : "radial-gradient(900px 500px at 15% 10%, rgba(168,85,247,0.26), rgba(0,0,0,0) 55%), radial-gradient(800px 500px at 85% 20%, rgba(236,72,153,0.18), rgba(0,0,0,0) 60%), #050507",
            display: "flex",
            alignItems: "flex-end",
            backgroundSize: expCosmetics.bannerOverlay?.choice === "cyberGrid" ? "48px 48px, 48px 48px, auto, cover" : undefined,
          }}
        >
          <div style={{ position: "absolute", right: 18, top: 18, display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {isOwner ? (
              <Link
                href={appHref("/profile/edit")}
                style={{
                  ...btnCompact(),
                  padding: "14px 22px",
                  fontSize: 15,
                  borderRadius: 18,
                  background: "rgba(0,0,0,0.38)",
                  color: "white",
                  backdropFilter: "blur(10px)",
                  boxShadow: "0 12px 34px rgba(0,0,0,0.34), 0 0 0 1px rgba(255,255,255,0.10) inset",
                }}
              >
                Edit Profile
              </Link>
            ) : null}
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1150,
              margin: "0 auto",
              padding: "22px 20px 22px",
              display: "flex",
              gap: 18,
              alignItems: "flex-end",
              flexWrap: "wrap",
            }}
          >
            <div
              style={{
                width: 132,
                height: 132,
                borderRadius: 999,
                overflow: "hidden",
                border: "2px solid rgba(255,255,255,0.18)",
                background: "rgba(0,0,0,0.45)",
                boxShadow: "0 18px 46px rgba(0,0,0,0.42)",
                flex: "0 0 auto",
                ...cosmeticAvatarStyle,
              }}
            >
              {avatar ? (
                <img loading="lazy" decoding="async"
                  src={avatar}
                  alt={`${String((profile as any).handle)} avatar`}
                  style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center center", display: "block" }}
                />
              ) : (
                <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", fontSize: 34, opacity: 0.72 }}>
                  ??
                </div>
              )}
            </div>

            <div style={{ minWidth: 280, flex: "1 1 320px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div
                  style={{
                    fontSize: 36,
                    fontWeight: 1100,
                    lineHeight: 1.02,
                    color: expCosmetics.nameGlow ? cosmeticAccent : undefined,
                    ...expNameGlowStyle(expCosmetics),
                  }}
                >
                  @{String((profile as any).handle)}
                </div>
                <Link
                  href={appHref(`/c/${String((profile as any).handle)}`)}
                  style={btnCompact()}
                  title="Links"
                >
                  Links
                </Link>
                {svBadgeUrl ? (
                  <span
                    data-sv-handle-tier
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "2px 6px",
                      borderRadius: 999,
                      border: "1px solid rgba(255,215,120,0.16)",
                      background: "rgba(255,220,120,0.08)",
                      color: "#f2d27a",
                      fontSize: 8,
                      fontWeight: 850,
                      letterSpacing: 0.2,
                    }}
                    title="Supporter"
                  >
                    <img loading="lazy" decoding="async" src={svBadgeAssetUrl(svBadgeUrl)} alt="Supporter" style={{ width: 22, height: 22, objectFit: "contain" }} />
                    <span style={{ opacity: 0.9 }}>Supporter</span>
                  </span>
                ) : null}
              </div>

              {(profile as any).displayName ? (
                <div style={{ marginTop: 6, opacity: 0.88, fontSize: 15 }}>
                  {String((profile as any).displayName)}
                </div>
              ) : null}

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                <span data-exp-title className={svVoidTitleClass(activeVoidTitle)} style={expTitleStyle(titleEffectChoice, cosmeticAccent)} title={String((activeVoidTitle as any)?.unlock || "Void title")}>
                  {String((activeVoidTitle as any)?.name || voidRank)}
                </span>
                <Link href={appHref("/rewards")} style={btnCompact()} title="View EXP and rewards">
                  {voidExp.toLocaleString("en-GB")} EXP
                </Link>
                {isTopExpProfile ? (
                  <Link href={appHref("/void-ranks")} style={btnCompact()} title="View the EXP leaderboard">
                    #{topExpRank} EXP
                  </Link>
                ) : null}
              </div>

              {(profile as any).bio ? (
                <div style={{ marginTop: 10, maxWidth: 760, opacity: 0.86, lineHeight: 1.5, fontSize: 14 }}>
                  {String((profile as any).bio)}
                </div>
              ) : null}

              <div data-sv-profile-actions="1" style={{ display: "flex", alignItems: "stretch", gap: 10, flexWrap: "wrap", marginTop: 14 }}>
                {showVaultSubscribeButton ? (
                  <a
                    href={appHref(isSubbedToCreator ? `/v/${encodeURIComponent(String((profile as any).handle))}/vault` : `/v/${encodeURIComponent(String((profile as any).handle))}/subscribe`)}
                    style={cosmeticButtonPrimary}
                  >
                    {vaultActionLabel}
                  </a>
                ) : null}

                {!isOwner ? (
                  canFollow && viewerProfileId ? (
                    <ProfileActionsClient
                      handle={String((profile as any).handle)}
                      initiallyFollowing={isFollowing}
                      initialFollowers={Number((profile as any).followers || 0)}
                      showFollowerCount
                      style={cosmeticButtonGhost}
                    />
                  ) : (
                    <Link href={appHref(`/auth/login?next=${encodeURIComponent(appNext)}`)} style={cosmeticButtonGhost}>Follow</Link>
                  )
                ) : null}

                {!isOwner ? (
                  Boolean((profile as any)?.allowDMs !== false) ? (
                    <a
                      href={appHref(`/dm?to=${String((profile as any).handle)}`)}
                      style={cosmeticButtonGhost}
                    >
                      Message
                    </a>
                  ) : (
                    <button style={btnDisabled()} disabled>DMs off</button>
                  )
                ) : null}
                <a
                  href={profileShareHref}
                  style={cosmeticButtonGhost}
                >
                  Share link
                </a>
              </div>

              {expCosmetics.profileMusic?.url || expCosmetics.profileTrailer?.url ? (
                <div
                  data-sv-profile-media-cosmetics="1"
                  style={{
                    marginTop: 14,
                    display: "grid",
                    gap: 10,
                    maxWidth: 720,
                  }}
                >
                  {expCosmetics.profileMusic?.url ? (
                    <div
                      style={{
                        border: "1px solid rgba(255,255,255,0.10)",
                        borderRadius: 14,
                        padding: "10px 12px",
                        background: "rgba(0,0,0,0.25)",
                        boxShadow: `0 0 24px ${svRgb(cosmeticAccent, 0.14)}`,
                      }}
                    >
                      <div style={{ marginBottom: 7, fontSize: 12, fontWeight: 1000, color: svRgb(cosmeticAccent, 0.92) }}>
                        Profile signal
                      </div>
                      <audio controls preload="none" src={String(expCosmetics.profileMusic.url)} style={{ width: "100%" }} />
                    </div>
                  ) : null}

                  {expCosmetics.profileTrailer?.url ? (
                    <div
                      style={{
                        overflow: "hidden",
                        border: `1px solid ${svRgb(cosmeticAccent, 0.28)}`,
                        borderRadius: 18,
                        background: "rgba(0,0,0,0.32)",
                        boxShadow: `0 18px 46px rgba(0,0,0,0.28), 0 0 30px ${svRgb(cosmeticAccent, 0.12)}`,
                      }}
                    >
                      <video
                        muted
                        loop
                        playsInline
                        controls
                        preload="metadata"
                        src={String(expCosmetics.profileTrailer.url)}
                        style={{ display: "block", width: "100%", maxHeight: 280, objectFit: "cover", background: "rgba(255,255,255,0.04)" }}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}

              {showVaultSubscribeButton ? (
                <div
                  style={{
                    marginTop: 10,
                    maxWidth: 620,
                    border: "1px solid rgba(255,255,255,0.08)",
                    borderRadius: 14,
                    padding: "10px 12px",
                    background: "rgba(0,0,0,0.24)",
                    color: "rgba(255,255,255,0.78)",
                    fontSize: 13,
                    lineHeight: 1.5,
                  }}
                >
                  <strong style={{ color: "white" }}>Vault access</strong> {vaultActionHint}
                  <div style={{ marginTop: 6, color: "rgba(255,255,255,0.62)", fontWeight: 800 }}>
                    Inside: {vaultSummaryText}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div data-exp-profile-section="activity" style={{ width: "100%", boxSizing: "border-box", maxWidth: 1150, margin: "0 auto", padding: "18px 18px 0", ...expLayoutStyle(layoutSkinChoice, "activity") }}>
        <ArtistProgramme handle={String((profile as any).handle)} mode="profile" />
        <div data-sv-profile-stats="1" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <Stat label="Followers" value={Number((profile as any).followers || 0)} />
          <Stat label="Following" value={Number((profile as any).following || 0)} />
          <Stat label="Posts" value={postedContent.length} />
          <Stat label="Stories" value={storyRows.length} />
          <Stat label="EXP" value={voidExp} />
        </div>

        {profileTags.length ? (
          <div data-profile-tags="1" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
            {profileTags.slice(0, 8).map((tag) => (
              <Link key={tag} href={appHref(`/tags/${encodeURIComponent(tag)}`)} style={btnCompact()}>
                #{tag}
              </Link>
            ))}
          </div>
        ) : null}

      </div>

      {/* TABS */}
      <div style={{ maxWidth: 1150, margin: "0 auto", padding: "18px 18px 0" }}>

{/* SV_REMOVE_PROFILE_TABBAR_V1 */}


        <div style={{ marginTop: 16, borderTop: "1px solid rgba(255,255,255,0.06)" }} />
      </div>

      {/* CONTENT */}
      <div data-exp-profile-section="content" style={{ width: "100%", boxSizing: "border-box", maxWidth: 1150, margin: "0 auto", padding: "18px 18px 46px", ...expLayoutStyle(layoutSkinChoice, "content") }}>
        <section aria-label="Posted content" style={{ marginBottom: 20, padding: 20, borderRadius: 22, border: "1px solid rgba(103,232,249,.15)", background: "linear-gradient(115deg, rgba(34,211,238,.07), rgba(168,85,247,.12))" }}>
          <div style={{ color: "#67e8f9", fontSize: 10, fontWeight: 900, letterSpacing: 2 }}>THE COLLECTION</div>
          <h2 style={{ margin: "7px 0", fontSize: 26, letterSpacing: -.6 }}>Posted content</h2>
          <p style={{ margin: "0 0 18px", color: "rgba(255,255,255,.58)", fontSize: 13 }}>Explore their latest media, stories and audio.</p>
          <nav aria-label="Filter posted content" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {([['all','All posts'],['media','Photos & videos'],['stories','Stories'],['audio','Audio']] as const).map(([filter,label]) => {
              const count = postedContent.filter(p => filter === "all" || profilePostKind(p) === filter).length;
              const active = tab === "posts" && contentFilter === filter;
              return <Link key={filter} href={appHref(`/u/${encodeURIComponent(h)}?content=${filter}#posted-content`)} aria-current={active ? "page" : undefined} style={{ padding: "10px 14px", borderRadius: 12, textDecoration: "none", color: active ? "#ecfeff" : "rgba(255,255,255,.65)", fontSize: 12, fontWeight: 800, border: active ? "1px solid rgba(103,232,249,.45)" : "1px solid rgba(255,255,255,.09)", background: active ? "linear-gradient(135deg,rgba(8,145,178,.4),rgba(126,34,206,.4))" : "rgba(0,0,0,.22)" }}>{label} <span style={{ opacity: .6, marginLeft: 5 }}>{count}</span></Link>;
            })}
          </nav>
        </section>
        <div id="posted-content" style={{ scrollMarginTop: 90 }} />
        {tab === "posts" ? (
          filteredContent.length ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 14 }}>
              {filteredContent.map((p: any) => (
                <PostCard key={p.id} p={p} locked={false} />
              ))}
            </div>
          ) : (
            <LockCard title="Nothing here yet" subtitle="Try another content filter or come back for their next post." />
          )
        ) : tab === "subscribers" ? (
          subPosts.length ? (
            <>
              {!isOwner && !isSubbedToCreator ? (
                <div style={{ marginBottom: 14 }}>
                  <LockCard title="Subscriber Vault" subtitle={`Unlock private posts from @${String((profile as any).handle)}.`} />
                </div>
              ) : null}

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 14 }}>
                {subPosts.map((p: any) => (
                  <PostCard key={p.id} p={p} locked={!isOwner && !isSubbedToCreator} />
                ))}
              </div>
            </>
          ) : (
            <LockCard title="No subscriber posts yet" subtitle="When they post with Visibility: SUB, it appears here." />
          )
        ) : (
          <>
            {!showVaultTab ? (
              <LockCard title="Vault is not public" subtitle="This creator hasnâ€™t enabled public subscriber vault access." />
            ) : isOwner || isSubbedToCreator ? (
              vaultItems.length ? (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 14 }}>
                  {vaultItems.map((it: any) => {
                    const pth = String(it?.path || "");
                    const isLink = pth.startsWith("link:");
                    const url = isLink
                      ? pth.slice("link:".length)
                      : `/api/vault/file?handle=${encodeURIComponent(String((profile as any).handle))}&id=${encodeURIComponent(String(it.id))}`;

                    const mime = String(it?.mime || "");
                    const isVid = mime.startsWith("video/");
                    const isImg = mime.startsWith("image/");

                    return (
                      <div
                        key={String(it.id)}
                        style={{
                          border: "1px solid rgba(255,255,255,0.10)",
                          background: "rgba(0,0,0,0.32)",
                          borderRadius: 18,
                          overflow: "hidden",
                          backdropFilter: "blur(10px)",
                        }}
                      >
                        <div style={{ aspectRatio: "16/10", background: "rgba(255,255,255,0.04)" }}>
                          {isImg ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img loading="lazy" decoding="async" src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                          ) : isVid ? (
                            <CaptionedVideo preload="metadata" src={url} muted playsInline controls style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                          ) : (
                            <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", opacity: 0.8 }}>ðŸ“¦</div>
                          )}
                        </div>
                        <div style={{ padding: 12, display: "grid", gap: 6 }}>
                          <div style={{ fontWeight: 1000, opacity: 0.95 }}>{String(it?.filename || "Vault item")}</div>
                          <a
                            href={url}
                            target={isLink ? "_blank" : undefined}
                            rel={isLink ? "noreferrer" : undefined}
                            style={{ color: "rgba(233,213,255,0.95)", textDecoration: "none", fontWeight: 950, fontSize: 13 }}
                          >
                            Open â†’
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <LockCard title="Vault is empty" subtitle="No items uploaded yet." />
              )
            ) : (
              <>
                <LockCard
                  title="Subscriber Vault"
                  subtitle={`${vaultActionHint} Inside: ${vaultSummaryText}`}
                />
                <div style={{ marginTop: 12 }}>
                  <a
                    href={appHref(vaultUnlockHref)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: "10px 14px",
                      borderRadius: 12,
                      background: "rgba(255,255,255,0.08)",
                      border: "1px solid rgba(255,255,255,0.12)",
                      color: "white",
                      textDecoration: "none",
                      fontWeight: 800,
                      fontSize: 14,
                    }}
                  >
                    {vaultActionLabel}
                  </a>
                </div>
              </>
            )}
          </>
        )}
      </div>
      {appMode ? <ChatAppHomeBar active={isOwner ? "profile" : "explore"} /> : null}
    </main>
  );
}
import { svCleanHex, svRgb, svCosmeticMainBackground, svBannerOverlayLayers, svCosmeticAvatarStyle, svCosmeticButtonStyle } from '@/lib/expCosmeticStyles';
import ArtistProgramme from "@/components/ArtistProgramme";
import { profilePostKind, profilePostText, uniqueProfilePosts } from "@/lib/profilePostedContent";
import { liteVaultPosts } from "@/lib/liteVaultPosts";
