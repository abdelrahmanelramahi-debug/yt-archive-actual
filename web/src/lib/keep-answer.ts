import { refundUse, saveHistory } from "./firebase-admin";
import { lightSource, type Source } from "./mcp-research";

// An answer keeps being written on the brain when the page that asked for it closes. These follow it to
// its end, so it is still in the account's history next time, or not counted if it failed.

const BRAIN_URL = process.env.BRAIN_URL || "http://127.0.0.1:8000";
const BRAIN_KEY = process.env.BRAIN_KEY || "";

export type Seen = { job: string | null; end: "done" | "empty" | "error" | null };

// Passes an answer's stream through untouched, noting its job and how it ended.
export function watch(body: ReadableStream<Uint8Array>): { stream: ReadableStream<Uint8Array>; seen: Seen } {
  const dec = new TextDecoder();
  const seen: Seen = { job: null, end: null };
  let tail = "\n";
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        out.enqueue(chunk);
        const text = tail + dec.decode(chunk, { stream: true });
        seen.job ??= text.match(/\nevent: job\ndata: \{"id": ?"([0-9a-f]{8,64})"/)?.[1] ?? null;
        const end = text.match(/\nevent: (done|empty|error)\n/);
        if (end) seen.end = end[1] as Seen["end"];
        tail = text.slice(-120); // an event's name can fall across two chunks
      },
    })
  );
  return { stream, seen };
}

type Asked = { q: string; style?: string; searched: string | null; admin: boolean };

// Once the page has gone: read the job to its end and save the answer under the job's id. The page saves it
// under the same id when it is still there, so it is never in the history twice.
export async function keep(uid: string, seen: Seen, asked: Asked): Promise<void> {
  if (seen.end === "error") return refundUse(uid, "answer");
  if (seen.end || !seen.job) return;
  const r = await fetch(`${BRAIN_URL}/ask/job?id=${seen.job}`, {
    headers: { ...(BRAIN_KEY ? { "X-Brain-Key": BRAIN_KEY } : {}), "X-User-Id": uid },
  });
  if (!r.ok) return;
  let answer = "";
  const sources: Source[] = [];
  for (const block of (await r.text()).split("\n\n")) {
    const m = block.match(/^event: (\w+)\ndata: (.*)$/m);
    if (!m) continue;
    const d = JSON.parse(m[2]);
    if (m[1] === "delta") answer += d.text || "";
    else if (m[1] === "source") sources.push(d);
    else if (m[1] === "error") return refundUse(uid, "answer");
    else if (m[1] === "done" && answer) {
      return saveHistory(
        uid,
        {
          q: asked.q,
          answer,
          sources: sources.map(lightSource),
          coverage: d.coverage || { moments: 0, videos: 0, channels: 0 },
          cost_usd: asked.admin ? d.cost_usd ?? null : null,
          relevant: (d.relevant || []).map((x: { c: string; s: string }) => ({ c: x.c, s: x.s })),
          style: asked.style || "topical",
          searched: asked.searched,
        },
        seen.job
      );
    }
  }
}
