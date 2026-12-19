import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseLinks(raw: any) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function GET(req: Request, ctx: any) {
  try {
    const url = new URL(req.url);

    // 1) Try Next params
    const handleFromParams =
      (ctx?.params?.handle && String(ctx.params.handle)) ||
      (ctx?.params && typeof ctx.params.then === "function"
        ? String((await ctx.params)?.handle || "")
        : "");

    // 2) Try query ?handle=
    const handleFromQuery = (url.searchParams.get("handle") || "").trim();

    // 3) Fallback: parse last path segment
    const parts = url.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    const handleFromPath = decodeURIComponent(last || "").trim();

    let handle = (handleFromParams || handleFromQuery || handleFromPath)
      .replace(/^@/, "")
      .trim();

    // If someone hits /public with no handle, last segment would be "public"
    if (!handle || handle.toLowerCase() === "public") {
      return NextResponse.json(
        {
          ok: false,
          error: "MISSING_HANDLE",
        },
        { status: 400 }
      );
    }

    const profile = await prisma.profile.findFirst({
      where: { handle, isBanned:false, isShadowbanned:false, OR:[{state:null},{state:{not:'DEACTIVATED'}}] },
      select: {
        handle: true,
        displayName: true,
        bio: true,
        avatarUrl: true,
        bannerUrl: true,
        allowDMs: true,
        showNsfw: true,
        socialLinks: true,
      },
    });

    if (!profile) {
      return NextResponse.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }

    const links = parseLinks((profile as any).socialLinks);

    return NextResponse.json(
      {
        ok: true,
        handle: profile.handle,
        profile: {
          handle: profile.handle,
          displayName: profile.displayName,
          bio: profile.bio,
          avatarUrl: profile.avatarUrl,
          bannerUrl: profile.bannerUrl,
          allowDMs: profile.allowDMs,
          showNsfw: profile.showNsfw,
        },
        links,
      },
      { status: 200 }
    );
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "SERVER_ERROR", detail: String(e?.message || e) },
      { status: 500 }
    );
  }
}
