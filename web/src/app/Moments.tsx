"use client";

import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { useLang } from "../lib/i18n";
import { moment, saidAt, type Place } from "../lib/said-at";
import { MOVED } from "../lib/scholar-fold";

// The pieces of a "By scholar" answer that take the reader to the video: the quote card with its video
// underneath, and the ▶ time links that stand in for numbered citations.

/* A video's title; one that is only a number ("39") says what it is. */
export const titled = (title: string, t: (k: string, v?: Record<string, string | number>) => string) =>
  /\p{L}/u.test(title) ? title : t("title.numbered", { title: title.trim() });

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
  at?: Place;
};

// A speaker's or channel's name in the interface language (sources carry the English one).
export const NameContext = createContext<(name: string) => string>((n) => n);

// "Uploaded Oct 2023": the date is the video's, and many of these lessons are far older than it.
export function useUploaded() {
  const { lang, t } = useLang();
  return (date: string | null) => {
    const d = date ? new Date(`${date.slice(0, 10)}T00:00:00Z`) : null;
    if (!d || isNaN(+d)) return "";
    return t("moments.uploaded", {
      date: d.toLocaleDateString(lang === "ar" ? "ar-u-nu-latn" : "en-GB", { month: "short", year: "numeric", timeZone: "UTC" }),
    });
  };
}

const CITE = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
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
    <span className="inline-flex flex-wrap gap-1 align-middle">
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
            className={`${box} relative transition after:absolute after:-inset-x-0.5 after:-inset-y-2 hover:bg-accent hover:text-paper`}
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
            <span dir="auto" className="mt-0.5 block text-[12.5px] leading-snug text-muted">{names.join(" · ")}</span>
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

/* The first moments found, to watch while the answer is still being written. They were picked quickly, so
   they are marked as not checked yet, and the answer takes their place. */
export type Clip = MomentSource & { words: string };
export function EarlyClips({ clips }: { clips: Clip[] }) {
  const { t } = useLang();
  const name = useContext(NameContext);
  if (!clips.length) return null;
  return (
    <section className="fade-up mt-8" aria-label={t("clips.title")}>
      <h3 className="font-serif text-[15px] font-medium text-ink">{t("clips.title")}</h3>
      <p className="mt-0.5 text-[13px] text-muted">{t("clips.note")}</p>
      {clips.map((c) => (
        <div key={c.url} className="mt-4">
          <p dir="auto" className="text-[14px] font-semibold text-ink">{c.channel && name(c.channel)}</p>
          <MomentCard lines={[`${c.words} [${c.n}]`]} sources={[c]} />
        </div>
      ))}
    </section>
  );
}

/* A scholar's own words with the video they come from. The whole video row is the link. */
export function MomentCard({ lines, sources }: { lines: string[]; sources: MomentSource[] }) {
  const { t } = useLang();
  const name = useContext(NameContext);
  const uploaded = useUploaded();
  const moved = lines[0]?.startsWith(MOVED);
  const all = lines.join("\n");
  const n = parseInt([...all.matchAll(CITE)][0]?.[1] ?? "", 10);
  const [quote, ...rest] = lines.map((l) => l.replace(MOVED, "").replace(CITE, "").trim()).filter(Boolean);
  if (!quote) return null;
  // the writer sometimes leaves a quote's number off: then it is the source that holds these words
  const s = n ? sources.find((x) => x.n === n) : sources.find((x) => saidAt(quote, x) !== null);
  const m = s ? moment(s, quote) : null;
  const vid = s?.url.match(/(?:youtu\.be\/|[?&]v=)([\w-]{11})/)?.[1];
  // the quote that opened the answer: his section only points back to it
  if (moved)
    return s && m ? (
      <p className="my-3 text-[0.85rem] text-muted">
        {t("moments.above")}{" "}
        <a href={m.url} target="_blank" rel="noopener noreferrer" className="inline-block font-medium text-accent hover:underline">
          {t("moments.watch", { time: m.time })}
        </a>
      </p>
    ) : null;
  return (
    <figure className="my-4 overflow-hidden rounded-xl border border-line bg-raised">
      <blockquote className="px-4 pb-3.5 pt-3">
        <p dir="auto" className="text-[1.03rem] leading-[1.9] text-ink">{quote}</p>
        {rest.length > 0 && (
          <p dir="auto" className="mt-1.5 text-[0.875rem] leading-relaxed text-muted">{rest.join(" ")}</p>
        )}
      </blockquote>
      {s && m && (
        <div className="flex items-stretch border-t border-line">
        <a
          href={m.url}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex min-w-0 flex-1 items-center gap-3 p-2.5 transition hover:bg-accent/[0.06]"
        >
          <span className="relative grid h-[54px] w-24 shrink-0 sm:h-[81px] sm:w-36 place-items-center overflow-hidden rounded-md bg-line">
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
            <span dir="auto" className="mt-0.5 line-clamp-3 w-fit max-w-full sm:line-clamp-2 text-[13px] leading-snug text-ink">{titled(s.title, t)}</span>
            <span className="block text-[12px] leading-snug text-muted">
              {/* the heading above names the speaker, so this says where the video is */}
              <bdi>{name(s.via ?? s.channel ?? "")}</bdi>
              {s.date && <> · <bdi>{uploaded(s.date)}</bdi></>}
            </span>
          </span>
        </a>
        <ShareButton text={[`“${quote}”`, rest.join(" "), [s.channel && name(s.channel), s.title].filter(Boolean).join(" · "), `${t("moments.watch", { time: m.time })}: ${m.url}`].filter(Boolean).join("\n\n")} />
        </div>
      )}
    </figure>
  );
}

/* What a "By scholar" answer opens with: the first scholar's words and their video. While the answer is still
   being written it holds the place, so the text below doesn't jump when the card arrives. */
export function LeadCard({ lead, sources }: { lead: { name: string; quote: string[] } | null; sources: MomentSource[] }) {
  if (!lead)
    return (
      <div aria-hidden className="mb-6 animate-pulse">
        <div className="h-5 w-40 rounded bg-line" />
        <div className="my-4 h-[290px] rounded-xl border border-line bg-raised sm:h-[220px]" />
      </div>
    );
  return (
    <section className="mb-6">
      <p dir="auto" className="font-serif text-[1.05rem] font-medium leading-snug text-ink">{lead.name}</p>
      <MomentCard lines={lead.quote} sources={sources} />
    </section>
  );
}

/* Sends a scholar's words with the link to the moment: the phone's own share sheet, or a copy elsewhere. */
function ShareButton({ text }: { text: string }) {
  const { t } = useLang();
  const [copied, setCopied] = useState(false);
  async function share() {
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ text }).catch(() => {}); // closed without sharing
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  }
  return (
    <button
      type="button"
      onClick={share}
      aria-label={t("moments.share")}
      title={t("moments.share")}
      className="grid w-11 shrink-0 place-items-center text-muted transition hover:bg-accent/[0.06] hover:text-accent"
    >
      {copied ? (
        <span role="status" className="text-[11px] font-medium text-accent">{t("claude.copied")}</span>
      ) : (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path d="M12 15V4m0 0L8 8m4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}
