import { NextRequest, NextResponse } from "next/server";
import { favouritesOrNone, verifyIdToken } from "../../../lib/firebase-admin";
import { effectiveHidden, channelNameOverrides } from "../../../lib/channels";
import { stripCost } from "../../../lib/no-cost";

// Server-side only: fetch the channel list + depth modes from the brain for the pickers.
// Non-admins don't see channels an admin has hidden (actual access is enforced in /api/ask/stream too).
const BRAIN_URL = process.env.BRAIN_URL || "http://127.0.0.1:8000";
const BRAIN_KEY = process.env.BRAIN_KEY || "";

type BrainSpeaker = {
  id: string;
  en: string;
  ar: string;
  person: boolean; // false: a channel's own entry (nobody listed speaks on it, or what is left of a shared one)
  main: string | null;
  covers: Record<string, [number, number]>; // channel slug -> [moments, videos]
};

export async function GET(req: NextRequest) {
  const auth = await verifyIdToken(req.headers.get("authorization"));
  try {
    const r = await fetch(`${BRAIN_URL}/channels`, {
      headers: { ...(BRAIN_KEY ? { "X-Brain-Key": BRAIN_KEY } : {}) },
      cache: "no-store",
    });
    const data = await r.json().catch(() => ({ channels: [], modes: [] }));
    if (!auth?.admin && data && Array.isArray(data.channels)) {
      // Fail open here (the picker only lists names); real content access is gated in /api/ask/stream.
      try {
        const hidden = await effectiveHidden(auth?.uid ?? null);
        if (hidden.size) data.channels = data.channels.filter((c: { slug: string }) => !hidden.has(c.slug));
      } catch {
        /* leave the list as-is on a transient visibility read error */
      }
    }
    // the people to pick from: each with only the channels this account can see, so nobody is listed whose
    // every video is hidden (while an older brain is still up there are none, and the page
    // searches everyone without a picker)
    if (data && Array.isArray(data.speakers) && Array.isArray(data.channels)) {
      const visible = new Set(data.channels.map((c: { slug: string }) => c.slug));
      const names = await channelNameOverrides();
      data.speakers = (data.speakers as BrainSpeaker[]).flatMap((s) => {
        const slugs = Object.keys(s.covers).filter((slug) => visible.has(slug));
        if (!slugs.length) return [];
        const o = s.main ? names[s.main] : undefined; // the admin's name for their main channel is their name
        return [{
          id: s.id,
          person: s.person,
          main: s.main,
          name: s.en,
          en: o?.en || o?.ar || s.en,
          ar: o?.ar || o?.en || s.ar,
          slugs,
          videos: slugs.reduce((n, slug) => n + s.covers[slug][1], 0),
        }];
      });
    }
    // the headline totals count only the channels this account can see (the brain sends per-channel
    // counts; an older brain without them keeps its site-wide totals)
    if (data && Array.isArray(data.channels)) {
      const chs = data.channels as { moments?: unknown; videos?: unknown }[];
      if (chs.every((c) => typeof c.moments === "number" && typeof c.videos === "number")) {
        data.total_moments = chs.reduce((n, c) => n + (c.moments as number), 0);
        data.total_videos = chs.reduce((n, c) => n + (c.videos as number), 0);
      }
    }
    // attach admin name overrides so the picker can show each channel in the viewer's language
    if (data && Array.isArray(data.channels)) {
      const names = await channelNameOverrides();
      if (Object.keys(names).length) {
        data.channels = data.channels.map((c: { slug: string }) => {
          const o = names[c.slug];
          return o ? { ...c, en: o.en, ar: o.ar } : c;
        });
      }
    }
    if (data && auth) data.favourites = await favouritesOrNone(auth.uid, auth.admin);
    return NextResponse.json(auth?.admin ? data : stripCost(data), { status: r.status }); // prices: admins only
  } catch {
    return NextResponse.json({ channels: [], modes: [] }, { status: 502 });
  }
}
