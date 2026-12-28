// Where in a video some quoted words are said. The archive keeps speech in lines of about a minute, so
// the time is worked out from how far into their line the words fall, less a few seconds' lead-in.
// Used by the page's "By scholar" answers and by the connector's Research answers.

type Line = { ts?: string | null; text?: string };
type Moment = { timestamp?: string; url?: string; context?: Line[]; citedIdx?: number };

const LEAD_IN = 4; // seconds to start before the words, since their time is an estimate
const LAST_LINE = 60; // a transcript line runs about a minute; used when no line follows it

const seconds = (ts: string) => ts.split(":").reduce((s, p) => s * 60 + (parseInt(p, 10) || 0), 0);

function clock(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// words only, without harakat or the letter forms captions mix up
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/* When the quoted words are said. A source's own time is where its passage starts, which can be a minute
   or more before them (often another question altogether). So find the words in the transcript lines
   from there on, and place them by how far into their line they fall. Null when they aren't found. */
export function saidAt(quote: string, s: Moment): number | null {
  const want = words(quote.split(/…|\.\.\./)[0]).slice(0, 10);
  if (want.length < 3) return null;
  const lines = (s.context ?? []).slice(s.citedIdx ?? 0);
  const said: { w: string; at: number }[] = [];
  lines.forEach((ln, i) => {
    if (!ln.ts) return;
    const from = seconds(ln.ts);
    const next = lines[i + 1]?.ts;
    const span = next ? seconds(next) - from : LAST_LINE;
    const ws = words(ln.text ?? "");
    ws.forEach((w, j) => said.push({ w, at: from + (span * j) / ws.length }));
  });
  let best = 0;
  let at: number | null = null;
  for (let i = 0; i + want.length <= said.length; i++) {
    const hits = want.filter((w, j) => said[i + j].w === w).length;
    if (hits > best) {
      best = hits;
      at = said[i].at;
    }
  }
  if (at === null || best < want.length * 0.7) return null;
  return Math.max(seconds(s.timestamp ?? ""), Math.floor(at) - LEAD_IN);
}

export function moment(s: Moment, quote: string): { time: string; url: string } {
  const at = saidAt(quote, s);
  if (at === null) return { time: s.timestamp ?? "", url: s.url ?? "" };
  return { time: clock(at), url: (s.url ?? "").replace(/([?&]t=)\d+/, `$1${at}`) };
}
