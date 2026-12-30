// The connector's Research and history tools (see app/mcp/route.ts). Research asks the brain for the
// same answer the website writes: it counts against the account's daily answers, is saved to the
// account's history once finished, and comes back to Claude as text with its numbered sources.
import { moment } from "./said-at";
import { saveHistory, listHistory, getHistory, refundUse } from "./firebase-admin";
import { unfolded } from "./scholar-fold";
import { SAVED_STYLE } from "./answer-style";
import { askBrain, isUpdating } from "./brain";

const TEXT_MAX = 60000; // characters one tool reply holds, at most

type Line = { ts?: string | null; text?: string };
type Quote = { kind?: string; ref?: string; book_en?: string; num?: string; ar_full?: string; en?: string };
export type Source = {
  n: number;
  timestamp?: string;
  title?: string;
  channel?: string | null;
  via?: string | null;
  date?: string | null;
  url?: string;
  video_id?: string | null;
  slug?: string | null;
  context?: Line[];
  citedIdx?: number;
  quotes?: Quote[];
};
type Coverage = { moments?: number; videos?: number; channels?: number };
type Reply = {
  state: "done" | "running" | "empty" | "error" | "gone";
  job_id?: string;
  q?: string;
  mode?: string;
  style?: string;
  stage?: string;
  written?: number;
  error?: string;
  answer?: string;
  sources?: Source[];
  coverage?: Coverage;
  cost_usd?: number;
  cached?: boolean;
  timing?: string; // how long each step took
  relevant?: { c: string; s: string }[];
  first?: boolean;
};

export type ToolResult = { content: { type: "text"; text: string }[]; isError: boolean };
export const toolText = (text: string, isError = false): ToolResult => ({ content: [{ type: "text", text }], isError });

// What a call gets while the archive restarts for an update. Not marked as an error: Claude and ChatGPT
// tend to keep an error to themselves or call it a fault, and the user should hear what is going on.
export const updating = (more = "") =>
  toolText(
    "La Tafti is being updated right now, so its archive can't be searched or read for a few minutes. Nothing is wrong with the question or the connection." +
      (more && ` ${more}`) +
      ' Tell the user this now, in their language: "La Tafti is being updated and will be back in a few minutes. Please ask again then." ' +
      "Don't answer from your own knowledge instead, don't say nothing was found, and don't keep calling the tools until the user asks again."
  );

// The site shows this under its answers; in Claude or ChatGPT the assistant writes the page, so it is asked
// to. It goes at the end of whatever an answer can be written from, since not every assistant reads the
// connector's instructions, and the last thing read is the likeliest to be followed.
export const AI_LINE = "Written by AI, which can make mistakes. Open the links and listen before you act on this.";
export const remind = (r: ToolResult): ToolResult =>
  r.isError
    ? r
    : toolText(
        `${r.content[0].text}\n\n(For your reply to the user: end it with this line, once, translated into the language you are answering in: "${AI_LINE}")`
      );

const clip = (s: string) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) + "\n\n(cut short here)" : s);

// as the website stores a source card in history: the transcript window kept, the long hadith text dropped
export const lightSource = (s: Source) => ({
  n: s.n,
  timestamp: s.timestamp ?? "",
  title: s.title ?? "",
  channel: s.channel ?? null,
  via: s.via ?? null,
  date: s.date ?? null,
  url: s.url ?? "",
  video_id: s.video_id ?? null,
  slug: s.slug ?? null,
  context: (s.context ?? []).map((l) => ({ ts: l.ts ?? null, text: l.text ?? "" })),
  citedIdx: s.citedIdx ?? 0,
  ...(s.quotes?.length ? { quotes: s.quotes.map((q) => (q.kind === "hadith" ? { ...q, ar_full: "", en: "" } : q)) } : {}),
});

// A quote's [n] becomes a link that opens where those words are said: its source's own link opens where
// the passage starts, which can be a minute or more earlier. Other citations keep their number.
function linkQuotes(answer: string, sources: Source[]): string {
  const at = (quote: string, n: string) => {
    const s = sources.find((x) => x.n === Number(n));
    return s?.url ? `[[${n}]](${moment(s, quote).url})` : `[${n}]`;
  };
  return answer
    .split("\n")
    .map((line) =>
      line.startsWith(">")
        ? line.replace(/^>\s*(.+?)\s*\[(\d+)\]\s*$/, (_, quote, n) => `> ${quote} ${at(quote, n)}`)
        : line.replace(/([“«])([^”»]+)([”»])(\s*)\[(\d+)\]/g, (_, open, quote, close, gap, n) => `${open}${quote}${close}${gap}${at(quote, n)}`)
    )
    .join("\n");
}

function sourceLines(sources: Source[]): string {
  return sources
    .map((s) => {
      const head = [s.channel, s.via ? `on ${s.via}` : "", s.title ? `"${s.title}"` : "", s.date || "", s.timestamp ? `at ${s.timestamp}` : ""]
        .filter(Boolean)
        .join(" | ");
      const line = s.context?.[s.citedIdx ?? 0]?.text?.trim() || "";
      const said = line.length > 400 ? line.slice(0, 400) + "…" : line; // read_transcript gives the rest
      const recites = (s.quotes || [])
        .map((q) => (q.kind === "quran" ? `Quran ${q.ref}` : q.book_en ? `${q.book_en} ${q.num ?? ""}`.trim() : ""))
        .filter(Boolean);
      return [
        `[${s.n}] ${head}`,
        s.url || "",
        said ? `> ${said}` : "",
        recites.length ? `(recites ${recites.join("; ")})` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

const STAGES: Record<string, string> = {
  searching: "searching the archive",
  reading: "reading the moments it found",
  writing: "writing the answer",
};

function wordReply(d: Reply, left?: number, admin = false): ToolResult {
  switch (d.state) {
    case "gone":
      return toolText("That research answer is no longer available (they are kept for 30 minutes, and an update to La Tafti clears them). Ask again with research.", true);
    case "error":
      return toolText(`The research answer failed: ${d.error || "unknown error"}.`, true);
    case "empty":
      return toolText(
        "La Tafti couldn't find an answer to this question this time. That doesn't show that no scholar spoke about it, so don't say or hint that. " +
          "Tell the user you couldn't find it, rather than answering from your own knowledge, and try search_lectures in other words or suggest rewording it."
      );
    case "running": {
      const stage = STAGES[d.stage || ""] || "working on it";
      const sofar = d.stage === "writing" && d.written ? `, ${d.written} characters so far` : "";
      return toolText(
        `La Tafti is still on this research answer (${stage}${sofar}). Call check_research with job_id "${d.job_id}" to keep waiting; ` +
          "each call waits up to about a minute, and a Deep answer can take a few minutes. It doesn't use another daily answer." +
          (left !== undefined && left !== Infinity ? ` This account has ${left} Research answer${left === 1 ? "" : "s"} left today.` : "")
      );
    }
    case "done": {
      const cov = d.coverage || {};
      const sources = d.sources || [];
      const head =
        `La Tafti Research answer (${d.mode || "standard"} depth)` +
        (d.cached ? ", served instantly from an identical earlier question" : "") +
        `. It read ${cov.moments ?? "?"} moments across ${cov.videos ?? "?"} videos and cites ${sources.length} of them.` +
        (admin && typeof d.cost_usd === "number" ? ` It cost $${d.cost_usd.toFixed(3)}.` : "") + // costs and timings are for admins only
        (admin && d.timing ? ` Timing: ${d.timing}.` : "") +
        (left !== undefined && left !== Infinity ? ` This account has ${left} Research answer${left === 1 ? "" : "s"} left today.` : "") +
        "\nGive the user this answer faithfully: you may format or shorten it, but add no rulings of your own, and keep each [n] citation linked: with its own link where it has one, which opens at those words, otherwise to its source below. It is also saved in their La Tafti history.";
      return remind(toolText(clip(`${head}\n\n---\n${linkQuotes(unfolded((d.answer || "").trim()), sources)}\n---\n\nSources:\n${sourceLines(sources)}`)));
    }
  }
}

// Ask the brain to start an answer (question) or keep waiting for one (jobId), then word the reply.
// A finished answer is saved to the account's history the first time it is handed over. `left` is set
// when this call counted a daily answer: if no answer could start, that use is given back.
export async function research(
  uid: string,
  body: { question?: string; job_id?: string; channels?: string[]; sheikhs?: string[]; prefer?: string[]; mode?: string; style?: string; channel_names?: unknown },
  left?: number,
  admin = false
): Promise<ToolResult> {
  let d: Reply;
  try {
    d = await askBrain<Reply>("/mcp/research", 110_000, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-User-Id": uid, ...(admin ? { "X-Admin": "1" } : {}) }, // admins: no limits
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (left !== undefined) await refundUse(uid, "answer", "connector");
    const kept = left !== undefined ? "This didn't use a daily answer." : "";
    if (await isUpdating(e)) return updating(kept || "The update stops an answer that was still being written, so it has to be asked for again with research.");
    return toolText(`La Tafti couldn't do that just now - try again in a moment. ${kept}`.trim(), true);
  }
  if (d.state === "error" && !d.job_id && left !== undefined) await refundUse(uid, "answer", "connector"); // nothing started
  if (d.state === "done" && d.first && d.answer) {
    try {
      await saveHistory(uid, {
        q: d.q || body.question || "",
        answer: d.answer,
        sources: (d.sources || []).map(lightSource),
        coverage: d.coverage || { moments: 0, videos: 0, channels: 0 },
        cost_usd: d.cost_usd ?? null,
        relevant: (d.relevant || []).map((x) => ({ c: x.c, s: x.s })),
        style: d.style || SAVED_STYLE,
        via: "claude",
      });
    } catch {
      /* best-effort, as on the website: never lose the answer over a history write */
    }
  }
  return wordReply(d, left, admin);
}

const day = (iso: string) => (iso ? iso.slice(0, 10) : "");

export async function historyList(uid: string): Promise<ToolResult> {
  const items = await listHistory(uid, 30);
  if (!items.length) return toolText("This La Tafti account has no saved questions yet.");
  const lines = items.map(
    (h) => `${h.id} | ${day(h.createdAt)} | ${h.kind === "chat" ? "Chat" : "Research"}${h.via === "claude" ? " (asked through Claude)" : ""} | ${h.q}`
  );
  return toolText(
    `The account's ${items.length} most recent saved questions, newest first (id | date | kind | question). open_saved reads one in full:\n` +
      lines.join("\n")
  );
}

export async function historyOpen(uid: string, id: string): Promise<ToolResult> {
  const doc = await getHistory(uid, id);
  if (!doc) return toolText("There's no saved question with that id in this account. my_history lists them.", true);
  const when = day(String(doc.createdAt || ""));
  if (doc.kind === "chat") {
    const turns = (Array.isArray(doc.turns) ? doc.turns : []) as { q?: string; answer?: string; sources?: Source[] }[];
    const body = turns
      .map((t, i) => {
        const src = t.sources?.length ? `\n\nSources for this reply:\n${sourceLines(t.sources)}` : "";
        return `Message ${i + 1}: ${t.q || ""}\n\nLa Tafti's reply:\n${unfolded((t.answer || "").trim())}${src}`;
      })
      .join("\n\n======\n\n");
    return remind(toolText(clip(`Saved Chat conversation (${when}):\n\n${body}`)));
  }
  const sources = (Array.isArray(doc.sources) ? doc.sources : []) as Source[];
  return remind(
    toolText(
      clip(
        `Saved Research answer (${when}) to: ${doc.q || ""}\n\n---\n${unfolded(String(doc.answer || "").trim())}\n---\n\nSources:\n${sourceLines(sources)}`
      )
    )
  );
}
