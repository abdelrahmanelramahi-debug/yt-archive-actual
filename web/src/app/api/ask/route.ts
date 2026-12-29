import { NextRequest, NextResponse } from "next/server";
import { favouritesOrNone, verifyIdToken, consumeDaily, refundUse } from "../../../lib/firebase-admin";
import { stripCost } from "../../../lib/no-cost";
import { allowedChannels, channelNameOverrides } from "../../../lib/channels";

// Runs server-side only (Node runtime by default): the brain URL and key never reach the browser.
const BRAIN_URL = process.env.BRAIN_URL || "http://127.0.0.1:8000";
const BRAIN_KEY = process.env.BRAIN_KEY || "";

// The brain couldn't take the question (it restarts for a few minutes after each update): give the
// use back and tell the page, which shows its "updating" notice.
const updating = () =>
  NextResponse.json(
    { error: "La Tafti is being updated. Your question wasn't counted - please ask again in a few minutes.", updating: true },
    { status: 503 }
  );

export async function POST(req: NextRequest) {
  // only signed-in users may ask (it spends real money), and only within their daily allowance
  const auth = await verifyIdToken(req.headers.get("authorization"));
  if (!auth) return NextResponse.json({ error: "Please sign in to ask." }, { status: 401 });
  const uid = auth.uid;

  let body: { question?: string; channels?: string[]; speakers?: string[]; mode?: string; style?: string; cand_max?: number; answer_max?: number } = {};
  try {
    body = await req.json();
  } catch {
    /* ignore bad body */
  }
  const question = String(body?.question ?? "").trim();
  if (!question) {
    return NextResponse.json({ error: "Please type a question." }, { status: 400 });
  }
  const channels = Array.isArray(body?.channels) ? body.channels : undefined;
  const speakers = Array.isArray(body?.speakers) ? body.speakers : undefined; // searched within the channels below
  const mode = typeof body?.mode === "string" ? body.mode : undefined;
  const style = typeof body?.style === "string" ? body.style : undefined;
  // "custom" depth (admin only); the brain clamps. Ignored for non-admins.
  const candMax = auth.admin && Number.isFinite(body?.cand_max) ? Math.round(body.cand_max as number) : undefined;
  const answerMax = auth.admin && Number.isFinite(body?.answer_max) ? Math.round(body.answer_max as number) : undefined;

  // reserve one of today's free answers before spending on Claude (cap is per-account)
  let remaining: number;
  try {
    const res = await consumeDaily(uid, auth.anon);
    remaining = res.remaining;
    if (res.remaining < 0) {
      if (auth.anon) {
        return NextResponse.json(
          { error: `You've used your ${res.cap} free questions. Sign in or create an account to keep going.`, guest: true },
          { status: 429 }
        );
      }
      return NextResponse.json(
        { error: `You've used your ${res.cap} free answers for today. They reset at midnight (UTC).` },
        { status: 429 }
      );
    }
  } catch {
    return NextResponse.json({ error: "Could not check your daily limit — try again." }, { status: 503 });
  }

  // restrict to the channels this account may search (admins are unrestricted)
  let effectiveChannels: string[] | undefined;
  try {
    const allow = await allowedChannels(auth.admin, channels, auth.uid);
    if (allow.blocked) {
      return NextResponse.json(
        { q: question, empty: true, answer: null, sources: [], coverage: { moments: 0, videos: 0, channels: 0 }, remaining },
        { status: 200 }
      );
    }
    effectiveChannels = allow.channels;
  } catch {
    return NextResponse.json({ error: "Could not check channel access — try again." }, { status: 503 });
  }

  const [names, prefer] = await Promise.all([channelNameOverrides(), favouritesOrNone(uid, auth.admin)]);
  const clientIp = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  try {
    const r = await fetch(`${BRAIN_URL}/ask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(BRAIN_KEY ? { "X-Brain-Key": BRAIN_KEY } : {}),
        ...(clientIp ? { "X-Client-IP": clientIp } : {}),
        ...(auth.admin ? { "X-Admin": "1" } : {}), // no hourly limit on Research questions
      },
      body: JSON.stringify({
        question,
        channels: effectiveChannels,
        speakers,
        prefer: prefer.length ? prefer : undefined, // the scholars this account starred
        mode,
        style,
        channel_names: Object.keys(names).length ? names : undefined,
        cand_max: candMax,
        answer_max: answerMax,
      }),
    });
    if (!r.ok) await refundUse(uid, "answer");
    if (r.status >= 500) return updating();
    let data = await r.json().catch(() => ({ error: "The brain returned an unexpected response." }));
    if (!auth.admin) data = stripCost(data); // what it cost is for admins only
    if (data && typeof data === "object") (data as { remaining?: number }).remaining = remaining;
    return NextResponse.json(data, { status: r.status });
  } catch {
    await refundUse(uid, "answer");
    return updating();
  }
}
