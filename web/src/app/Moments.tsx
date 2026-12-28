"use client";

import { useId, type ReactNode } from "react";
import { useLang } from "../lib/i18n";

// The pieces of a "By scholar" answer that take the reader to the video: the quote card with its video
// underneath, and the ▶ time links that stand in for numbered citations.

type Line = { ts: string | null; text: string };
export type MomentSource = {
  n: number;
  timestamp: string;
  title: string;
  channel: string | null; // who is speaking
  via?: string | null; // the channel it is on, when it isn't their own
  date: string | null;
  url: string;
  context?: Line[];
  citedIdx?: number;
};

const CITE = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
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
function saidAt(quote: string, s: MomentSource): number | null {
  const want = words(quote.split(/…|\.\.\./)[0]).slice(0, 10);
  if (want.length < 3) return null;
  const lines = (s.context ?? []).slice(s.citedIdx ?? 0);
  const said: { w: string; at: number }[] = [];
  lines.forEach((ln, i) => {
    if (!ln.ts) return;
    const from = seconds(ln.ts);
    const next = lines[i + 1]?.ts;
    const span = next ? seconds(next) - from : LAST_LINE;
    const ws = words(ln.text);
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
  return Math.max(seconds(s.timestamp), Math.floor(at) - LEAD_IN);
}

function moment(s: MomentSource, quote: string): { time: string; url: string } {
  const at = saidAt(quote, s);
  if (at === null) return { time: s.timestamp, url: s.url };
  return { time: clock(at), url: s.url.replace(/([?&]t=)\d+/, `$1${at}`) };
}

const Play = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden className="shrink-0">
    <path d="M7 4.6v14.8a1 1 0 0 0 1.5.86l12.2-7.4a1 1 0 0 0 0-1.72L8.5 3.74A1 1 0 0 0 7 4.6Z" />
  </svg>
);

/* A citation as the time it opens. Until its source arrives (a moment behind the text) it holds its place. */
export function TimeLinks({ nums, said, sources }: { nums: number[]; said: string; sources: MomentSource[] }) {
  const { t } = useLang();
  // words quoted in the sentence place the moment more exactly than the passage's start
  const quoted = said.match(/[“"«]([^”"»]+)[”"»][^“"«]*$/)?.[1] ?? "";
  return (
    <span className="ms-1 inline-flex flex-wrap gap-1 align-middle">
      {nums.map((n) => {
        const s = sources.find((x) => x.n === n);
        const box = "inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[12px] font-medium leading-snug tabular-nums text-accent";
        if (!s) return <span key={n} className={`${box} opacity-50`}><Play size={9} /></span>;
        const m = moment(s, quoted);
        return (
          <a
            key={n}
            dir="ltr"
            href={m.url}
            target="_blank"
            rel="noopener noreferrer"
            title={s.title}
            aria-label={`${t("moments.watch", { time: m.time })}: ${s.title}`}
            className={`${box} transition hover:bg-accent hover:text-paper`}
          >
            <Play size={9} />
            {m.time}
          </a>
        );
      })}
    </span>
  );
}

/* The rest of the scholars on a practical question, closed until asked for. The button says who is inside. */
export function MoreScholars({ total, names, open, onToggle, children }: {
  total: number;
  names: string[];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useLang();
  const id = useId();
  return (
    <div className="mt-7">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center gap-3 rounded-xl border border-line bg-raised px-4 py-3 text-start transition hover:border-accent/50 hover:bg-accent/[0.06]"
      >
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block text-[14.5px] font-semibold leading-snug text-accent">
            {open ? t("moments.showFewer") : t("moments.showAll", { n: total })}
          </span>
          {!open && (
            <span dir="auto" className="mt-0.5 block truncate text-[12.5px] leading-snug text-muted">{names.join(" · ")}</span>
          )}
        </span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden className={`shrink-0 text-accent transition-transform ${open ? "rotate-180" : ""}`}>
          <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div id={id}>{open && children}</div>
    </div>
  );
}

/* A scholar's own words with the video they come from. The whole video row is the link. */
export function MomentCard({ lines, sources }: { lines: string[]; sources: MomentSource[] }) {
  const { t } = useLang();
  const all = lines.join("\n");
  const n = parseInt([...all.matchAll(CITE)][0]?.[1] ?? "", 10);
  const [quote, ...rest] = lines.map((l) => l.replace(CITE, "").trim()).filter(Boolean);
  if (!quote) return null;
  // the writer sometimes leaves a quote's number off: then it is the source that holds these words
  const s = n ? sources.find((x) => x.n === n) : sources.find((x) => saidAt(quote, x) !== null);
  const m = s ? moment(s, quote) : null;
  const vid = s?.url.match(/(?:youtu\.be\/|[?&]v=)([\w-]{11})/)?.[1];
  return (
    <figure className="my-4 overflow-hidden rounded-xl border border-line bg-raised">
      <blockquote className="px-4 pb-3.5 pt-3">
        <p dir="auto" className="text-[16.5px] leading-[1.9] text-ink">{quote}</p>
        {rest.length > 0 && (
          <p dir="auto" className="mt-1.5 text-[14px] leading-relaxed text-muted">{rest.join(" ")}</p>
        )}
      </blockquote>
      {s && m && (
        <a
          href={m.url}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex items-center gap-3 border-t border-line p-2.5 transition hover:bg-accent/[0.06]"
        >
          <span className="relative grid h-[54px] w-24 shrink-0 place-items-center overflow-hidden rounded-md bg-line">
            {vid && (
              // eslint-disable-next-line @next/next/no-img-element -- a small remote preview, nothing to optimise
              <img
                src={`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="absolute inset-0 h-full w-full object-cover"
              />
            )}
            <span className="relative grid h-7 w-7 place-items-center rounded-full bg-black/65 text-white transition group-hover:bg-accent">
              <Play size={13} />
            </span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14.5px] font-semibold leading-snug text-accent group-hover:underline">
              {t("moments.watch", { time: m.time })}
            </span>
            {/* the lesson's name in full: an answer often sits in a lesson on something else entirely */}
            <span dir="auto" className="mt-0.5 line-clamp-2 w-fit max-w-full text-[13px] leading-snug text-ink">{s.title}</span>
            <span className="block truncate text-[12px] leading-snug text-muted">
              {/* the heading above names the speaker, so this says where the video is */}
              {[s.via ?? s.channel, s.date].filter(Boolean).join(" · ")}
            </span>
          </span>
        </a>
      )}
    </figure>
  );
}
