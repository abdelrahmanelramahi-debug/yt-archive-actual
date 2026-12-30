import { NextResponse, connection } from "next/server";
import planned from "../../../lib/planned-update.json";

// Is the brain up? While it restarts for an update (a few minutes after each change goes live) it
// can't search, and the page shows an "updating" notice instead of failing questions.
//
// Before a Publish, planned-update.json announces it while search still works: `until` is when to stop
// saying so at the latest, and `moments` the number the brain holds before it. The new data has another
// number, so the notice goes by itself once it's live. An empty `until` announces nothing.
const BRAIN_URL = process.env.BRAIN_URL || "http://127.0.0.1:8000";

export async function GET() {
  await connection(); // checked fresh on every request, never prerendered
  let up = false;
  let soon = false;
  let moments = 0; // sent too, so whoever plans the next update can read the number here
  try {
    const r = await fetch(`${BRAIN_URL}/health`, { cache: "no-store", signal: AbortSignal.timeout(6000) });
    const d = (await r.json()) as { ready?: boolean; moments?: number };
    up = r.ok && d.ready === true;
    moments = d.moments ?? 0;
    soon = up && Date.now() < (Date.parse(planned.until) || 0) && moments === planned.moments;
  } catch {
    up = false;
  }
  return NextResponse.json({ up, soon, moments }, { headers: { "Cache-Control": "no-store" } });
}
