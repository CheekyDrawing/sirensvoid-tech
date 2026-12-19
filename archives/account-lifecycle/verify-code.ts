import { getAbuseBlockDecision } from "@/lib/abuseBlocks";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";
import { recoverAfterVerifiedLogin, reservedDeletionEmail } from '@/lib/accountDeletionLifecycle';
import crypto from "crypto";
import { assertTrustedMutationRequest, checkRateLimit, getClientIp } from "@/lib/requestSecurity";
import { findServiceAccountByEmail } from "@/lib/serviceAccounts";
import { bindCampaignProfile, campaignFromRequest } from "@/lib/campaignAttribution";
import {recordConfirmedRegistration} from "@/lib/registrationAnalytics";
import {
  consumeDevMagicLoginCode,
  devMagicLoginEnabled,
  hashMagicLoginCode,
  makeLocalDevSessionToken,
  normalizeMagicEmail,
} from "@/lib/magicLogin";
import { createVerifiedAgeCookie, VERIFIED_AGE_COOKIE, VERIFIED_AGE_MAX_AGE } from "@/lib/ageGate";
import { saveEmailMarketingPreference } from "@/lib/emailMarketing";
import { EMAIL_MARKETING_CONSENT_VERSION } from "@/lib/emailMarketingConsent";

export const dynamic = "force-dynamic";

const DEFAULT_PROFILE_AVATAR = "/avatar-default.png";

function hasPersistentAdultVerification(profile: any) {
  const status = String(profile?.kycStatus || "").trim().toUpperCase();
  const provider = String(profile?.kycProvider || "").trim().toUpperCase();
  const trustedProviders = new Set(["DIDIT", "AGEGUARD", "AGEGUARD_LIVE_CAMERA", "LEGACY_ACCOUNT"]);
  return trustedProviders.has(provider) && ["VERIFIED", "APPROVED", "PASS", "SUCCESS", "COMPLETED", "AGE_ESTIMATE_PASS"].includes(status);
}

function svCookieDomain(req: Request): string | undefined {
  const host = String(req.headers.get("host") || "").toLowerCase();
  if (
    host === "sirensvoid.com" ||
    host === "www.sirensvoid.com" ||
    host.endsWith(".sirensvoid.com")
  ) {
    return ".sirensvoid.com";
  }
  return undefined;
}

function isHttps(req: Request) {
  const xfProto = req.headers.get("x-forwarded-proto");
  if (xfProto) return xfProto.includes("https");
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

function safeHandleFromEmail(email: string) {
  const base = email.split("@")[0].replace(/[^a-z0-9_]/g, "").slice(0, 16) || "user";
  return base;
}

async function makeUniqueHandle(base: string) {
  let h = base;
  for (let i = 0; i < 50; i++) {
    const exists = await prisma.profile.findUnique({ where: { handle: h } });
    if (!exists) return h;
    h = `${base}${crypto.randomInt(10, 100)}`;
  }
  return `${base}${crypto.randomBytes(2).toString("hex")}`.slice(0, 20);
}

export async function POST(req: Request) {
  try {
    assertTrustedMutationRequest(req);
  } catch {
    return NextResponse.json({ ok: false, error: "UNTRUSTED_ORIGIN" }, { status: 403 });
  }

  const abuse = await getAbuseBlockDecision(req);
  if (abuse?.blocked) {
    return NextResponse.json(
      { ok: false, error: "BLOCKED", blockType: abuse.type, reason: abuse.reason || null },
      { status: 403 }
    );
  }
  try {
    const ip = getClientIp(req);
    const limit = await checkRateLimit(`auth:verify-code:${ip}`, 20, 10 * 60 * 1000);
    if (!limit.ok) {
      return NextResponse.json(
        { ok: false, error: "RATE_LIMITED", retryAfterSec: limit.retryAfterSec },
        { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const email = normalizeMagicEmail(body?.email);
    const code = String(body?.code || "").trim();
    if (body?.emailUpdates !== undefined && (body.emailUpdates?.subscribed !== true || body.emailUpdates?.consentVersion !== EMAIL_MARKETING_CONSENT_VERSION)) {
      return NextResponse.json({ ok: false, error: "Please review the current email-updates choice." }, { status: 400 });
    }

    if (!email || !code) {
      return NextResponse.json({ ok: false, error: "Missing email or code" }, { status: 400 });
    }

    if (!/^\d{6}$/.test(code)) {
      return NextResponse.json({ ok: false, error: "Invalid code format" }, { status: 400 });
    }

    const serviceAccount = await findServiceAccountByEmail(email);
    if (serviceAccount) {
      await prisma.magicLoginCode.deleteMany({ where: { email } }).catch(() => null);
      await prisma.session.deleteMany({
        where: { userId: String((serviceAccount as any)?.id || "") },
      }).catch(() => null);
      return NextResponse.json(
        { ok: false, error: "SERVICE_ACCOUNT_LOGIN_DISABLED" },
        { status: 403 }
      );
    }

    if (devMagicLoginEnabled()) {
      if (!consumeDevMagicLoginCode(email, code)) {
        return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 400 });
      }

      const handle = safeHandleFromEmail(email);
      const token = makeLocalDevSessionToken(email);
      const secure = isHttps(req);
      const domain = svCookieDomain(req);
      const cookieBase = {
        httpOnly: true as const,
        secure,
        sameSite: "lax" as const,
        path: "/",
        maxAge: 30 * 24 * 60 * 60,
        ...(domain ? { domain } : {}),
      };

      const res = NextResponse.json({
        ok: true,
        firstRun: false,
        handleConfirmed: true,
        handle,
        devSession: true,
      });
      res.cookies.set("session", token, cookieBase);
      res.cookies.set("sv_session", token, cookieBase);
      return res;
    }

    const codeHash = hashMagicLoginCode(code);

    const rec = await prisma.magicLoginCode.findFirst({
      where: { email },
      orderBy: { createdAt: "desc" },
    });

    if (!rec) {
      return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 400 });
    }

    if (rec.attempts >= 8) {
      await prisma.magicLoginCode.deleteMany({ where: { email } });
      return NextResponse.json(
        { ok: false, error: "Too many attempts. Request a new code." },
        { status: 400 }
      );
    }

    const now = Date.now();
    const exp = new Date(rec.expiresAt).getTime();

    if (now > exp) {
      await prisma.magicLoginCode.deleteMany({ where: { email } });
      return NextResponse.json({ ok: false, error: "Code expired" }, { status: 400 });
    }

    if (rec.codeHash !== codeHash) {
      await prisma.magicLoginCode.update({
        where: { id: rec.id },
        data: { attempts: { increment: 1 } },
      });
      return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 400 });
    }

    await prisma.magicLoginCode.deleteMany({ where: { email } });

    let user = await prisma.user.findUnique({ where: { email } });
    const reservation=await reservedDeletionEmail(email);
    if(reservation&&(!user||user.id!==reservation.userId))return NextResponse.json({ok:false,error:'This email is reserved for an account awaiting deletion. Please contact Support if you cannot restore your original account.'},{status:409});
    const createdUser = !user;
    if (!user) {
      user = await prisma.user.create({ data: { email } });
    }

    let reactivated=false;
    try{reactivated=await recoverAfterVerifiedLogin(user.id);}catch(e:any){
      if(e?.message==='ACCOUNT_DELETION_IN_PROGRESS')return NextResponse.json({ok:false,code:'ACCOUNT_DELETION_IN_PROGRESS',error:'The 30-day recovery period has ended. Deletion is processing; this email becomes available for a new account once it finishes. Contact Support if you need help.'},{status:409});
      throw e;
    }
    let prof = await prisma.profile.findUnique({ where: { userId: user.id } });
    if (!prof) {
      const base = safeHandleFromEmail(email);
      const handle = await makeUniqueHandle(base);
      prof = await prisma.profile.create({
        data: {
          userId: user.id,
          handle,
          displayName: base,
          avatarUrl: DEFAULT_PROFILE_AVATAR,
          handleConfirmed: false,
          role: "USER",
        },
      });
    }
    const firstRun = !Boolean((prof as any)?.handleConfirmed);

    // An omitted / unticked choice never subscribes or changes an existing choice.
    // Save only after the email code has been validated and an account resolved.
    let emailUpdatesSaved: boolean | undefined;
    if (body?.emailUpdates?.subscribed === true) {
      try {
        await saveEmailMarketingPreference(user.id, true, "verified_login");
        emailUpdatesSaved = true;
      } catch {
        emailUpdatesSaved = false;
        console.error("[email-updates] Consent save unavailable after verified login; no implicit subscription.");
      }
    }

    const { token } = await createSession(user.id);

    const secure = isHttps(req);
    const domain = svCookieDomain(req);

    const res = NextResponse.json({
      ok: true,
      firstRun,
      handleConfirmed: !firstRun,
      handle: String((prof as any)?.handle || ""),
      createdUser,
      reactivated,
      ...(emailUpdatesSaved !== undefined ? { emailUpdatesSaved } : {}),
    });

    const cookieBase = {
      httpOnly: true as const,
      secure,
      sameSite: "lax" as const,
      path: "/",
      maxAge: 30 * 24 * 60 * 60,
      ...(domain ? { domain } : {}),
    };

    res.cookies.set("session", token, cookieBase);
    res.cookies.set("sv_session", token, cookieBase);

    // Age assurance belongs to the account. A previously approved Didit
    // account receives a new token bound to this login session, so signing in
    // again never makes the user repeat verification or leaves media locked.
    const adultVerified = hasPersistentAdultVerification(prof);
    if (adultVerified) {
      const verifiedAge = createVerifiedAgeCookie(token);
      if (verifiedAge) {
        res.cookies.set(VERIFIED_AGE_COOKIE, verifiedAge, {
          httpOnly: true,
          secure,
          sameSite: "strict",
          path: "/",
          maxAge: VERIFIED_AGE_MAX_AGE,
          ...(domain ? { domain } : {}),
        });
      }
    }

    if (createdUser) {
      const attribution = campaignFromRequest(req);
      if (attribution.campaignId) {
        await bindCampaignProfile(String((prof as any).id || ""), attribution.campaignId, attribution.visitorId).catch(() => null);
      }
      await recordConfirmedRegistration(req,String((prof as any).id||""));
    }

    return res;
  } catch (e: any) {
    console.error("verify-code error:", e);
    return NextResponse.json({ ok: false, error: "Verify failed" }, { status: 500 });
  }
}
