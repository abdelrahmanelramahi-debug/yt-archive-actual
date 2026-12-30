import { after, NextRequest, NextResponse } from "next/server";
import { favouritesOrNone, verifyIdToken, consumeDaily, refundUse } from "../../../../lib/firebase-admin";
import { keep, watch } from "../../../../lib/keep-answer";
import { withoutCost } from "../../../../lib/no-cost";
import { allowedChannels, channelNameOverrides } from "../../../../lib/channels";
import { ASK_STYLE, SAVED_STYLE } from "../../../../lib/answer-style";

// Streams the brain's Server-Sent Events straight through to the browser. Runs server-side only,
// so the brain URL + key never reach the client.
// (A POST handler is always dynamic, so no route-segment config is needed — and this Next build
// rejects `runtime`/`dynamic` exports under cacheComponents.)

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
  // only signed-in users, within their daily allowance
  const auth = await verifyIdToken(req.headers.get("authorization"));
  if (!auth) return NextResponse.json({ error: "Please sign in to ask." }, { status: 401 });
  const uid = auth.uid;

  let body: {
    question?: string;
    channels?: string[];
    speakers?: string[];
    mode?: string;
    searched?: string | null; // whose talks, in words, for the saved answer
    chat?: boolean;
  } = {};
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
  // a page left open since the site had a Chat: its messages would come out as full answers
  if (body?.chat === true) {
    return NextResponse.json({ error: "Chat is no longer part of La Tafti. Reload the page to ask your question." }, { status: 410 });
  }

  // reserve one of today's free answers before spending on Claude (cap is per-account)
  try {
    const res = await consumeDaily(uid, auth.anon);
    if (res.remaining < 0) {
      if (auth.anon) {
        return NextResponse.json(
          { error: `You've used your ${res.cap} free questions. Sign in or create an account to keep going.`, guest: true },
          { status: 429 }
        );
      }
      return NextResponse.json(
        {
          limit: res.cap,
          error: `You've used your ${res.cap} free answers for today. They reset at midnight (UTC).`,
        },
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
      // nothing left to search once hidden channels are removed — end the stream as "empty"
      return new Response(`event: empty\ndata: {}\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
      });
    }
    effectiveChannels = allow.channels;
  } catch {
    return NextResponse.json({ error: "Could not check channel access — try again." }, { status: 503 });
  }

  const [names, prefer] = await Promise.all([channelNameOverrides(), favouritesOrNone(uid, auth.admin)]);
  const clientIp = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  try {
    const r = await fetch(`${BRAIN_URL}/ask/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(BRAIN_KEY ? { "X-Brain-Key": BRAIN_KEY } : {}),
        ...(clientIp ? { "X-Client-IP": clientIp } : {}),
        ...(auth.admin ? { "X-Admin": "1" } : {}), // no hourly limit on Research questions
        "X-User-Id": uid, // the answer job is theirs alone to reconnect to (/api/ask/job)
      },
      body: JSON.stringify({
        question,
        channels: effectiveChannels,
        speakers,
        prefer: prefer.length ? prefer : undefined, // the scholars this account starred
        mode,
        style: ASK_STYLE,
        channel_names: Object.keys(names).length ? names : undefined,
      }),
    });
    if (!r.ok || !r.body) {
      await refundUse(uid, "answer");
      if (r.status >= 500) return updating();
      const data = await r.json().catch(() => ({ error: "The brain returned an unexpected response." }));
      return NextResponse.json(data, { status: r.status || 502 });
    }
    // pass the SSE body through unbuffered (what it cost is for admins only); an answer that fails isn't
    // counted, and one whose page closed is still saved
    const { stream, seen } = watch(r.body);
    after(async () => {
      const searched = typeof body.searched === "string" ? body.searched.slice(0, 300) : null;
      await keep(uid, seen, { q: question, style: SAVED_STYLE, searched, admin: auth.admin });
    });
    return new Response(auth.admin ? stream : withoutCost(stream), {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch {
    await refundUse(uid, "answer");
    return updating();
  }
}
