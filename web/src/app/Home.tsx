"use client";

import Link from "next/link";
import { Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { collection, addDoc, deleteDoc, doc, onSnapshot, query, orderBy, limit, serverTimestamp, setDoc, updateDoc, getDoc } from "firebase/firestore";
import { useAuth, signOutUser, idToken } from "../lib/auth";
import { useLang, LangToggle, type Lang } from "../lib/i18n";
import { db } from "../lib/firebase";
import SignIn from "./SignIn";
import UpdatePopup from "./UpdatePopup";
import ClaudePanel from "./ClaudePanel";
import { useArchiveStatus, StatusBanner } from "./ArchiveStatus";
import { EarlyClips, LeadCard, MomentCard, MoreScholars, NameContext, TimeLinks, titled, useUploaded, type Clip } from "./Moments";
import { leadQuote, scholarNames, splitScholars, unfolded } from "../lib/scholar-fold";
import { placeQuotes, type Place } from "../lib/said-at";
import { useDialog } from "../lib/use-dialog";
import { accountId } from "../lib/account-id";

const DAILY_CAP = 20; // free answers per user per day (keep in sync with the server's cap)
const GUEST_CAP = 2; // free questions for a guest (anonymous) before they're asked to sign up
const CHAT_CAP = 30; // chat messages per user per day (keep in sync with the server's CHAT_CAP)
const GUEST_CHAT_CAP = 5;
const MCP_CAP = 200; // Claude-connector searches per account per day (keep in sync with the server's MCP_CAP)
// typical cost of one chat message per depth (no read-everything step, so far below a Research answer)
const CHAT_USD: Record<string, number> = { quick: 0.02, standard: 0.03, deep: 0.05 };
const CHAT_KEEPS: Record<string, string> = { quick: "~60", standard: "~150", deep: "~300" };

// one saved item in the user's history: a Research question+answer, or (kind "chat") a whole Chat
// conversation, whose `q` is its first message and `turns` its exchanges
type ChatDoc = {
  id: string;
  q: string;
  answer: string;
  sources: Source[];
  coverage: Coverage;
  cost_usd?: number | null;
  style?: string;
  relevant?: Ref[];
  kind?: "chat";
  turns?: Turn[];
  searched?: string | null; // whose talks were searched, when not everyone's
  partial?: boolean; // the connection was lost before it was whole
  createdAt?: { toMillis?: () => number } | null;
  heading?: boolean; // only its heading is here: open it by its address
};

// archive videos whose titles matched a Chat message, grouped into series (listed as links)
type VideoGroup = { channel: string; title: string; count: number; videos: { n: number | null; title: string; date: string; url: string }[] };

// one exchange in a Chat conversation
type Turn = {
  q: string;
  answer: string;
  sources: Source[];
  videos?: VideoGroup[];
  style?: string; // "moments" when it is a "By scholar" answer the conversation goes on from
  coverage?: Coverage;
  cost_usd?: number | null;
  status?: "loading" | "streaming" | "done" | "error";
  stage?: string;
  error?: string;
};

// how an answer is written: by point, as quotes, or scholar by scholar with the moments to watch
type AnswerStyle = "topical" | "verbatim" | "moments";
const asStyle = (s?: string): AnswerStyle => (s === "verbatim" || s === "moments" ? s : "topical");

type Line = { ts: string | null; text: string };
type Source = {
  n: number;
  timestamp: string;
  title: string;
  channel: string | null; // who is speaking (a channel's name when that isn't one person)
  via?: string | null; // the channel it is on, when it isn't their own
  date: string | null;
  url: string;
  video_id?: string | null; // lets the card fetch the whole video's transcript on demand
  slug?: string | null; // channel slug (set for keyword channels, so the brain reads the right db)
  context?: Line[]; // a short window of surrounding transcript
  citedIdx?: number; // which line in `context` is the cited moment
  at?: Place; // where the words the answer quotes are said (placeQuotes)
  quotes?: Quote[]; // Quran verses / hadith whose wording this moment matches
};
type Quote =
  | { kind: "quran"; ref: string; sura_en: string; sura_ar: string; ar: string; url: string }
  | {
      kind: "hadith";
      book: string;
      book_en: string;
      book_ar: string;
      num: string;
      ar: string; // the matched words, with harakat
      ar_full?: string;
      en?: string;
      grades?: { by: string; grade: string }[];
      also?: { book_en: string; book_ar: string; num: string }[];
    };
type Coverage = { moments: number; videos: number; channels: number };
// a moment the reader judged relevant to the question (cited or not): its chunk id + channel slug
type Ref = { c: string; s: string };
type Moment = { title: string; channel: string | null; date: string | null; timestamp: string; url: string; text: string };
type Answer = {
  q: string;
  empty?: boolean;
  answer: string | null;
  sources: Source[];
  coverage: Coverage;
  cost_usd?: number;
  cached?: boolean; // the brain served a saved answer to the same question: free, instant
  relevant?: Ref[]; // every moment that addresses the question, for "download all relevant moments"
  error?: string;
  partial?: boolean; // the connection was lost for good before it was whole
};
const EMPTY_COV: Coverage = { moments: 0, videos: 0, channels: 0 };

// An answer being written: what has arrived so far, how many of its events (`seen`), and the brain
// job to reconnect to if the connection drops. `run` says which question it belongs to (see answerRun).
type StreamState = { run: number; text: string; style: AnswerStyle; acc: string; srcs: Source[]; gotDelta: boolean; seen: number; jobId: string | null; searched: string | null };

// The answer in progress, kept so a page the phone reloaded can reconnect to it.
type Pending = { id: string; q: string; uid: string; t: number; style?: AnswerStyle; searched?: string | null };
const PENDING_KEY = "pendingAnswer";
function savePending(p: Pending) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(p));
  } catch {
    /* storage blocked: reconnecting still works while the page stays open */
  }
}
function readPending(): Pending | null {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null");
    return p && typeof p.id === "string" && typeof p.q === "string" ? p : null;
  } catch {
    return null;
  }
}
// With an id, only that answer is forgotten: a newer question's stays.
function clearPending(id?: string | null) {
  try {
    if (id && readPending()?.id !== id) return;
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}
// Resolves once the page is in front again (immediately if it already is).
function whenVisible(): Promise<void> {
  if (typeof document === "undefined" || document.visibilityState === "visible") return Promise.resolve();
  return new Promise((res) => {
    const on = () => {
      if (document.visibilityState === "visible") {
        document.removeEventListener("visibilitychange", on);
        res();
      }
    };
    document.addEventListener("visibilitychange", on);
  });
}

// The brain keeps an answer's job for half an hour, so a page that lost its connection keeps trying that long.
const RECONNECT_FOR = 25 * 60 * 1000;

// Reconnects to an answer being written, from the events already seen. Waits longer between tries, and tries
// at once when the device is back online. Null when the job is gone or there is no point in going on.
async function rejoin(jobId: string, seen: number, since: number, tries: number): Promise<ReadableStream<Uint8Array> | null> {
  let refused = 0;
  for (let n = tries; Date.now() - since < RECONNECT_FOR; n++) {
    await whenVisible();
    await new Promise<void>((res) => {
      const done = () => {
        clearTimeout(id);
        window.removeEventListener("online", done);
        res();
      };
      const id = setTimeout(done, n === 0 ? 250 : Math.min(1500 * 1.4 ** (n - 1), 10_000));
      window.addEventListener("online", done);
    });
    try {
      const token = await idToken();
      const r = await fetch(`/api/ask/job?id=${jobId}&after=${seen}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (r.status === 404) return null; // the brain restarted, or the answer is too old to fetch
      if (r.ok && r.body) return r.body;
      if (r.status < 500 && ++refused >= 5) return null;
    } catch {
      /* still offline: try again */
    }
  }
  return null;
}

// What this device last used, so a reload keeps it.
function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked */
  }
}

// Every saved answer has its own address on this page (?a=<id>), so Back, reload and bookmarks work. It opens
// only for the account that asked.
const addressOf = (id: string | null) => (id ? `/?a=${encodeURIComponent(id)}` : "/");
const openId = () => new URLSearchParams(window.location.search).get("a");

// Read one connection's Server-Sent Events, handing each (event, data) to `on`. Resolves true once
// `on` says the answer is finished, false if the connection closed first. Keep-alive comments skip.
async function readEvents(body: ReadableStream<Uint8Array>, on: (ev: string, obj: Record<string, unknown>) => boolean): Promise<boolean> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return false;
    buf += dec.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let ev = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) ev = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(data);
      } catch {
        continue;
      }
      if (on(ev, obj)) {
        reader.cancel().catch(() => {});
        return true;
      }
    }
  }
}

// A source as saved in history: the transcript window + cited line stay (so a reopened chat shows its
// transcripts); the whole hadith and its English stay out.
function lightSource(s: Source, withContext = true) {
  return {
    n: s.n,
    timestamp: s.timestamp,
    title: s.title,
    channel: s.channel ?? null,
    via: s.via ?? null,
    date: s.date ?? null,
    url: s.url,
    video_id: s.video_id ?? null,
    slug: s.slug ?? null,
    context: withContext ? (s.context ?? []).map((l) => ({ ts: l.ts ?? null, text: l.text })) : [],
    citedIdx: s.citedIdx ?? 0,
    ...(s.quotes?.length ? { quotes: s.quotes.map((q) => (q.kind === "hadith" ? { ...q, ar_full: "", en: "" } : q)) } : {}),
  };
}

type Channel = { slug: string; name: string; kind: string; en?: string; ar?: string; videos?: number; shared?: boolean };
// someone to search: a person, or (person: false) a channel that isn't one person's
type Speaker = { id: string; person: boolean; main: string | null; name: string; en?: string; ar?: string; slugs: string[]; videos: number };
type Mode = { id: string; label: string; usd?: number }; // usd reaches admins only

// A channel's display name in the current interface language: the admin override for that language,
// then the other language's override, then the brain's own name.
function channelName(c: { name: string; en?: string; ar?: string }, lang: Lang): string {
  const pick = lang === "ar" ? c.ar || c.en : c.en || c.ar;
  return (pick || c.name || "").trim() || c.name;
}

// A name as typed in the picker's search box, loosely: case, harakat, Arabic letter forms and spaces ignored.
function foldName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\s\-'’.]/g, "");
}

// Admin name-override map helpers: drop blank entries, and a stable string for change detection.
type NameMap = Record<string, { en?: string; ar?: string }>;
function cleanNames(n: NameMap): NameMap {
  const out: NameMap = {};
  for (const slug of Object.keys(n)) {
    const en = (n[slug]?.en || "").trim();
    const ar = (n[slug]?.ar || "").trim();
    if (en || ar) out[slug] = { ...(en ? { en } : {}), ...(ar ? { ar } : {}) };
  }
  return out;
}
function normNames(n: NameMap): string {
  const c = cleanNames(n);
  const sorted: NameMap = {};
  for (const k of Object.keys(c).sort()) sorted[k] = c[k];
  return JSON.stringify(sorted);
}

// Typical cost of one deluxe answer, shown up front so nobody is surprised by the bill.
const TYPICAL_COST = 0.08;

// Prices are shown to visitors in AED (UAE dirham), converted from the USD the brain reports.
const AED_PER_USD = 3.6725; // fixed USD peg
const aed = (usd: number) => `AED ${(usd * AED_PER_USD).toFixed(2)}`;

// Hero counts: the real totals, floored to a clean increment with a "+" so they never overstate
// and bump up a step as the archive grows.
function heroVideos(n: number): string {
  if (n >= 1000) return (Math.floor(n / 1000) * 1000).toLocaleString() + "+";
  return n.toLocaleString();
}
function heroMoments(n: number): string {
  if (n >= 1_000_000) {
    const m = Math.floor(n / 100_000) / 10; // headline figure, floored to 100k (e.g. 1.98M -> 1.9M+)
    return (Number.isInteger(m) ? m.toString() : m.toFixed(1)) + "M+";
  }
  if (n >= 1000) return Math.round(n / 1000).toLocaleString() + "K+";
  return n.toLocaleString();
}

// keys into the i18n dictionary — the shown + asked text follows the interface language
const EX_KEYS = ["ex.1", "ex.2", "ex.3"];

const STAGE_KEYS = ["stage.1", "stage.2", "stage.3", "stage.4"];
// map the brain's streaming status events onto the stage copy above
const STAGE_IDX: Record<string, number> = { searching: 1, reading: 2, writing: 3 };

// La Tifti wordmark — the uploaded logo, recoloured per theme via a CSS mask.
function Wordmark() {
  return <span className="logo-mark shrink-0" role="img" aria-label="La Tafti" />;
}

const THEMES = [{ id: "light" }, { id: "sepia" }, { id: "dark" }, { id: "system" }];

function applyTheme(choice: string) {
  const t =
    choice === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : choice;
  const el = document.documentElement;
  el.setAttribute("data-theme", t);
  el.setAttribute("data-theme-choice", choice);
}

function ThemeIcon({ id }: { id: string }) {
  const p = { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (id === "light")
    return (
      <svg {...p} aria-hidden>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    );
  if (id === "dark")
    return (
      <svg {...p} aria-hidden>
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
    );
  if (id === "system")
    return (
      <svg {...p} aria-hidden>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </svg>
    );
  // sepia
  return (
    <svg {...p} aria-hidden>
      <path d="M12 3s6 5.7 6 10a6 6 0 0 1-12 0c0-4.3 6-10 6-10Z" />
    </svg>
  );
}

// Display selector: Light / Sepia / Dark / System, remembered in localStorage.
function ThemeSelector() {
  const { t: tr } = useLang();
  const [choice, setChoice] = useState("system");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setChoice(document.documentElement.getAttribute("data-theme-choice") || "system");
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (choice !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = () => applyTheme("system");
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, [choice]);

  function pick(c: string) {
    setChoice(c);
    try {
      localStorage.setItem("theme", c);
    } catch {
      /* ignore */
    }
    applyTheme(c);
    setOpen(false);
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`${tr("sidebar.theme")}: ${tr(`theme.${choice}`)}`}
        className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted transition hover:border-line2 hover:text-ink"
      >
        <ThemeIcon id={choice} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-36 rounded-xl border border-line bg-raised p-1 shadow-[0_16px_40px_-16px_rgba(0,0,0,0.3)]">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => pick(t.id)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition ${
                choice === t.id ? "text-accent" : "text-muted hover:bg-paper hover:text-ink"
              }`}
            >
              <ThemeIcon id={t.id} />
              {tr(`theme.${t.id}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Depth selector: Quick / Standard / Deep (admins also see each one's typical cost).
function ModePicker({ modes, mode, onChange, showCost = false }: { modes: Mode[]; mode: string; onChange: (id: string) => void; showCost?: boolean }) {
  const { t } = useLang();
  if (!modes.length) return null;
  return (
    <div className="inline-flex shrink-0 rounded-lg border border-line bg-raised/60 p-0.5 text-[12px]">
      {modes.map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => onChange(m.id)}
          aria-pressed={mode === m.id}
          title={showCost ? `${t(`mode.${m.id}`)} — about ${aed(m.usd ?? 0)} per answer` : t(`mode.${m.id}`)}
          className={`whitespace-nowrap rounded-md px-2.5 py-1 transition ${mode === m.id ? "bg-accent/12 font-medium text-accent" : "text-faint hover:text-ink"}`}
        >
          {t(`mode.${m.id}`)}
        </button>
      ))}
    </div>
  );
}

const FAVOURITES_MAX = 5; // as in lib/firebase-admin.ts, which this page can't import

// Who to search. Everyone by default; picking a sheikh covers all their videos, on their own channel and on
// the shared ones they appear on. What isn't one person's (a dawah channel, the few videos on a shared
// channel that name nobody we list) is picked as a channel, in its own group underneath.
function SpeakerPicker({
  speakers,
  channels,
  selected,
  onChange,
  favourites,
  onStar,
  compact,
  dropUp = true,
}: {
  speakers: Speaker[];
  channels: Channel[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  favourites: string[]; // the scholars this account starred: first in its answers, and at the top here
  onStar: (id: string) => void;
  compact?: boolean;
  dropUp?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const [place, setPlace] = useState({ left: 0, width: 320 });
  const ref = useRef<HTMLDivElement>(null);
  const { lang, t } = useLang();
  const all = selected.size === speakers.length;
  const only = selected.size === 1 ? speakers.find((s) => selected.has(s.id)) : undefined;
  const label = all
    ? t("speakers.all")
    : selected.size === 0
      ? t("speakers.none")
      : only
        ? channelName(only, lang)
        : t("speakers.some", { n: selected.size, total: speakers.length });

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // the list opens from the button's left edge, shifted as needed to stay on a phone's screen
  function openOrClose() {
    const x = ref.current?.getBoundingClientRect().left ?? 0;
    const room = document.documentElement.clientWidth - 32;
    const width = Math.min(320, room);
    setPlace({ left: Math.max(16, Math.min(x, 16 + room - width)) - x, width });
    setOpen((o) => !o);
  }

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  }

  const bySlug = new Map(channels.map((c) => [c.slug, c]));
  // the line under a name: where the videos are, when that isn't simply their own channel
  function whereOf(s: Speaker): string {
    if (!s.person) {
      const ch = bySlug.get(s.slugs[0]);
      return ch?.videos && ch.videos > s.videos ? t("speakers.others") : "";
    }
    const shared = s.slugs.filter((slug) => bySlug.get(slug)?.shared);
    if (!shared.length) return "";
    const names = shared.map((slug) => channelName(bySlug.get(slug)!, lang));
    return [...(shared.length < s.slugs.length ? [t("speakers.own")] : []), ...names].join(" · ");
  }
  const want = foldName(find);
  const shown = speakers
    .filter((s) => !want || [s.name, s.en, s.ar].some((n) => foldName(n || "").includes(want)))
    .sort((a, b) => b.videos - a.videos);
  const starred = favourites.filter((id) => speakers.some((s) => s.id === id));
  const full = starred.length >= FAVOURITES_MAX;
  const groups = [
    { key: "speakers.starred", list: starred.flatMap((id) => shown.filter((s) => s.id === id)) },
    { key: "speakers.people", list: shown.filter((s) => s.person && !starred.includes(s.id)) },
    { key: "speakers.channels", list: shown.filter((s) => !s.person) },
  ].filter((g) => g.list.length);

  return (
    <div className="relative" ref={ref}>
      {compact ? (
        <button
          type="button"
          onClick={openOrClose}
          aria-label={`${t("speakers.who")}: ${label}`}
          aria-expanded={open}
          title={label}
          className={`flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-xl border bg-raised/70 transition hover:border-line2 ${
            all ? "border-line text-muted" : "border-accent/60 px-2.5 text-accent"
          }`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="M4 7h16M7 12h10M10 17h4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          </svg>
          {!all && <span dir="auto" className="max-w-[10rem] truncate text-[13px] font-medium">{label}</span>}
        </button>
      ) : (
        <button
          type="button"
          onClick={openOrClose}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-raised/70 px-3 py-1.5 text-[13px] font-medium text-ink transition hover:border-line2"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden className="text-muted">
            <path d="M4 7h16M7 12h10M10 17h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <span dir="auto">{label}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className="text-faint">
            <path d={dropUp ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {open && (
        <div
          style={place}
          className={`absolute z-30 max-h-80 overflow-auto rounded-xl border border-line bg-raised p-1.5 ${
            dropUp
              ? "bottom-full mb-1.5 shadow-[0_-16px_40px_-16px_rgba(35,33,27,0.4)]"
              : "top-full mt-1.5 shadow-[0_16px_40px_-16px_rgba(35,33,27,0.4)]"
          }`}
        >
          <input
            type="search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder={t("speakers.find")}
            aria-label={t("speakers.find")}
            dir="auto"
            className="mb-1 w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-base text-ink outline-none placeholder:text-faint focus:border-accent sm:text-sm"
          />
          <div className="flex items-center justify-between px-2 py-1 text-xs">
            {all ? (
              <button type="button" className="font-medium text-accent hover:underline" onClick={() => onChange(new Set())}>
                {t("channels.deselectAll")}
              </button>
            ) : (
              <>
                <button type="button" className="font-medium text-accent hover:underline" onClick={() => onChange(new Set(speakers.map((s) => s.id)))}>
                  {t("channels.selectAll")}
                </button>
                <button type="button" className="text-muted hover:text-ink" onClick={() => onChange(new Set())}>
                  {t("channels.clear")}
                </button>
              </>
            )}
          </div>
          <p className="px-2 pb-1 pt-0.5 text-[11px] leading-snug text-muted">
            {full ? t("speakers.starFull", { n: FAVOURITES_MAX }) : t("speakers.starHint")}
          </p>
          {groups.length === 0 && <p className="px-2 py-3 text-sm text-faint">{t("speakers.noMatch")}</p>}
          {groups.map((g) => (
            <div key={g.key}>
              <p className="px-2 pb-0.5 pt-2 text-[11px] font-medium text-faint">{t(g.key)}</p>
              {g.list.map((s) => {
                const where = whereOf(s);
                return (
                  <div key={s.id} className="flex items-center rounded-lg hover:bg-paper">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2 py-1.5">
                      <input
                        type="checkbox"
                        checked={selected.has(s.id)}
                        onChange={() => toggle(s.id)}
                        className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink" dir="auto">
                          {channelName(s, lang)}
                        </span>
                        {where && (
                          <span className="block truncate text-[11px] text-faint" dir="auto">
                            {where}
                          </span>
                        )}
                      </span>
                    </label>
                    {s.person && (
                      <button
                        type="button"
                        onClick={() => onStar(s.id)}
                        disabled={full && !starred.includes(s.id)}
                        aria-pressed={starred.includes(s.id)}
                        aria-label={`${t("speakers.star")}: ${channelName(s, lang)}`}
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition disabled:opacity-30 ${
                          starred.includes(s.id) ? "text-accent" : "text-faint hover:text-accent"
                        }`}
                      >
                        <svg width="17" height="17" viewBox="0 0 24 24" fill={starred.includes(s.id) ? "currentColor" : "none"} aria-hidden>
                          <path d="m12 3.5 2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                        </svg>
                      </button>
                    )}
                    {/* everyone starts ticked, so this is the one-tap way to a single sheikh */}
                    <button
                      type="button"
                      onClick={() => onChange(new Set([s.id]))}
                      aria-label={`${t("speakers.only")}: ${channelName(s, lang)}`}
                      className="shrink-0 px-2 py-1.5 text-xs text-muted hover:text-accent hover:underline"
                    >
                      {t("speakers.only")}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Compact depth selector holding the depths (and, for admins, their cost) and the explainer. Opens up above the ask
// bar on the phone landing; opens down once the controls sit at the top (after a question is asked).
function ModeDropup({
  modes,
  mode,
  onChange,
  dropUp = true,
  keeps: keepsFor,
  showCost = false,
}: {
  modes: Mode[];
  mode: string;
  onChange: (id: string) => void;
  dropUp?: boolean;
  keeps?: Record<string, string>; // Chat keeps far fewer moments per message than a Research answer
  showCost?: boolean; // prices are for admins only
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = modes.find((m) => m.id === mode) ?? modes.find((m) => m.id === "deep");
  const keeps: Record<string, string> = keepsFor ?? { quick: "~120", standard: "~500", deep: "~1,000", custom: "you set" };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!modes.length) return null;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised/70 px-3 py-1.5 text-[13px] font-medium text-ink transition hover:border-line2"
      >
        {current ? t(`mode.${current.id}`) : ""}
        {showCost && <span className="text-gold2">≈ {aed(current?.usd ?? TYPICAL_COST)}</span>}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className="text-faint">
          <path d={dropUp ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          className={`absolute right-0 z-30 w-64 rounded-xl border border-line bg-raised p-1.5 ${
            dropUp
              ? "bottom-full mb-1.5 shadow-[0_-16px_40px_-16px_rgba(35,33,27,0.4)]"
              : "top-full mt-1.5 shadow-[0_16px_40px_-16px_rgba(35,33,27,0.4)]"
          }`}
        >
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                onChange(m.id);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-[13px] transition ${
                mode === m.id ? "bg-accent/10 text-accent" : "text-ink hover:bg-paper"
              }`}
            >
              <span className="font-medium">{t(`mode.${m.id}`)}</span>
              <span className="text-faint">
                {t("depth.keeps", { n: keeps[m.id] ?? "?" })}
                {showCost && <> · {aed(m.usd ?? 0)}</>}
              </span>
            </button>
          ))}
          <p className="mt-1.5 border-t border-line px-2.5 pt-2 text-[12px] leading-relaxed text-muted">
            {t("depth.note")}
          </p>
        </div>
      )}
    </div>
  );
}

// A single headline figure, for the scale strip on the landing page.
function Stat({ n, label }: { n: string; label: string }) {
  return (
    <div>
      <div className="font-serif text-[1.5rem] font-medium leading-none tracking-tight text-ink sm:text-[1.8rem]">{n}</div>
      <div className="mt-1.5 text-xs text-faint">{label}</div>
    </div>
  );
}

// Collapsible explainer for the depth modes, under the picker.
function ModeExplainer({ modes, showCost = false }: { modes: Mode[]; showCost?: boolean }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  if (!modes.length) return null;
  const keeps: Record<string, string> = { quick: "~120", standard: "~500", deep: "~1,000", custom: "you set" };
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 text-xs text-muted transition hover:text-ink"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12 11v5M12 8h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        {t("depth.title")}
      </button>
      {open && (
        <div className="fade-up mt-2 max-w-md rounded-xl border border-line bg-raised/60 p-3.5 text-[13px] leading-relaxed">
          <p className="text-ink">
            {t("depth.note")}
          </p>
          <div className="mt-2.5 space-y-1.5">
            {modes.map((m) => (
              <div key={m.id} className="flex items-baseline gap-2">
                <span className="w-[4.5rem] shrink-0 font-medium text-ink">{t(`mode.${m.id}`)}</span>
                <span className="text-muted">
                  <span className="text-gold2">{t("depth.keeps", { n: keeps[m.id] ?? "?" })}</span> · {showCost && <>≈ {aed(m.usd ?? 0)} · </>}
                  {t(`depth.when.${m.id}`)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Rough "up to" cost of the admin custom depth: moments drive the cheap read (map) step, answer
// tokens drive the pricier write (reduce) step. Calibrated to the standard presets; the real cost
// always comes back with the answer. An over-estimate, since the answer rarely fills its whole budget.
const CUSTOM_MOMENTS_MAX = 10000;
const CUSTOM_TOKENS_MAX = 32000;
function estimateCost(moments: number, tokens: number): number {
  return 0.01 + moments * 0.00012 + tokens * 0.00001;
}

// One labelled control: a number box for an exact value + a slider to dial it, with a help line.
function Dial({
  label, value, min, max, step, unit, help, onChange,
}: {
  label: string; value: number; min: number; max: number; step: number;
  unit?: string; help: string; onChange: (n: number) => void;
}) {
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n / step) * step));
  return (
    <div className="mb-3.5 last:mb-0">
      <div className="flex items-baseline justify-between gap-2">
        <label className="font-medium text-ink">{label}</label>
        <span className="inline-flex items-baseline gap-1">
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => onChange(clamp(Number(e.target.value) || min))}
            className="w-20 rounded-md border border-line bg-paper px-2 py-1 text-right text-[13px] tabular-nums text-ink outline-none focus:border-accent"
          />
          {unit && <span className="text-[12px] text-faint">{unit}</span>}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        className="mt-2 w-full accent-accent"
      />
      <p className="mt-1 text-[12px] leading-relaxed text-muted">{help}</p>
    </div>
  );
}

// Admin-only "Custom" depth: dial the moments read in and the answer's max length, with a live
// cost estimate. The brain clamps both; the helper text explains the limits and diminishing returns.
function CustomControls({
  moments, tokens, onMoments, onTokens, usd,
}: {
  moments: number; tokens: number; onMoments: (n: number) => void; onTokens: (n: number) => void; usd: number;
}) {
  const { t } = useLang();
  return (
    <div dir="auto" className="fade-up mt-3 w-full max-w-md rounded-xl border border-gold/30 bg-gold/[0.04] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-ink">{t("custom.title")}</span>
        <span className="text-[13px] text-gold2">{t("custom.upto", { price: aed(usd) })}</span>
      </div>
      <Dial
        label={t("custom.moments.label")}
        value={moments}
        min={50}
        max={CUSTOM_MOMENTS_MAX}
        step={50}
        unit={t("custom.moments.unit")}
        help={t("custom.moments.help")}
        onChange={onMoments}
      />
      <Dial
        label={t("custom.tokens.label")}
        value={tokens}
        min={2000}
        max={CUSTOM_TOKENS_MAX}
        step={1000}
        unit={t("custom.tokens.unit")}
        help={t("custom.tokens.help")}
        onChange={onTokens}
      />
      <p className="mt-1 border-t border-gold/20 pt-2.5 text-[12px] leading-relaxed text-muted">{t("custom.note")}</p>
    </div>
  );
}

export default function Home() {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "streaming" | "done" | "error">("idle");
  const [result, setResult] = useState<Answer | null>(null);
  const [streamText, setStreamText] = useState(""); // the answer so far, while it streams
  const [live, setLive] = useState(false); // a stream is in flight (so the stage copy follows events)
  const [error, setError] = useState<string>("");
  const [stage, setStage] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { user, loading: authLoading } = useAuth();
  const { t, lang } = useLang();
  const [usedToday, setUsedToday] = useState(0);
  const [dailyCap, setDailyCap] = useState(DAILY_CAP); // per-account; an admin can raise it
  const [channels, setChannels] = useState<Channel[]>([]);
  const [modes, setModes] = useState<Mode[]>([]);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set()); // speaker ids
  const [favourites, setFavourites] = useState<string[]>([]); // speaker ids this account starred, first starred first
  const starring = useRef<Promise<void>>(Promise.resolve()); // stars are saved one after another, so the last tap wins
  const [answerSearched, setAnswerSearched] = useState<string | null>(null); // the displayed answer's "searched only"
  const [reconnecting, setReconnecting] = useState(false); // the answer being written lost its connection
  const [limitHit, setLimitHit] = useState(false); // the error shown is the daily limit: asking again won't help
  const [undo, setUndo] = useState<ChatDoc | null>(null); // the question just deleted
  const [mode, setMode] = useState("standard");
  const [customMoments, setCustomMoments] = useState(1500); // admin "custom" depth: moments read in
  const [customTokens, setCustomTokens] = useState(16000);  // admin "custom" depth: answer length (tokens)
  const [style, setStyleState] = useState<AnswerStyle>("topical"); // how the answer is written
  const [answerStyle, setAnswerStyle] = useState<AnswerStyle>("topical"); // the displayed answer's style
  const [streamSrcs, setStreamSrcs] = useState<Source[]>([]); // "moments" style: sources that came so far
  const [clips, setClips] = useState<Clip[]>([]); // the first moments found, shown until the answer starts
  // "moments" style: the question whose "Show all" is open, kept here so that it stays open when the
  // finished answer takes over from the streaming one, and is closed on the next question
  const [openFold, setOpenFold] = useState<string | null>(null);
  const fold: Fold = { open: !!asked && openFold === asked, toggle: () => setOpenFold((o) => (o === asked ? null : asked)) };
  const [totals, setTotals] = useState<{ moments: number; videos: number } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true); // open by default (desktop)
  const [chats, setChats] = useState<ChatDoc[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [claudeOpen, setClaudeOpen] = useState(false); // the "Use in Claude" panel
  const [mcpUsed, setMcpUsed] = useState(0);
  const [mcpCap, setMcpCap] = useState(MCP_CAP);
  const [guestOpen, setGuestOpen] = useState(false);
  const [joining, setJoining] = useState<"in" | "up" | null>(null); // a guest is making an account, or signing in
  const [older, setOlder] = useState<ChatDoc[] | null>(null); // headings of questions beyond the newest 40, once asked for
  const [note, setNote] = useState(""); // a word at the foot of the page, gone in a few seconds
  const archive = useArchiveStatus(); // "updating" while the archive restarts after an update
  // Research (one long cited briefing) or Chat (a conversation); remembered on this device
  const [view, setViewState] = useState<"research" | "chat">("research");
  const [turns, setTurns] = useState<Turn[]>([]); // the Chat conversation on screen
  const [chatUsed, setChatUsed] = useState(0);
  const [chatCap, setChatCap] = useState(CHAT_CAP);
  const chatDocId = useRef<string | null>(null); // the saved conversation this one grows
  // bumped on every new question, opened chat or reset. An answer still being written for an older one is
  // saved to history when it finishes, but no longer touches the page: it would land under another question.
  const answerRun = useRef(0);
  const chatReply = useRef(0); // bumped on each message and on Stop, so a stopped reply can't come back
  const chatSession = useRef(0); // bumped on new/open, so a reply still streaming can't land in the wrong chat

  useEffect(() => {
    try {
      if (localStorage.getItem("view") === "chat") setViewState("chat");
      setStyleState(asStyle(localStorage.getItem("style") ?? undefined));
    } catch {
      /* storage blocked: start on Research */
    }
  }, []);
  function setView(v: "research" | "chat") {
    setViewState(v);
    try {
      localStorage.setItem("view", v);
    } catch {
      /* ignore */
    }
  }

  function setStyle(s: AnswerStyle) {
    setStyleState(s);
    remember("style", s);
  }
  // who to search, kept on this device until it is changed or the account signs out
  function pickSpeakers(next: Set<string>) {
    setSelected(next);
    remember("speakers", next.size && next.size < speakers.length ? JSON.stringify([...next]) : null);
  }

  // kept with the account, so they hold on every device and in the connector
  function star(id: string) {
    const before = favourites;
    const next = before.includes(id) ? before.filter((x) => x !== id) : [...before, id].slice(0, FAVOURITES_MAX);
    setFavourites(next);
    starring.current = starring.current.then(async () => {
      try {
        const token = await idToken();
        const r = await fetch("/api/favourites", {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ favourites: next }),
        });
        if (!r.ok) throw new Error();
      } catch {
        setFavourites((now) => (now === next ? before : now)); // not saved: don't show a star that isn't there
      }
    });
  }

  // start collapsed on phones (where it's a full-screen overlay) and on tablets, where it would squeeze the page
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) setSidebarOpen(false);
  }, []);

  // iOS tints the top/bottom safe-area strips (behind the status bar and home indicator) from
  // <meta theme-color>. On phones the sidebar's translucent backdrop paints over those strips and
  // iOS can leave the darkened blend stuck there after it closes. Re-point the meta on every
  // toggle — dimmed while open (so the bars match the backdrop), paper when closed — which forces
  // iOS to repaint the strips, so nothing stale is left behind.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    const paper = dark ? "#16150f" : "#fafaf8";
    const dim = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      const b = (c: number) => Math.round(c * 0.6);
      return "#" + ((1 << 24) + (b((n >> 16) & 255) << 16) + (b((n >> 8) & 255) << 8) + b(n & 255)).toString(16).slice(1);
    };
    const mobile = window.matchMedia("(max-width: 639px)").matches;
    meta.setAttribute("content", mobile && sidebarOpen ? dim(paper) : paper);
  }, [sidebarOpen]);

  // live daily usage for the signed-in user (the server writes it; the rules let a user read their own)
  useEffect(() => {
    if (!user) {
      setUsedToday(0);
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    return onSnapshot(
      doc(db, "users", user.uid),
      (snap) => {
        const d = snap.data() as
          | {
              day?: string; count?: number; cap?: number;
              chatDay?: string; chatCount?: number; chatCap?: number;
              mcpDay?: string; mcpCount?: number; mcpCap?: number;
            }
          | undefined;
        setUsedToday(d && d.day === today ? d.count ?? 0 : 0);
        setDailyCap(typeof d?.cap === "number" && d.cap > 0 ? d.cap : DAILY_CAP);
        setChatUsed(d && d.chatDay === today ? d.chatCount ?? 0 : 0);
        setChatCap(typeof d?.chatCap === "number" && d.chatCap > 0 ? d.chatCap : CHAT_CAP);
        setMcpUsed(d && d.mcpDay === today ? d.mcpCount ?? 0 : 0);
        setMcpCap(typeof d?.mcpCap === "number" && d.mcpCap > 0 ? d.mcpCap : MCP_CAP);
      },
      () => {
        setUsedToday(0);
        setChatUsed(0);
      }
    );
  }, [user]);

  // the user's saved chat history (newest first), read live from their own subcollection
  useEffect(() => {
    if (!user) {
      setChats([]);
      return;
    }
    const qy = query(collection(db, "users", user.uid, "chats"), orderBy("createdAt", "desc"), limit(40));
    return onSnapshot(
      qy,
      (snap) => setChats(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ChatDoc, "id">) }))),
      () => setChats([])
    );
  }, [user]);

  // the older questions' headings, for the sidebar's search and "Show older"; each opens at its own address
  async function loadOlder() {
    if (older) return;
    try {
      const token = await idToken();
      const r = await fetch("/api/history", { headers: { Authorization: `Bearer ${token}` } });
      const d = (await r.json()) as { items?: { id: string; q: string; kind: string; createdAt: string }[] };
      if (!r.ok || !d.items) throw new Error();
      setOlder(
        d.items.map((h) => ({
          id: h.id,
          q: h.q,
          ...(h.kind === "chat" ? { kind: "chat" as const } : {}),
          answer: "",
          sources: [],
          coverage: EMPTY_COV,
          heading: true,
          createdAt: { toMillis: () => Date.parse(h.createdAt) },
        }))
      );
    } catch {
      setNote(t("err.server"));
    }
  }
  const listed = useMemo(() => {
    const have = new Set(chats.map((c) => c.id));
    const last = chats[chats.length - 1]?.createdAt?.toMillis?.() ?? 0;
    // (one deleted or added since the headings came is in neither list, or only in the newest)
    return older ? [...chats, ...older.filter((c) => !have.has(c.id) && (c.createdAt?.toMillis?.() ?? 0) < last)] : chats;
  }, [chats, older]);

  // is this account an admin? (only controls whether the admin panel is offered; the server
  // re-checks on every admin action, so this can't grant anything on its own)
  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const token = await idToken();
        if (!token) return;
        const r = await fetch("/api/admin/me", { headers: { Authorization: `Bearer ${token}` } });
        const d = await r.json().catch(() => ({}));
        if (alive) setIsAdmin(!!d.admin);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      alive = false;
    };
  }, [user]);

  // save one answered question to history; load / delete past ones from the sidebar
  async function saveChat(q: string, asked: AnswerStyle, answer: string | null, sources: Source[], coverage: Coverage, cost?: number, relevant?: Ref[], more?: { searched: string | null; partial?: boolean; id?: string | null }): Promise<string | null> {
    if (!user || !answer) return null;
    try {
      const item = {
        q,
        answer,
        // keep the transcript window + cited line so a reopened chat shows its transcripts
        sources: sources.map((s) => lightSource(s)),
        coverage,
        cost_usd: cost ?? null,
        // the relevant moments as compact refs (~50 bytes each), so a reopened chat can still download them
        relevant: (relevant ?? []).map((r) => ({ c: r.c, s: r.s })),
        style: asked, // the style this answer was asked in, whatever the toggle says by now
        searched: more?.searched ?? null,
        ...(more?.partial ? { partial: true } : {}),
        createdAt: serverTimestamp(),
      };
      if (!more?.id) return (await addDoc(collection(db, "users", user.uid, "chats"), item)).id;
      // saved under the answer's own id: the server saves it there too if this page goes away
      const ref = doc(db, "users", user.uid, "chats", more.id);
      try {
        await setDoc(ref, item);
      } catch (e) {
        if (!(await getDoc(ref)).exists()) throw e; // else the server was first (a saved answer can't be changed)
      }
      return more.id;
    } catch {
      return null; // best-effort: never block the answer on a history write
    }
  }

  // Save a Chat conversation after each reply: the first reply creates it in history, later ones
  // update it. Older turns drop their transcript windows if the conversation grows large, to stay
  // well inside Firestore's 1 MB per document.
  async function saveChatThread(all: Turn[], session: number) {
    if (!user || !all.length) return;
    const pack = (ctxFrom: number) =>
      all.map((tn, i) => ({
        q: tn.q,
        answer: tn.answer,
        sources: tn.sources.map((s) => lightSource(s, i >= ctxFrom)),
        ...(tn.videos?.length ? { videos: tn.videos } : {}),
        ...(tn.style ? { style: tn.style } : {}),
        coverage: tn.coverage ?? EMPTY_COV,
        cost_usd: tn.cost_usd ?? null,
      }));
    let saved = pack(0);
    if (JSON.stringify(saved).length > 700_000) saved = pack(Math.max(0, all.length - 5));
    try {
      if (chatDocId.current) {
        await updateDoc(doc(db, "users", user.uid, "chats", chatDocId.current), { kind: "chat", turns: saved });
      } else {
        const ref = await addDoc(collection(db, "users", user.uid, "chats"), {
          kind: "chat",
          q: all[0].q,
          answer: "",
          sources: [],
          coverage: EMPTY_COV,
          turns: saved,
          createdAt: serverTimestamp(),
        });
        if (chatSession.current === session) {
          chatDocId.current = ref.id;
          setCurrentChatId(ref.id);
          address(ref.id);
        }
      }
    } catch {
      /* best-effort: never block the conversation on a history write */
    }
  }

  // Send one Chat message: it goes to the same streaming answer route with the conversation so far,
  // and the reply streams into its own turn. Reconnects like a Research answer if the page drops.
  async function askChat(message: string) {
    const text = message.trim();
    if (!text || turns.some((tn) => tn.status === "loading" || tn.status === "streaming")) return;
    if (user?.isAnonymous && chatUsed >= GUEST_CHAT_CAP) {
      setGuestOpen(true);
      return;
    }
    const token = await idToken();
    const session = chatSession.current;
    const reply = ++chatReply.current;
    const prior = turns.filter((tn) => tn.status !== "error" && tn.answer);
    const idx = turns.length;
    setTurns([...turns, { q: text, answer: "", sources: [], status: "loading", stage: "searching" }]);
    setQ("");
    // bring the new message to the top of the screen, so its reply reads from the start as it writes
    setTimeout(() => document.getElementById(`chat-turn-${idx}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    const upd = (patch: Partial<Turn>) => {
      if (chatSession.current !== session || chatReply.current !== reply) return;
      setTurns((ts) => ts.map((tn, i) => (i === idx ? { ...tn, ...patch } : tn)));
    };
    if (!token) {
      upd({ status: "error", error: t("err.signInAgain") });
      return;
    }
    const useSubset = selected.size > 0 && selected.size < speakers.length;
    const payload = {
      question: text,
      chat: true,
      mode: mode === "custom" ? "deep" : mode,
      speakers: useSubset ? [...selected] : undefined,
      history: prior.flatMap((tn) => [
        { role: "user", content: tn.q },
        { role: "assistant", content: tn.answer },
      ]),
    };
    const st = { acc: "", srcs: [] as Source[], videos: [] as VideoGroup[], seen: 0, jobId: null as string | null };
    let fin: { coverage?: Coverage; cost?: number } | null = null;
    let failed: string | null = null;
    let raf = false;
    // once the reply is finished, a text redraw still waiting for the next frame must not land:
    // it would flip the turn back to "streaming" and leave the message bar locked
    let ended = false;
    const on = (ev: string, obj: Record<string, unknown>) => {
      if (ev === "job") {
        st.jobId = typeof obj.id === "string" ? obj.id : null;
        return false;
      }
      st.seen++;
      if (ev === "status") upd({ stage: String(obj.stage ?? "") });
      else if (ev === "delta") {
        st.acc += String(obj.text ?? "");
        if (!raf) {
          raf = true;
          requestAnimationFrame(() => {
            raf = false;
            if (!ended) upd({ status: "streaming", answer: st.acc });
          });
        }
      } else if (ev === "source") st.srcs.push(obj as unknown as Source);
      else if (ev === "videos") {
        st.videos = Array.isArray(obj.groups) ? (obj.groups as VideoGroup[]) : [];
        upd({ videos: st.videos });
      }
      else if (ev === "done" || ev === "empty") {
        fin = { coverage: obj.coverage as Coverage | undefined, cost: obj.cost_usd as number | undefined };
        return true;
      } else if (ev === "error") {
        failed = String(obj.error || t("err.generic"));
        return true;
      }
      return false;
    };

    let body: ReadableStream<Uint8Array> | null = null;
    try {
      const r = await fetch("/api/ask/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      if (!r.ok || !r.body) {
        const d = (await r.json().catch(() => ({}))) as { error?: string; guest?: boolean; updating?: boolean; limit?: number };
        if (d.guest) {
          if (chatSession.current === session) setTurns((ts) => ts.slice(0, idx));
          setGuestOpen(true);
          return;
        }
        if (d.updating) archive.markUpdating();
        upd({ status: "error", error: d.updating ? t("status.askLater") : d.limit ? t("err.limitChat", { n: d.limit, time: resetTime(lang) }) : d.error || t("err.generic") });
        return;
      }
      body = r.body;
    } catch {
      upd({ status: "error", error: t("err.server") });
      return;
    }
    let tries = 0;
    let since = Date.now();
    for (;;) {
      if (body) {
        const before = st.seen;
        let terminal = false;
        try {
          terminal = await readEvents(body, on);
        } catch {
          /* connection dropped: reconnect below */
        }
        if (terminal) break;
        if (st.seen > before) {
          tries = 0;
          since = Date.now();
        }
      }
      if (!st.jobId) break;
      body = await rejoin(st.jobId, st.seen, since, tries++);
      if (!body) break;
    }
    ended = true;
    if (failed) {
      upd({ status: "error", error: failed });
      return;
    }
    if (!fin) {
      upd({ status: "error", error: t("err.interrupted") });
      return;
    }
    const done = fin as { coverage?: Coverage; cost?: number } | null;
    const turn: Turn = {
      q: text,
      answer: st.acc,
      sources: st.srcs,
      ...(st.videos.length ? { videos: st.videos } : {}),
      coverage: done?.coverage ?? EMPTY_COV,
      cost_usd: done?.cost ?? null,
      status: "done",
    };
    if (chatSession.current !== session || chatReply.current !== reply) return;
    upd(turn);
    saveChatThread([...prior, turn], session);
  }

  // Stop: the page lets go of what is being written. A Research answer has already used one of today's, so it is
  // still finished and kept in the history; a Chat reply is dropped.
  function stop() {
    if (view === "chat") {
      chatReply.current++;
      setTurns((ts) => ts.map((tn) => (tn.status === "loading" || tn.status === "streaming" ? { ...tn, answer: "", status: "error", error: t("chat.stopped") } : tn)));
      return;
    }
    const text = asked ?? "";
    newChat(true);
    setQ(text);
    setNote(t("ask.stopped"));
    inputRef.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(""), 6000);
    return () => clearTimeout(id);
  }, [note]);

  // from an answer: go on in Chat, which knows the question and the answer just given
  function followUp() {
    if (!result?.answer || !asked) return;
    answerRun.current++;
    chatSession.current++;
    chatDocId.current = null;
    setTurns([{ q: asked, answer: unfolded(result.answer), sources: result.sources, style: answerStyle, coverage: result.coverage, status: "done" }]);
    setView("chat");
    address(null);
    setCurrentChatId(null);
    setQ("");
    setTimeout(() => {
      window.scrollTo({ top: document.body.scrollHeight });
      inputRef.current?.focus({ preventScroll: true });
    }, 30);
  }

  // drop a failed message and send it again
  function retryChat(i: number) {
    const tn = turns[i];
    if (!tn) return;
    setTurns((ts) => ts.filter((_, j) => j !== i));
    setTimeout(() => askChatRef.current(tn.q), 0);
  }
  const askChatRef = useRef(askChat);
  askChatRef.current = askChat;

  // from a Chat reply: carry the message over to Research, ready to run in depth
  function researchThis(question: string) {
    answerRun.current++;
    address(null);
    setView("research");
    setAsked(null);
    setResult(null);
    setStatus("idle");
    setError("");
    setStreamText("");
    setCurrentChatId(null);
    setQ(question);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  // `from` "history": the browser's Back or a reload is already at this address
  function openChat(c: ChatDoc, from: "tap" | "history" = "tap") {
    if (from === "tap") address(c.id);
    if (c.heading) return void openAddress();
    if (c.kind === "chat") {
      chatSession.current++;
      chatDocId.current = c.id;
      setTurns((c.turns || []).map((tn) => ({ ...tn, sources: tn.sources || [], status: "done" as const, cost_usd: isAdmin ? tn.cost_usd : null })));
      setView("chat");
      setCurrentChatId(c.id);
      if (window.innerWidth < 640) closeMenu();
      setTimeout(() => window.scrollTo({ top: document.body.scrollHeight }), 30);
      return;
    }
    answerRun.current++; // (a Chat conversation above leaves Research, and what it is writing, as it was)
    setView("research");
    setAsked(c.q);
    setAnswerStyle(asStyle(c.style));
    setResult({ q: c.q, empty: false, answer: c.answer, sources: c.sources || [], coverage: c.coverage, cost_usd: isAdmin ? c.cost_usd ?? undefined : undefined, relevant: c.relevant, partial: c.partial });
    setAnswerSearched(c.searched ?? null);
    setStatus("done");
    setStreamText("");
    setError("");
    setReturnY(null);
    setCurrentChatId(c.id);
    if (window.innerWidth < 640) closeMenu();
    window.scrollTo({ top: 0 });
  }

  async function deleteChat(id: string) {
    if (!user) return;
    let gone = chats.find((c) => c.id === id) ?? null;
    if (currentChatId === id) newChat(true);
    try {
      if (!gone) {
        const d = await getDoc(doc(db, "users", user.uid, "chats", id)); // an older one: only its heading was here
        if (d.exists()) gone = { id, ...(d.data() as Omit<ChatDoc, "id">) };
      }
      await deleteDoc(doc(db, "users", user.uid, "chats", id));
      // its public link, if it had one, goes with it
      idToken().then((token) => fetch("/api/share", { method: "DELETE", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ id }) })).catch(() => {});
      setOlder((o) => o?.filter((c) => c.id !== id) ?? null);
      setUndo(gone);
    } catch {
      /* ignore */
    }
  }
  async function restoreChat() {
    if (!user || !undo) return;
    const { id: _old, ...data } = undo;
    void _old;
    setUndo(null);
    try {
      await addDoc(collection(db, "users", user.uid, "chats"), data);
    } catch {
      setUndo(undo);
    }
  }
  useEffect(() => {
    if (!undo) return;
    const id = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(id);
  }, [undo]);

  // On a phone the menu covers the page, so the phone's Back closes it: opening it adds a step to go back over,
  // which is taken away again when it closes any other way.
  function openMenu() {
    setSidebarOpen(true);
    if (window.innerWidth < 640) window.history.pushState({ menu: true }, "", window.location.href);
  }
  function closeMenu() {
    setSidebarOpen(false);
    if (!window.history.state?.menu) return;
    skipPop.current = true;
    window.history.back();
  }
  const skipPop = useRef(false);
  const menuUp = useRef(false);
  menuUp.current = sidebarOpen;

  // The address bar follows what is on screen (see addressOf).
  function address(id: string | null, replace = false) {
    const to = addressOf(id);
    if (window.location.pathname + window.location.search === to) return;
    window.history[replace || window.history.state?.menu ? "replaceState" : "pushState"](null, "", to);
  }
  async function openAddress() {
    const id = openId();
    if (!id) {
      newChat(true, true);
      window.scrollTo({ top: 0 });
      return;
    }
    if (!user) return;
    let c = chatsRef.current.find((x) => x.id === id);
    if (!c) {
      try {
        const d = await getDoc(doc(db, "users", user.uid, "chats", id));
        if (d.exists()) c = { id, ...(d.data() as Omit<ChatDoc, "id">) };
      } catch {
        /* offline, or not theirs */
      }
    }
    if (openId() !== id) return; // they went on meanwhile
    if (!c) {
      address(null, true);
      return;
    }
    openChatRef.current(c, "history");
    // back to where they were reading, when the phone had dropped the page
    const at = remembered("readingAt")?.split(" ");
    if (at?.[0] === id) setTimeout(() => window.scrollTo({ top: Number(at[1]) || 0 }), 60);
  }
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const openChatRef = useRef(openChat);
  openChatRef.current = openChat;
  const openAddressRef = useRef(openAddress);
  openAddressRef.current = openAddress;
  useEffect(() => {
    const onPop = () => {
      if (skipPop.current) {
        skipPop.current = false;
        return;
      }
      if (menuUp.current && window.innerWidth < 640) return setSidebarOpen(false);
      void openAddressRef.current();
    };
    const onHide = () => {
      const id = openId();
      if (document.visibilityState === "hidden" && id) remember("readingAt", `${id} ${Math.round(window.scrollY)}`);
    };
    window.addEventListener("popstate", onPop);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  // A different account on this page (or none): nothing of the last one's stays on screen. A guest's typed
  // question survives signing up.
  const wasUser = useRef<{ uid: string; anon: boolean } | null>(null);
  useEffect(() => {
    if (authLoading) return;
    const was = wasUser.current;
    wasUser.current = user ? { uid: user.uid, anon: user.isAnonymous } : null;
    setJoining(null);
    if (!was || was.uid === user?.uid) return;
    // a guest who signs in to an account they already had brings their questions along
    if (was.anon && user && !user.isAnonymous) {
      for (const { id: _id, ...item } of [...chatsRef.current].reverse()) {
        void _id;
        addDoc(collection(db, "users", user.uid, "chats"), item).catch(() => {});
      }
    }
    setOlder(null);
    newChat(true);
    if (was.anon) setQ(q);
    else remember("speakers", null);
    setUndo(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, user?.isAnonymous, authLoading]);

  // load the channel list + depth modes for the pickers, once signed in. The token lets the server
  // hide admin-hidden channels from non-admins.
  useEffect(() => {
    if (!user) return;
    (async () => {
      try {
        const token = await idToken();
        const r = await fetch("/api/channels", token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
        const d = await r.json();
        const chs: Channel[] = Array.isArray(d.channels) ? d.channels : [];
        setChannels(chs);
        const sps: Speaker[] = Array.isArray(d.speakers) ? d.speakers : [];
        setSpeakers(sps);
        setFavourites(Array.isArray(d.favourites) ? d.favourites.filter((x: unknown): x is string => typeof x === "string") : []);
        // the sheikhs chosen last time, or everyone
        let kept: string[] = [];
        try {
          const saved: unknown = JSON.parse(remembered("speakers") || "[]");
          kept = Array.isArray(saved) ? sps.map((s) => s.id).filter((id) => saved.includes(id)) : [];
        } catch {
          /* unreadable: everyone */
        }
        setSelected(new Set(kept.length ? kept : sps.map((s) => s.id)));
        if (Array.isArray(d.modes) && d.modes.length) setModes(d.modes);
        if (d.default_mode) setMode(d.default_mode);
        if (typeof d.total_moments === "number" && typeof d.total_videos === "number") {
          setTotals({ moments: d.total_moments, videos: d.total_videos });
        }
      } catch {
        /* ignore */
      }
    })();
  }, [user]);

  // cycle the loading stage copy while we wait — only for the non-streaming fallback; when a stream
  // is live the real status events drive the stage instead.
  useEffect(() => {
    if (status !== "loading" || live) return;
    setStage(0);
    const id = setInterval(() => setStage((s) => Math.min(s + 1, STAGE_KEYS.length - 1)), 2600);
    return () => clearInterval(id);
  }, [status, live]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || status === "loading" || status === "streaming") return;
    // a guest who's used their free questions is nudged to sign up rather than asking again
    if (user?.isAnonymous && usedToday >= GUEST_CAP) {
      setGuestOpen(true);
      return;
    }
    const run = ++answerRun.current;
    const useSubset = selected.size > 0 && selected.size < speakers.length;
    const searched = useSubset ? speakers.filter((s) => selected.has(s.id)).map((s) => s.name).slice(0, 4).join(" · ") + (selected.size > 4 ? ` +${selected.size - 4}` : "") : null;
    address(null);
    setAsked(text);
    setQ("");
    if (window.matchMedia("(pointer: coarse)").matches) inputRef.current?.blur(); // put the phone's keyboard away
    setAnswerSearched(searched);
    setReconnecting(false);
    setLimitHit(false);
    setCurrentChatId(null);
    setAnswerStyle(style);
    setStatus("loading");
    setStage(0);
    setStreamText("");
    setStreamSrcs([]);
    setClips([]);
    setResult(null);
    setError("");
    setReturnY(null);
    setCiteToast(null);
    const token = await idToken();
    if (run !== answerRun.current) return; // they moved on before it was sent
    if (!token) {
      setError(t("err.signInAgain"));
      setStatus("error");
      return;
    }
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    const custom = mode === "custom" && isAdmin ? { cand_max: customMoments, answer_max: customTokens } : {};
    const payload = { question: text, mode, style, speakers: useSubset ? [...selected] : undefined, searched, ...custom };
    // Prefer the streaming answer; fall back to the one-shot endpoint if a stream can't be opened.
    setLive(true);
    try {
      await streamAnswer(run, text, payload, headers, searched);
      return;
    } catch {
      /* stream unavailable — fall through to /api/ask */
    }
    if (run !== answerRun.current) return; // nobody is waiting for it any more: don't ask again
    setLive(false);
    try {
      const r = await fetch("/api/ask", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      const data: Answer & { guest?: boolean; updating?: boolean } = await r.json();
      if (!r.ok || data.error) {
        if (run !== answerRun.current) return;
        if (data.guest) {
          setGuestOpen(true);
          setStatus("idle");
          setQ(text);
          return;
        }
        if (data.updating) archive.markUpdating();
        setError(data.updating ? t("status.askLater") : data.error || t("err.generic"));
        setStatus("error");
        return;
      }
      if (run === answerRun.current) {
        setResult(data);
        setStatus("done");
      }
      const id = await saveChat(text, style, data.answer, data.sources || [], data.coverage, data.cost_usd, data.relevant, { searched });
      if (id && run === answerRun.current) {
        setCurrentChatId(id);
        address(id);
      }
    } catch {
      if (run !== answerRun.current) return;
      setError(t("err.server"));
      setStatus("error");
    }
  }

  // Open the SSE stream and drive the UI from its events (see followAnswer). Throws only when no
  // answer was started at all, so ask() can fall back to the one-shot endpoint.
  async function streamAnswer(run: number, text: string, payload: object, headers: HeadersInit, searched: string | null) {
    const r = await fetch("/api/ask/stream", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!r.ok || !r.body) {
      // 404/405 = the stream route isn't there (old deploy) -> fall back to /api/ask. Anything else
      // (sign-in, daily cap, brain error) is shown directly, so it isn't retried and double-counted.
      if (r.status && r.status !== 404 && r.status !== 405) {
        const data = await r.json().catch(() => ({}));
        if (run !== answerRun.current) return;
        if ((data as { guest?: boolean }).guest) {
          setGuestOpen(true);
          setStatus("idle");
          setQ(text);
          setLive(false);
          return;
        }
        const d = data as { error?: string; updating?: boolean; limit?: number };
        if (d.updating) archive.markUpdating();
        setLimitHit(!!d.limit);
        setError(d.updating ? t("status.askLater") : d.limit ? t("err.limit", { n: d.limit, time: resetTime(lang) }) : d.error || t("err.generic"));
        setStatus("error");
        setLive(false);
        return;
      }
      throw new Error("stream unavailable");
    }
    await followAnswer({ run, text, style, acc: "", srcs: [], gotDelta: false, seen: 0, jobId: null, searched }, r.body);
  }

  // Drive the UI from an answer's events until it finishes. The answer runs as a job on the brain,
  // so when the connection drops — a phone pauses the page when you switch apps — the job keeps
  // writing; this waits until the page is visible again and reconnects from the last event it got.
  // The job id is also kept in localStorage, so a page the phone reloaded picks the answer back up.
  async function followAnswer(st: StreamState, first: ReadableStream<Uint8Array> | null) {
    let body = first;
    let tries = 0;
    let since = Date.now(); // when it last got anywhere
    const waiting = (on: boolean) => {
      if (st.run === answerRun.current) setReconnecting(on);
    };
    for (;;) {
      if (body) {
        const before = st.seen;
        let outcome: "terminal" | "ended" = "ended";
        try {
          outcome = await readAnswer(st, body);
        } catch {
          /* connection dropped: reconnect below */
        }
        if (outcome === "terminal") return;
        if (st.seen > before) {
          tries = 0; // it was making progress: start the waits afresh
          since = Date.now();
        }
      }
      if (!st.jobId) break;
      const slow = setTimeout(() => waiting(true), 2500); // a blink in the connection isn't worth a word
      body = await rejoin(st.jobId, st.seen, since, tries++);
      clearTimeout(slow);
      waiting(false);
      if (!body) break;
    }
    clearPending(st.jobId);
    if (st.gotDelta) {
      // couldn't finish: keep what arrived, marked as incomplete (a ruling can lose its exception this way)
      finishAnswer(st, EMPTY_COV, undefined, false, undefined, true);
      return;
    }
    if (st.jobId) {
      if (st.run !== answerRun.current) return;
      setError(t("err.interrupted"));
      setStatus("error");
      setLive(false);
      return;
    }
    throw new Error("no data"); // nothing started — let ask() fall back
  }

  // Read one connection's events into `st`. "terminal" once the answer is finished (or failed) and
  // shown; "ended" if the connection closed before that.
  async function readAnswer(st: StreamState, body: ReadableStream<Uint8Array>): Promise<"terminal" | "ended"> {
    const shown = () => st.run === answerRun.current; // still the answer on the page?
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    // Coalesce token updates to one render per frame — re-parsing the whole answer on every token
    // janks the stream on phones.
    let rafPending = false;
    const flush = () => {
      rafPending = false;
      if (shown()) setStreamText(st.acc);
    };
    const scheduleRender = () => {
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(flush);
      }
    };
    for (;;) {
      const { done: fin, value } = await reader.read();
      if (fin) return "ended";
      buf += dec.decode(value, { stream: true });
      let sep: number;
      while ((sep = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        let ev = "message";
        let data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data) continue; // keep-alive comment
        let obj: { id?: string; stage?: string; text?: string; error?: string; coverage?: Coverage; cost_usd?: number; cached?: boolean; relevant?: Ref[] } & Partial<Source>;
        try {
          obj = JSON.parse(data);
        } catch {
          continue;
        }
        if (ev === "job") {
          // not one of the answer's own events (so not counted): the id to reconnect with
          st.jobId = obj.id || null;
          if (st.jobId && user && shown()) savePending({ id: st.jobId, q: st.text, uid: user.uid, t: Date.now(), style: st.style, searched: st.searched });
          continue;
        }
        st.seen++;
        if (ev === "status") {
          if (shown()) setStage(STAGE_IDX[obj.stage ?? ""] ?? 1);
        } else if (ev === "delta") {
          if (!st.gotDelta && shown()) setStatus("streaming");
          st.gotDelta = true;
          st.acc += obj.text || "";
          scheduleRender();
        } else if (ev === "clips") {
          if (shown()) setClips((obj as { sources?: Clip[] }).sources ?? []);
        } else if (ev === "source") {
          // the brain streams sources after the answer; collect them and show them once it's done. In
          // the "moments" style they come while it writes, and light up the watch links as they arrive.
          st.srcs.push(obj as Source);
          if (st.style === "moments" && shown()) setStreamSrcs([...st.srcs]);
        } else if (ev === "empty") {
          clearPending(st.jobId);
          if (!shown()) return "terminal";
          setResult({ q: st.text, empty: true, answer: null, sources: [], coverage: EMPTY_COV });
          setStatus("done");
          setLive(false);
          return "terminal";
        } else if (ev === "done") {
          clearPending(st.jobId);
          finishAnswer(st, obj.coverage || EMPTY_COV, obj.cost_usd, obj.cached, obj.relevant);
          return "terminal";
        } else if (ev === "error") {
          // the answer itself failed (e.g. no Claude credit): show it, never re-run and re-charge
          clearPending(st.jobId);
          if (!shown()) return "terminal";
          setError(t("err.failed")); // the brain's own wording is for its log
          console.warn("answer:", obj.error);
          setStatus("error");
          setLive(false);
          return "terminal";
        }
      }
    }
  }

  async function finishAnswer(st: StreamState, coverage: Coverage, cost?: number, cached?: boolean, relevant?: Ref[], partial?: boolean) {
    if (st.run === answerRun.current) {
      setResult({ q: st.text, empty: false, answer: st.acc, sources: st.srcs, coverage, cost_usd: cost, cached, relevant, partial });
      setStatus("done");
      setLive(false);
    }
    const id = await saveChat(st.text, st.style, st.acc, st.srcs, coverage, cost, relevant, { searched: st.searched, partial, id: st.jobId });
    if (id && st.run === answerRun.current) {
      setCurrentChatId(id);
      address(id);
    }
  }

  // An answer still being written when the page was closed or reloaded (a phone does this to
  // background tabs): pick it back up once, on load, if it's from the last 25 minutes.
  const resumed = useRef(false);
  useEffect(() => {
    if (!user || resumed.current) return;
    resumed.current = true;
    const p = readPending();
    if (!p || p.uid !== user.uid || Date.now() - p.t > 25 * 60 * 1000 || status !== "idle") {
      if (p) clearPending();
      if (openId()) void openAddress(); // a saved answer's own address
      return;
    }
    address(null, true);
    const run = ++answerRun.current;
    setAsked(p.q);
    setAnswerStyle(asStyle(p.style));
    setAnswerSearched(p.searched ?? null);
    setStatus("loading");
    setStage(0);
    setStreamText("");
    setStreamSrcs([]);
    setClips([]);
    setResult(null);
    setError("");
    setLive(true);
    followAnswer({ run, text: p.q, style: asStyle(p.style), acc: "", srcs: [], gotDelta: false, seen: 0, jobId: p.id, searched: p.searched ?? null }, null).catch(() => {
      if (run !== answerRun.current) return;
      setError(t("err.interrupted"));
      setStatus("error");
      setLive(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    send(q);
  }
  // the ask bar sends to whichever view is showing
  function send(text: string) {
    // Enter goes by the same rules as the button
    if (noneSelected || archive.state === "updating") return;
    if (view === "chat") askChat(text);
    else ask(text);
  }

  // start a fresh question — the landing hero + empty ask bar (a soft reset, no reload)
  function newChat(quiet = false, atAddress = false) {
    if (!atAddress) address(null, quiet);
    answerRun.current++;
    setReconnecting(false);
    setLive(false);
    setAsked(null);
    setResult(null);
    setStatus("idle");
    setError("");
    setQ("");
    setStreamText("");
    setReturnY(null);
    setCiteToast(null);
    setCurrentChatId(null);
    chatSession.current++;
    chatDocId.current = null;
    setTurns([]);
    if (quiet) return;
    if (window.innerWidth < 640) closeMenu();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function join(form: "in" | "up") {
    setGuestOpen(false);
    if (window.innerWidth < 640) closeMenu();
    setJoining(form);
  }
  // from the end of an answer: the ask box, ready for the next question
  function askAnother() {
    window.scrollTo({ top: 0, behavior: "smooth" });
    inputRef.current?.focus({ preventScroll: true });
  }

  // the ask box grows with the question, up to its limit
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (q) el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [q, view, status, user]);

  // on a computer the page opens ready to type
  useEffect(() => {
    if (user && window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus({ preventScroll: true });
  }, [user]);

  // the tab says which answer it holds, and when one is still being written
  const heading = view === "chat" ? turns[0]?.q : asked;
  const writing = view === "chat" ? turns.some((x) => x.status === "loading" || x.status === "streaming") : status === "loading" || status === "streaming";
  useEffect(() => {
    const name = heading ? `${heading.slice(0, 80)} · La Tafti` : "La Tafti";
    document.title = heading && writing ? `${t("title.writing")} ${name}` : name;
  }, [heading, writing, t]);

  const arNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of [...channels, ...speakers]) if (x.ar) for (const n of [x.name, x.en]) if (n) m.set(n, x.ar);
    return m;
  }, [channels, speakers]);
  const nameOf = (n: string) => (lang === "ar" ? n.split(" · ").map((x) => arNames.get(x) ?? x).join(" · ") : n);

  function scrollToSource(n: number, e?: React.MouseEvent) {
    const el = document.getElementById(`src-${n}`);
    if (!el) {
      // the sources stream in after the answer: a citation can be clicked before its card exists.
      // Tell the reader it's still loading (rather than the click doing nothing), near the cursor.
      const msg = status === "done" ? t("cite.missing") : t("cite.loading");
      const x = e ? Math.min(Math.max(e.clientX, 130), window.innerWidth - 130) : window.innerWidth / 2;
      const y = e ? e.clientY : 120;
      setCiteToast({ x, y, msg });
      return;
    }
    setReturnY(window.scrollY); // remember where the citation was, for the jump-back button
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("src-hit");
    setTimeout(() => el.classList.remove("src-hit"), 1600);
  }

  const [returnY, setReturnY] = useState<number | null>(null);
  const [citeToast, setCiteToast] = useState<{ x: number; y: number; msg: string } | null>(null);
  // the "still loading" note fades itself out; it also clears whenever a new question starts
  useEffect(() => {
    if (!citeToast) return;
    const id = setTimeout(() => setCiteToast(null), 2800);
    return () => clearTimeout(id);
  }, [citeToast]);
  const chatView = view === "chat";
  const chatActive = chatView && turns.length > 0; // a conversation is on screen (bar pinned at the bottom)
  const landing = chatView ? !chatActive : status === "idle";
  const noneSelected = speakers.length > 0 && selected.size === 0;
  // this account's searchable moments (only the channels it can see), for the depth and loading copy
  const momentsLabel = totals ? heroMoments(totals.moments) : undefined;
  // admins get a 4th "Custom" depth whose cost tracks the dials; everyone else sees the server's modes
  const customUsd = estimateCost(customMoments, customTokens);
  // Chat keeps the same depths (minus the admin custom one) at its own, much lower, prices
  const displayModes: Mode[] = chatView
    ? modes.map((m) => ({ ...m, usd: isAdmin ? CHAT_USD[m.id] ?? m.usd : undefined }))
    : isAdmin
      ? [...modes, { id: "custom", label: t("mode.custom"), usd: customUsd }]
      : modes;
  const modeUsd = displayModes.find((m) => m.id === mode)?.usd ?? (chatView ? CHAT_USD.deep : TYPICAL_COST);

  if (authLoading) {
    return <main className="grid min-h-[70vh] place-items-center text-sm text-faint">Loading…</main>;
  }
  if (!user) {
    return <SignIn key="in" />;
  }
  if (joining && user.isAnonymous) {
    return <SignIn key="join" start={joining} onBack={() => setJoining(null)} />;
  }

  return (
    <NameContext.Provider value={nameOf}>
      <Sidebar
        open={sidebarOpen}
        onToggle={closeMenu}
        onClose={closeMenu}
        chats={listed}
        onOlder={chats.length >= 40 ? (older ? "loaded" : loadOlder) : null}
        currentChatId={currentChatId}
        onOpenChat={openChat}
        onDeleteChat={deleteChat}
        onNew={() => newChat()}
        onJoin={join}
        email={user.email ?? user.providerData?.[0]?.email ?? ""}
        uid={user.uid}
        usedToday={usedToday}
        dailyCap={user.isAnonymous ? GUEST_CAP : dailyCap}
        chatUsed={chatUsed}
        chatCap={user.isAnonymous ? GUEST_CHAT_CAP : chatCap}
        isGuest={!!user.isAnonymous}
        isAdmin={isAdmin}
        onOpenAdmin={() => setAdminOpen(true)}
        onOpenClaude={() => setClaudeOpen(true)}
      />
      {adminOpen && <AdminPanel onClose={() => setAdminOpen(false)} />}
      {claudeOpen && <ClaudePanel used={mcpUsed} cap={mcpCap} onClose={() => setClaudeOpen(false)} />}
      {guestOpen && <GuestPrompt onClose={() => setGuestOpen(false)} onJoin={join} />}
      {!user.isAnonymous && <UpdatePopup />}
      <StatusBanner state={archive.state} />
      <div className={`transition-[margin] duration-200 ${sidebarOpen ? "ltr:sm:ml-[264px] rtl:sm:mr-[264px]" : ""}`}>
        <main className={`mx-auto w-full max-w-3xl px-5 ${landing ? "pb-10" : chatActive ? "pb-0" : "pb-28"}`}>
          {/* top bar: open the sidebar (always on phones; on desktop only when it's collapsed) */}
          <div className="flex flex-wrap items-center gap-1 py-4 sm:py-5">
            <button
              type="button"
              onClick={openMenu}
              aria-label={t("aria.openMenu")}
              className={`-ml-1 rounded-md p-1.5 text-faint transition hover:bg-line/40 hover:text-ink ${sidebarOpen ? "sm:hidden" : ""}`}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
            <button type="button" onClick={() => newChat()} aria-label="La Tafti" className={`rounded-md p-1 transition hover:opacity-75 ${sidebarOpen ? "sm:hidden" : ""}`}>
              <Wordmark />
            </button>
            <div className="ms-auto flex flex-col items-end gap-2.5">
              <LangToggle />
              <ViewToggle value={view} onChange={setView} />
            </div>
          </div>

          {/* the Chat conversation, above the message bar pinned to the bottom */}
          {chatActive && (
            <ChatThread turns={turns} onRetry={retryChat} onResearch={researchThis} momentsLabel={momentsLabel} />
          )}

          {/* hero + suggestions + ask (ask block anchored to the bottom of the viewport on landing) */}
      <section
        className={
          landing
            ? "flex min-h-[calc(100dvh-9rem)] flex-col pt-6"
            : chatActive
              ? "sticky bottom-0 z-20 -mx-5 bg-paper/95 px-5 pb-4 pt-3 backdrop-blur"
              : "pt-5"
        }
      >
        {landing && (
          <div className="fade-up mb-6 sm:mb-8">
            <h1 dir="auto" className="max-w-2xl text-balance font-serif text-[1.6rem] font-medium leading-[1.14] tracking-tight text-ink sm:text-[2.7rem] sm:leading-[1.12]">
              {t(chatView ? "chat.title" : "hero.title")}
            </h1>
            <p dir="auto" className="mt-3 max-w-xl text-[14px] leading-relaxed text-muted sm:mt-4 sm:text-[16px]">
              {t(chatView ? "chat.subtitle" : "hero.subtitle")}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 sm:mt-7 sm:gap-x-10 sm:gap-y-4">
              {/* all three count only the channels this account can see (set by /api/channels) */}
              <Stat n={totals ? heroVideos(totals.videos) : "…"} label={t("hero.videos")} />
              <span className="hidden h-10 w-px bg-line sm:block" />
              <Stat n={totals ? heroMoments(totals.moments) : "…"} label={t("hero.moments")} />
              <span className="hidden h-10 w-px bg-line sm:block" />
              <Stat n={channels.length ? String(channels.length) : "…"} label={t("hero.channels")} />
            </div>
          </div>
        )}

        {/* anchored to the bottom of the viewport on landing */}
        <div className={landing ? "mt-auto" : ""}>
          {/* suggestions */}
          {landing && (
            <div className="fade-up mb-5">
              <p className="mb-2.5 text-xs text-faint">{t("hero.try")}</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {EX_KEYS.map((k) => {
                  const ex = t(k);
                  return (
                    <button
                      key={k}
                      dir="auto"
                      onClick={() => {
                        setQ(ex);
                        send(ex);
                      }}
                      className="rounded-lg border border-line bg-raised/60 px-3.5 py-2 text-start text-[13.5px] text-muted transition hover:border-line2 hover:text-ink"
                    >
                      {ex}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* controls ABOVE the bar: scope / cost on top, the pickers sit right above the bar */}
          {channels.length > 0 && (
            <>
              {/* compact dropdowns: always on phones, and on desktop too once a question is asked
                  (the ask bar sits at the top then, so the expanded controls would just clutter) */}
              <div className={`${chatActive ? "mb-2.5" : "mb-4"} flex items-center justify-end gap-2 ${landing ? "lg:hidden" : ""}`}>
                {/* the controls sit in one group; the "pick a channel" note floats outside it (out of the
                    layout), so nothing shifts when it appears: to the left of the controls, or - on a
                    phone in Research, where the row is full - just above them */}
                <div className="relative flex flex-wrap items-center justify-end gap-2">
                  {noneSelected && (
                    <span
                      className={`pointer-events-none absolute whitespace-nowrap text-[13px] text-danger ${
                        chatView
                          ? "end-full top-1/2 me-2 -translate-y-1/2"
                          : "bottom-full end-0 mb-1.5 sm:bottom-auto sm:end-full sm:top-1/2 sm:mb-0 sm:me-2 sm:-translate-y-1/2"
                      }`}
                    >
                      {t("controls.pickChannel")}
                    </span>
                  )}
                  {!chatView && <StyleToggle value={style} onChange={setStyle} />}
                  {speakers.length > 0 && (
                    <SpeakerPicker speakers={speakers} channels={channels} selected={selected} onChange={pickSpeakers} favourites={favourites} onStar={star} compact dropUp={landing || chatActive} />
                  )}
                  <ModeDropup
                    modes={displayModes}
                    mode={mode}
                    onChange={setMode}
                    dropUp={landing || chatActive}
                    keeps={chatView ? CHAT_KEEPS : undefined}
                    showCost={isAdmin}
                  />
                </div>
              </div>

              {/* desktop landing only: channel + scope (left); mode + cost + explainer (right) */}
              <div className={landing ? "mb-3 hidden gap-3 lg:flex lg:items-end lg:justify-between" : "hidden"}>
                <div className="flex flex-col items-start gap-2">
                  {noneSelected ? (
                    <p className="text-[13px] text-danger">{t("controls.pickOne")}</p>
                  ) : selected.size === speakers.length ? null : (
                    <p className="text-[13px] text-faint">
                      {t("controls.speakerCount", { n: selected.size, s: selected.size === 1 ? "" : "s" })}
                    </p>
                  )}
                  {speakers.length > 0 && <SpeakerPicker speakers={speakers} channels={channels} selected={selected} onChange={pickSpeakers} favourites={favourites} onStar={star} />}
                </div>
                <div className="flex flex-col items-end gap-2">
                  {!chatView && <ModeExplainer modes={displayModes} showCost={isAdmin} />}
                  {isAdmin && (
                    <p className="text-[13px] text-gold2">{t(chatView ? "controls.perMessage" : "controls.perAnswer", { price: aed(modeUsd) })}</p>
                  )}
                  <div className="flex items-center gap-2">
                    {!chatView && <StyleToggle value={style} onChange={setStyle} />}
                    <ModePicker modes={displayModes} mode={mode} onChange={setMode} showCost={isAdmin} />
                  </div>
                </div>
              </div>

              {/* admin "Custom" depth: the two dials + live estimate, shown when that mode is picked */}
              {mode === "custom" && isAdmin && !chatView && (
                <div className="mb-3 flex justify-end">
                  <CustomControls
                    moments={customMoments}
                    tokens={customTokens}
                    onMoments={setCustomMoments}
                    onTokens={setCustomTokens}
                    usd={customUsd}
                  />
                </div>
              )}
            </>
          )}

          {/* ask bar */}
          <form onSubmit={onSubmit}>
            <div className="group flex items-end gap-2 rounded-2xl border border-line bg-raised/90 p-2 ps-4 shadow-[0_2px_8px_rgba(35,33,27,0.04),0_14px_40px_-20px_rgba(35,33,27,0.25)] backdrop-blur transition focus-within:border-accent focus-within:shadow-[0_2px_8px_rgba(15,107,87,0.06),0_14px_40px_-18px_rgba(15,107,87,0.3)]">
              <textarea
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(q);
                  }
                }}
                rows={1}
                dir={q ? "auto" : lang === "ar" ? "rtl" : "ltr"} // the placeholder follows the interface
                placeholder={t(chatView ? "chat.placeholder" : asked ? "ask.another" : "ask.placeholder")}
                aria-label={t(chatView ? "view.chat" : "ask.submit")}
                enterKeyHint={chatView ? "send" : "search"}
                /* 16px keeps iOS Safari from auto-zooming when the field is focused */
                className="max-h-40 flex-1 resize-none bg-transparent py-[5px] text-base leading-relaxed text-ink outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-faint"
              />
              {writing ? (
                // keyed: as one and the same button it would turn into Send under the finger, and send
                <button key="stop" type="button" onClick={stop} aria-label={t("ask.stop")} title={t("ask.stop")} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ink text-paper transition hover:opacity-85">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <rect x="3" y="3" width="18" height="18" rx="4" />
                  </svg>
                </button>
              ) : (
              <button
                key="send"
                type="submit"
                disabled={!q.trim() || noneSelected || archive.state === "updating"}
                aria-label={t("ask.submit")}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent text-paper transition enabled:hover:bg-accent2 disabled:opacity-30"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M12 19V5M12 5l-6 6M12 5l6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              )}
            </div>
            {!chatView && !user.isAnonymous && usedToday > 0 && dailyCap - usedToday <= 3 && (
              <p dir="auto" className="mt-2 text-[12.5px] text-muted">{t("ask.left", { n: Math.max(0, dailyCap - usedToday), time: resetTime(lang) })}</p>
            )}
            {!chatView && user.isAnonymous && usedToday > 0 && (
              <p dir="auto" className="mt-2 text-[12.5px] text-muted">{t("ask.leftGuest", { n: Math.max(0, GUEST_CAP - usedToday) })}</p>
            )}
          </form>
        </div>

      </section>

      {/* conversation area */}
      {!chatView && asked && (
        <section className="mt-9">
          {/* topical answers are AI-synthesized, so flag that up front (verbatim quotes don't need it, and
              "By scholar" opens with the scholar's own words and says it underneath) */}
          {answerStyle === "topical" && (status === "streaming" || (status === "done" && result && !result.empty)) && (
            <div dir="auto" className="mb-5 flex items-start gap-2 rounded-lg border border-gold/30 bg-gold/[0.05] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-gold2">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden className="mt-0.5 shrink-0">
                <path d="M12 9v4m0 4h.01M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t("style.disclaimer")}</span>
            </div>
          )}
          <div className="flex items-start justify-between gap-4">
            <AskedQuestion key={asked} text={asked} searched={answerSearched} />
            {answerStyle === "moments" ? null /* the videos are in the answer itself */ : status === "done" && result && !result.empty && result.sources.length > 0 ? (
              <button
                type="button"
                onClick={() => document.getElementById("sources")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised/60 px-2.5 py-1 text-[12px] text-muted transition hover:border-line2 hover:text-ink"
              >
                {t("answer.skip")}
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M12 5v14M12 19l-6-6M12 19l6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            ) : status === "loading" || status === "streaming" ? (
              // sources aren't ready yet: show the chip with a glow rotating round its border
              <span
                className="skip-loading mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised/60 px-2.5 py-1 text-[12px] text-muted"
                aria-label={t("answer.findingVideos")}
                title={`${t("answer.findingVideos")}…`}
              >
                {t("answer.skip")}
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden className="opacity-60">
                  <path d="M12 5v14M12 19l-6-6M12 19l6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            ) : null}
          </div>

          {status === "done" && result && !result.empty && style !== answerStyle && (
            <p dir="auto" className="mt-3 text-[13px] text-muted">
              {t("answer.shownAs", { style: t(`style.${answerStyle}`) })}{" "}
              <button type="button" onClick={() => send(asked)} className="py-1 font-medium text-accent hover:underline">
                {t("answer.redo", { style: t(`style.${style}`) })}
              </button>
            </p>
          )}

          {status === "loading" && <Loading stage={stage} moments={momentsLabel} />}
          {status === "loading" && reconnecting && <Reconnecting />}
          {status === "loading" && <EarlyClips clips={clips} />}

          {status === "streaming" && (
            <StreamingAnswer text={streamText} question={asked ?? undefined} onCite={scrollToSource} moments={answerStyle === "moments" ? streamSrcs : undefined} fold={fold} />
          )}
          {status === "streaming" && reconnecting && <Reconnecting />}
          {/* still there to watch while the answer is written above */}
          {status === "streaming" && answerStyle === "moments" && <EarlyClips clips={clips} />}

          {status === "error" && (
            <div role="alert" className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-danger/25 bg-danger/[0.06] px-4 py-3 text-sm text-danger">
              <span dir="auto" className="min-w-0 flex-1 basis-60">{error}</span>
              {!limitHit && (
                <button type="button" onClick={() => send(asked)} className="shrink-0 rounded-lg border border-danger/30 px-3 py-1.5 text-[13px] transition hover:bg-danger/10">
                  {t("chat.retry")}
                </button>
              )}
            </div>
          )}

          {status === "done" && result && <AnswerView result={result} onCite={scrollToSource} style={answerStyle} fold={fold} onRetry={() => send(asked)} onAnother={askAnother} onFollowUp={followUp} shareId={user.isAnonymous ? null : currentChatId} />}
        </section>
      )}

      {/* citation clicked before its source card exists yet (sources stream in after the answer) */}
      {citeToast && (
        <div
          role="status"
          dir="auto"
          style={{ left: citeToast.x, top: Math.max(citeToast.y - 12, 12) }}
          className="fade-up pointer-events-none fixed z-50 max-w-[240px] -translate-x-1/2 -translate-y-full rounded-lg border border-line bg-raised px-3 py-2 text-center text-[12.5px] leading-snug text-ink shadow-[0_12px_34px_-10px_rgba(35,33,27,0.45)]"
        >
          {citeToast.msg}
        </div>
      )}

      {/* jump-back: appears after a citation jump, returns you to where you were reading */}
      {returnY !== null && (
        <button
          type="button"
          aria-label={t("aria.back")}
          onClick={() => {
            window.scrollTo({ top: returnY, behavior: "smooth" });
            setReturnY(null);
          }}
          className="fixed bottom-6 left-1/2 z-40 grid h-11 w-11 -translate-x-1/2 place-items-center rounded-full bg-accent text-paper shadow-[0_8px_30px_-6px_rgba(15,107,87,0.5)] transition hover:bg-accent2"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="M12 19V5M12 5l-6 6M12 5l6 6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
        </main>
      </div>
      {/* said aloud by screen readers as an answer goes along */}
      <p role="status" className="sr-only">
        {chatView || !asked ? "" : reconnecting ? t("status.reconnecting") : status === "loading" ? t(STAGE_KEYS[stage], { n: momentsLabel ?? "" }) : status === "streaming" ? t("stage.4") : status === "done" ? t(result?.empty ? "answer.empty" : "status.answerReady") : ""}
      </p>
      {note && (
        <div className="fixed inset-x-0 top-4 z-50 flex justify-center px-4" role="status">
          <p dir="auto" className="fade-up max-w-md rounded-xl border border-line bg-raised px-4 py-2.5 text-[13px] text-ink shadow-lg">{note}</p>
        </div>
      )}
      {undo && (
        <div className="fixed inset-x-0 bottom-6 z-50 flex justify-center px-4" role="status">
          <div className="fade-up flex items-center gap-4 rounded-xl border border-line bg-raised px-4 py-2.5 text-[13px] text-ink shadow-lg">
            {t("sidebar.deleted")}
            <button type="button" onClick={restoreChat} className="-my-1 py-1 font-medium text-accent hover:underline">
              {t("sidebar.undo")}
            </button>
          </div>
        </div>
      )}
    </NameContext.Provider>
  );
}

// The heading a saved question goes under. A question saved a moment ago has no time yet: it is today's.
function ageOf(c: ChatDoc): string {
  const ms = c.createdAt?.toMillis?.();
  const today = new Date().setHours(0, 0, 0, 0);
  return ms === undefined || ms >= today ? "sidebar.today" : ms >= today - 7 * 864e5 ? "sidebar.week" : "sidebar.earlier";
}

/* Collapsible left panel (like an LLM): the user's saved chat history, a "new question" button,
   and the display + account settings at the bottom. An overlay on phones, pinned on desktop. */
function Sidebar({
  open,
  onToggle,
  onClose,
  chats,
  onOlder,
  onJoin,
  currentChatId,
  onOpenChat,
  onDeleteChat,
  onNew,
  email,
  uid,
  usedToday,
  dailyCap,
  chatUsed,
  chatCap,
  isGuest,
  isAdmin,
  onOpenAdmin,
  onOpenClaude,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  chats: ChatDoc[];
  onOlder: (() => void) | "loaded" | null; // there are more than are listed: load them; or they are here
  onJoin: (form: "in" | "up") => void;
  currentChatId: string | null;
  onOpenChat: (c: ChatDoc) => void;
  onDeleteChat: (id: string) => void;
  onNew: () => void;
  email: string;
  uid: string;
  usedToday: number;
  dailyCap: number;
  chatUsed: number;
  chatCap: number;
  isGuest: boolean;
  isAdmin: boolean;
  onOpenAdmin: () => void;
  onOpenClaude: () => void;
}) {
  const { t } = useLang();
  const [find, setFind] = useState("");
  const wanted = foldName(find);
  const shown = wanted ? chats.filter((c) => foldName(c.q).includes(wanted)) : chats;
  return (
    <>
      {/* kept mounted and faded (not abruptly unmounted) so iOS repaints the safe-area strips cleanly */}
      <div
        onClick={onClose}
        aria-hidden
        className={`fixed inset-0 z-30 bg-black/40 transition-opacity duration-200 sm:hidden ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <aside
        inert={!open}
        className={`fixed inset-y-0 start-0 z-40 flex w-[264px] flex-col border-line bg-raised transition-transform duration-200 ltr:left-0 ltr:border-r rtl:right-0 rtl:border-l ${
          open ? "translate-x-0" : "ltr:-translate-x-full rtl:translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between px-3 py-3">
          <button type="button" onClick={onNew} aria-label="La Tafti — new question" className="-m-1 rounded-md p-1 transition hover:opacity-75">
            <Wordmark />
          </button>
          <button type="button" onClick={onToggle} aria-label={t("aria.collapse")} title={t("aria.collapse")} className="rounded-md p-1.5 text-faint transition hover:bg-line/40 hover:text-ink">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden className="rtl:-scale-x-100">
              <path d="m15 6-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        <div className="px-3 pb-2">
          <button type="button" onClick={onNew} className="flex w-full items-center gap-2 rounded-lg border border-line bg-paper px-3 py-2 text-sm font-medium text-ink transition hover:border-line2">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            {t("sidebar.new")}
          </button>
        </div>

        {(chats.length > 7 || find) && (
          <div className="px-3 pb-2">
            <input
              type="search"
              dir="auto"
              value={find}
              onChange={(e) => {
                setFind(e.target.value);
                if (typeof onOlder === "function") onOlder();
              }}
              placeholder={t("sidebar.find")}
              aria-label={t("sidebar.find")}
              className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-base text-ink outline-none transition placeholder:text-faint focus:border-accent sm:text-[13px]"
            />
          </div>
        )}

        <nav className="flex-1 overflow-y-auto px-2 py-1">
          {chats.length === 0 ? (
            <p className="px-2 py-3 text-[12px] leading-relaxed text-faint">{t("sidebar.empty")}</p>
          ) : !shown.length ? (
            <p dir="auto" className="px-2 py-3 text-[12px] leading-relaxed text-faint">{t("sidebar.notFound")}</p>
          ) : (
            shown.map((c, i) => (
              <Fragment key={c.id}>
              {ageOf(c) !== (i ? ageOf(shown[i - 1]) : "") && (
                <p className="px-2.5 pb-1 pt-3 text-[11px] font-medium text-faint">{t(ageOf(c))}</p>
              )}
              <div
                className={`group/chat relative rounded-lg transition ${c.id === currentChatId ? "bg-line/60" : "hover:bg-line/30"}`}
              >
                <button type="button" onClick={() => onOpenChat(c)} title={c.q} className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-2 pe-9 text-start text-[13px] text-ink">
                  {c.kind === "chat" && (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-label={t("view.chat")} className="shrink-0 text-accent">
                      <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                    </svg>
                  )}
                  <span dir="auto" className="min-w-0 flex-1 truncate">{c.q}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteChat(c.id)}
                  aria-label={t("aria.deleteQuestion")}
                  title={t("aria.deleteQuestion")}
                  className="absolute inset-y-0 end-0 grid w-9 place-items-center rounded text-faint opacity-100 transition hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover/chat:opacity-100"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m2 0v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
              </Fragment>
            ))
          )}
          {typeof onOlder === "function" && !find && (
            <button type="button" onClick={onOlder} className="mt-1 w-full rounded-lg px-2.5 py-2 text-start text-[12px] text-accent transition hover:bg-line/30">
              {t("sidebar.older")}
            </button>
          )}
        </nav>

        <div className="space-y-2.5 border-t border-line p-3">
          <div className="flex items-center justify-between text-[13px] text-muted">
            <span>{t("sidebar.theme")}</span>
            <ThemeSelector />
          </div>
          {!isGuest && (
            <button
              type="button"
              onClick={onOpenClaude}
              className="flex w-full items-center gap-2 border-t border-line pt-2.5 text-start text-[13px] text-muted transition hover:text-ink"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7Zm5 9v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {t("sidebar.claude")}
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="flex w-full items-center gap-2 border-t border-line pt-2.5 text-start text-[13px] text-muted transition hover:text-ink"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M12 3 4 6v6c0 4.5 3.2 7.3 8 9 4.8-1.7 8-4.5 8-9V6l-8-3Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              {t("sidebar.admin")}
            </button>
          )}
          {isGuest && (
            <button type="button" onClick={() => onJoin("up")} className="w-full rounded-lg border border-accent px-3 py-2 text-[13px] font-medium text-accent transition hover:bg-accent/10">
              {t("guest.prompt.create")}
            </button>
          )}
          <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5">
            <div className="min-w-0">
              <p className="truncate text-[12px] text-ink" dir={isGuest ? "auto" : "ltr"} title={email}>
                {isGuest ? t("guest.label") : email || "Signed in"}
              </p>
              <p className="text-[11px] text-faint">
                {isGuest
                  ? t("guest.usage", { used: usedToday, cap: dailyCap })
                  : t("sidebar.answersToday", { used: usedToday, cap: dailyCap })}
              </p>
              <p className="text-[11px] text-faint">{t("sidebar.chatToday", { used: chatUsed, cap: chatCap })}</p>
              <p className="text-[11px] text-faint">
                {t("sidebar.accountId")} <bdi className="select-all font-mono">{accountId(uid)}</bdi>
              </p>
            </div>
            <button type="button" onClick={() => signOutUser()} aria-label={t("aria.signout")} title={t("aria.signout")} className="shrink-0 rounded-md p-1.5 text-faint transition hover:bg-line/40 hover:text-ink rtl:-scale-x-100">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M15 12H3m0 0 3.5-3.5M3 12l3.5 3.5M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <div className="flex items-center gap-2 pt-0.5 text-[11px] text-faint">
            <a href="/about" className="transition hover:text-ink">{t("footer.about")}</a>
            <span aria-hidden>·</span>
            <a href="/privacy" className="transition hover:text-ink">{t("footer.privacy")}</a>
            <span aria-hidden>·</span>
            <a href="/terms" className="transition hover:text-ink">{t("footer.terms")}</a>
          </div>
        </div>
      </aside>
    </>
  );
}

/* Admin-only: raise or reset each account's per-day answer limit. Every action is re-checked
   server-side, so this panel can't grant anything the caller isn't already allowed to do. */
type AdminUser = { uid: string; guest: boolean; me: boolean; cap: number | null; usedToday: number; show: string[] };
type NamedChannel = { slug: string; name: string };

function AdminPanel({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  const [tab, setTab] = useState<"accounts" | "channels">("accounts");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal>
      <div className="absolute inset-0 bg-black/50" onClick={onClose} aria-hidden />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-raised shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex gap-1">
            {(["accounts", "channels"] as const).map((tb) => (
              <button
                key={tb}
                type="button"
                onClick={() => setTab(tb)}
                className={`rounded-md px-3 py-1.5 text-[13px] transition ${
                  tab === tb ? "bg-line/60 text-ink" : "text-muted hover:text-ink"
                }`}
              >
                {t(tb === "accounts" ? "admin.tab.accounts" : "admin.tab.channels")}
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} aria-label={t("admin.close")} className="rounded-md p-1.5 text-faint transition hover:bg-line/40 hover:text-ink">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {tab === "accounts" ? <AccountsTab /> : <ChannelsTab />}
      </div>
    </div>
  );
}

function AccountsTab() {
  const { t } = useLang();
  const [rows, setRows] = useState<AdminUser[]>([]);
  const [defaultCap, setDefaultCap] = useState(DAILY_CAP);
  const [defaultVal, setDefaultVal] = useState(""); // the default-cap input (site-wide, admin-editable)
  const [savingDefault, setSavingDefault] = useState(false);
  const [hiddenChannels, setHiddenChannels] = useState<NamedChannel[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState("");
  const [savingUid, setSavingUid] = useState<string | null>(null);
  const [savingChUid, setSavingChUid] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await idToken();
        const r = await fetch("/api/admin/users", { headers: { Authorization: `Bearer ${token}` } });
        const d = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) {
          setErr(d.error || t("admin.couldntLoadAccounts"));
          setStatus("error");
          return;
        }
        setRows(d.users || []);
        setDefaultCap(d.defaultCap ?? DAILY_CAP);
        setDefaultVal(String(d.defaultCap ?? DAILY_CAP));
        setHiddenChannels(Array.isArray(d.hiddenChannels) ? d.hiddenChannels : []);
        setStatus("ready");
      } catch {
        if (alive) {
          setErr(t("admin.couldntReach"));
          setStatus("error");
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // set the site-wide default daily limit for everyone (admin only; the brain re-checks on each ask)
  async function saveDefaultCap() {
    const n = Number(defaultVal);
    if (!Number.isFinite(n) || n < 1) return;
    setSavingDefault(true);
    try {
      const token = await idToken();
      const r = await fetch("/api/admin/cap", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ defaultCap: n }),
      });
      if (r.ok) setDefaultCap(n);
    } finally {
      setSavingDefault(false);
    }
  }

  async function saveCap(uid: string, cap: number | null) {
    setSavingUid(uid);
    try {
      const token = await idToken();
      const r = await fetch("/api/admin/cap", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ uid, cap }),
      });
      if (r.ok) setRows((rs) => rs.map((u) => (u.uid === uid ? { ...u, cap } : u)));
    } finally {
      setSavingUid(null);
    }
  }

  async function saveChannels(uid: string, show: string[]) {
    setSavingChUid(uid);
    try {
      const token = await idToken();
      const r = await fetch("/api/admin/user-channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ uid, show }),
      });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        const saved = Array.isArray(d.show) ? d.show : show;
        setRows((rs) => rs.map((u) => (u.uid === uid ? { ...u, show: saved } : u)));
      }
    } finally {
      setSavingChUid(null);
    }
  }

  return (
    <>
      <p className="px-5 pt-3 text-[12px] leading-relaxed text-faint">
        {t("admin.accounts.help", { cap: defaultCap })}
        {hiddenChannels.length > 0 ? t("admin.accounts.helpChannels") : ""}
      </p>
      <div className="flex items-center gap-2 px-5 pb-1 pt-2">
        <span className="text-[12px] font-medium text-ink">{t("admin.defaultCapLabel")}</span>
        <input
          inputMode="numeric"
          value={defaultVal}
          onChange={(e) => setDefaultVal(e.target.value.replace(/[^0-9]/g, ""))}
          placeholder={String(defaultCap)}
          aria-label={t("admin.defaultCapLabel")}
          className="w-16 rounded-md border border-line bg-paper px-2 py-1 text-end text-[13px] text-ink outline-none focus:border-line2"
        />
        <button
          type="button"
          onClick={saveDefaultCap}
          disabled={savingDefault || defaultVal.trim() === "" || Number(defaultVal) === defaultCap}
          className="shrink-0 rounded-md border border-line px-2.5 py-1 text-[12px] text-muted transition enabled:hover:border-line2 enabled:hover:text-ink disabled:opacity-40"
        >
          {savingDefault ? "…" : t("admin.save")}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-3">
        {status === "loading" && <p className="px-2 py-6 text-center text-sm text-faint">{t("admin.loading")}</p>}
        {status === "error" && <p className="px-2 py-6 text-center text-sm text-danger">{err}</p>}
        {status === "ready" && rows.length === 0 && <p className="px-2 py-6 text-center text-sm text-faint">{t("admin.noAccounts")}</p>}
        {status === "ready" &&
          rows.map((u) => (
            <AdminRow
              key={u.uid}
              user={u}
              defaultCap={defaultCap}
              hiddenChannels={hiddenChannels}
              saving={savingUid === u.uid}
              savingChannels={savingChUid === u.uid}
              onSave={(cap) => saveCap(u.uid, cap)}
              onSaveChannels={(show) => saveChannels(u.uid, show)}
            />
          ))}
      </div>
    </>
  );
}

/* Choose which channels are hidden from non-admin accounts (enforced server-side in /api/ask too). */
function ChannelsTab() {
  const { t } = useLang();
  const [channels, setChannels] = useState<{ slug: string; name: string }[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<NameMap>({});
  const [origHidden, setOrigHidden] = useState("[]");
  const [origNames, setOrigNames] = useState("{}");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await idToken();
        const r = await fetch("/api/admin/channels", { headers: { Authorization: `Bearer ${token}` } });
        const d = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) {
          setErr(d.error || t("admin.couldntLoadChannels"));
          setStatus("error");
          return;
        }
        const hid: string[] = Array.isArray(d.hidden) ? d.hidden : [];
        const nm: NameMap = d.names && typeof d.names === "object" ? d.names : {};
        setChannels(Array.isArray(d.channels) ? d.channels : []);
        setHidden(new Set(hid));
        setNames(nm);
        setOrigHidden(JSON.stringify([...hid].sort()));
        setOrigNames(normNames(nm));
        setStatus("ready");
      } catch {
        if (alive) {
          setErr(t("admin.couldntReach"));
          setStatus("error");
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const dirty = JSON.stringify([...hidden].sort()) !== origHidden || normNames(names) !== origNames;

  function toggle(slug: string) {
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  function setName(slug: string, field: "en" | "ar", value: string) {
    setNames((n) => ({ ...n, [slug]: { ...n[slug], [field]: value } }));
  }

  async function save() {
    setSaving(true);
    try {
      const token = await idToken();
      const clean = cleanNames(names);
      const r = await fetch("/api/admin/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ hidden: [...hidden], names: clean }),
      });
      if (r.ok) {
        setOrigHidden(JSON.stringify([...hidden].sort()));
        setOrigNames(normNames(clean));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <p className="px-5 pt-3 text-[12px] leading-relaxed text-faint">{t("admin.channels.help")}</p>
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {status === "loading" && <p className="px-2 py-6 text-center text-sm text-faint">{t("admin.loading")}</p>}
        {status === "error" && <p className="px-2 py-6 text-center text-sm text-danger">{err}</p>}
        {status === "ready" && channels.length === 0 && <p className="px-2 py-6 text-center text-sm text-faint">{t("admin.noChannels")}</p>}
        {status === "ready" &&
          channels.map((c) => {
            const isHidden = hidden.has(c.slug);
            const nm = names[c.slug] || {};
            return (
              <div key={c.slug} className="rounded-lg px-2 py-2 hover:bg-line/20">
                <div className="flex items-center justify-between gap-2">
                  <span className={`min-w-0 flex-1 truncate text-[13px] ${isHidden ? "text-faint line-through" : "text-ink"}`} title={c.name}>
                    {c.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggle(c.slug)}
                    className={`shrink-0 rounded-md border px-2.5 py-1 text-[12px] transition ${
                      isHidden
                        ? "border-line text-faint hover:text-ink"
                        : "border-accent/40 text-accent hover:border-accent"
                    }`}
                  >
                    {isHidden ? t("admin.hidden") : t("admin.visible")}
                  </button>
                </div>
                <div className="mt-1.5 flex gap-1.5">
                  <input
                    value={nm.en ?? ""}
                    onChange={(e) => setName(c.slug, "en", e.target.value)}
                    placeholder={t("admin.channels.enName")}
                    dir="ltr"
                    className="min-w-0 flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[12px] text-ink outline-none transition focus:border-accent"
                  />
                  <input
                    value={nm.ar ?? ""}
                    onChange={(e) => setName(c.slug, "ar", e.target.value)}
                    placeholder={t("admin.channels.arName")}
                    dir="rtl"
                    className="min-w-0 flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[12px] text-ink outline-none transition focus:border-accent"
                  />
                </div>
              </div>
            );
          })}
      </div>
      {status === "ready" && (
        <div className="flex items-center justify-end border-t border-line px-4 py-3">
          <button
            type="button"
            onClick={save}
            disabled={saving || !dirty}
            className="rounded-md border border-line px-3 py-1.5 text-[13px] text-muted transition enabled:hover:border-line2 enabled:hover:text-ink disabled:opacity-40"
          >
            {saving ? t("admin.saving") : t("admin.saveChanges")}
          </button>
        </div>
      )}
    </>
  );
}

function AdminRow({
  user,
  defaultCap,
  hiddenChannels,
  saving,
  savingChannels,
  onSave,
  onSaveChannels,
}: {
  user: AdminUser;
  defaultCap: number;
  hiddenChannels: NamedChannel[];
  saving: boolean;
  savingChannels: boolean;
  onSave: (cap: number | null) => void;
  onSaveChannels: (show: string[]) => void;
}) {
  const { t } = useLang();
  const [val, setVal] = useState(user.cap != null ? String(user.cap) : "");
  const [expanded, setExpanded] = useState(false);
  const [show, setShow] = useState<Set<string>>(new Set(user.show));
  const norm = val.trim() === "" ? null : Number(val);
  const dirty = norm !== user.cap;
  const showDirty = JSON.stringify([...show].sort()) !== JSON.stringify([...user.show].sort());

  return (
    <div className="rounded-lg px-2 py-2 hover:bg-line/20">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] text-ink" title={user.uid}>
            <bdi className="font-mono">{accountId(user.uid)}</bdi>
            {(user.me || user.guest) && <span className="text-[11px] text-faint"> · {t(user.me ? "admin.you" : "guest.label")}</span>}
          </p>
          <p className="text-[11px] text-faint">
            {t("admin.today", { used: user.usedToday, cap: user.cap ?? defaultCap })}
            {user.cap == null ? t("admin.default") : ""}
          </p>
        </div>
        <input
          inputMode="numeric"
          value={val}
          onChange={(e) => setVal(e.target.value.replace(/[^0-9]/g, ""))}
          placeholder={String(defaultCap)}
          aria-label={`Daily limit for ${accountId(user.uid)}`}
          className="w-16 rounded-md border border-line bg-paper px-2 py-1 text-end text-[13px] text-ink outline-none focus:border-line2"
        />
        <button
          type="button"
          onClick={() => onSave(norm)}
          disabled={saving || !dirty}
          className="shrink-0 rounded-md border border-line px-2.5 py-1 text-[12px] text-muted transition enabled:hover:border-line2 enabled:hover:text-ink disabled:opacity-40"
        >
          {saving ? "…" : t("admin.save")}
        </button>
      </div>

      {hiddenChannels.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="mt-1.5 flex items-center gap-1 text-[11px] text-faint transition hover:text-ink"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden className={`transition-transform rtl:-scale-x-100 ${expanded ? "rotate-90" : ""}`}>
              <path d="m9 6 6 6-6 6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {t("admin.channelAccess")}{show.size ? t("admin.shownCount", { n: show.size }) : ""}
          </button>
          {expanded && (
            <div className="mt-1.5 space-y-1 rounded-md border border-line/70 p-2">
              {hiddenChannels.map((c) => {
                const on = show.has(c.slug);
                return (
                  <div key={c.slug} className="flex items-center justify-between gap-2">
                    <span className={`min-w-0 flex-1 truncate text-[12px] ${on ? "text-ink" : "text-faint"}`} title={c.name}>{c.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setShow((s) => {
                          const n = new Set(s);
                          if (n.has(c.slug)) n.delete(c.slug);
                          else n.add(c.slug);
                          return n;
                        })
                      }
                      className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] transition ${
                        on ? "border-accent/40 text-accent hover:border-accent" : "border-line text-faint hover:text-ink"
                      }`}
                    >
                      {on ? t("admin.shown") : t("admin.hidden")}
                    </button>
                  </div>
                );
              })}
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => onSaveChannels([...show])}
                  disabled={savingChannels || !showDirty}
                  className="rounded-md border border-line px-2.5 py-1 text-[11px] text-muted transition enabled:hover:border-line2 enabled:hover:text-ink disabled:opacity-40"
                >
                  {savingChannels ? "…" : t("admin.saveAccess")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* Research (one long cited briefing) vs. Chat (a conversation). Sits under the language switch. */
function ViewToggle({ value, onChange }: { value: "research" | "chat"; onChange: (v: "research" | "chat") => void }) {
  const { t } = useLang();
  return (
    <div className="inline-flex items-center rounded-full border border-line bg-raised/70 p-0.5 text-[12px] leading-none">
      {(["research", "chat"] as const).map((v) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`relative rounded-full px-2.5 py-1 transition-colors after:absolute after:inset-x-0 after:-inset-y-1 ${
            value === v ? "bg-accent/12 font-medium text-accent" : "text-faint hover:text-muted"
          }`}
        >
          {t(`view.${v}`)}
        </button>
      ))}
    </div>
  );
}

/* The Chat conversation: each message, its reply (streaming in), and the reply's sources folded
   away under a chip until opened or a citation is tapped. */
function ChatThread({
  turns,
  onRetry,
  onResearch,
  momentsLabel,
}: {
  turns: Turn[];
  onRetry: (i: number) => void;
  onResearch: (q: string) => void;
  momentsLabel?: string;
}) {
  const { t } = useLang();
  return (
    // tall enough that the pinned message bar starts at the bottom of the screen, like a chat app
    <section className="pt-2">
      <div dir="auto" className="mb-6 flex items-start gap-2 rounded-lg border border-gold/30 bg-gold/[0.05] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-gold2">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden className="mt-0.5 shrink-0">
          <path d="M12 9v4m0 4h.01M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>{t("chat.disclaimer")}</span>
      </div>
      <div className="space-y-7">
        {turns.map((tn, i) => (
          <ChatTurnView key={i} tn={tn} i={i} last={i === turns.length - 1} onRetry={onRetry} onResearch={onResearch} momentsLabel={momentsLabel} />
        ))}
      </div>
    </section>
  );
}

const UNFOLDED: Fold = { open: true, toggle: () => {} }; // (in Chat nothing folds away)
function ChatTurnView({
  tn,
  i,
  last,
  onRetry,
  onResearch,
  momentsLabel,
}: {
  tn: Turn;
  i: number;
  last: boolean; // the newest exchange keeps a screen's height, so a new message can scroll to the top
  onRetry: (i: number) => void;
  onResearch: (q: string) => void;
  momentsLabel?: string;
}) {
  const { t } = useLang();
  const [srcOpen, setSrcOpen] = useState(false);
  const [vidOpen, setVidOpen] = useState(false);
  const status = tn.status ?? "done";
  const nVideos = (tn.videos ?? []).reduce((n, g) => n + g.videos.length, 0);
  const text = stripEchoedQuestion(tn.answer || "", tn.q);
  const placed = useMemo(() => (tn.style === "moments" ? placeQuotes(tn.answer, tn.sources) : tn.sources), [tn]);

  // a citation opens this reply's sources and jumps to the card
  function onCite(n: number) {
    setSrcOpen(true);
    // the cards mount once the list opens: wait for this one, then jump to it
    let tries = 0;
    const go = () => {
      const el = document.getElementById(`chat-${i}-src-${n}`);
      if (!el) {
        if (++tries < 20) setTimeout(go, 50);
        return;
      }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("src-hit");
      setTimeout(() => el.classList.remove("src-hit"), 1600);
    };
    go();
  }

  return (
    <div id={`chat-turn-${i}`} className={`fade-up scroll-mt-4 ${last ? "min-h-[calc(100dvh-14rem)]" : ""}`}>
      {/* the message */}
      <div className="flex justify-end">
        <div dir="auto" className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-ee-md bg-line/45 px-4 py-2.5 text-[15px] leading-relaxed text-ink">
          {tn.q}
        </div>
      </div>

      {/* the reply */}
      <div className="mt-4">
        {status === "loading" && (
          <div>
            <div className="relative h-0.5 w-40 overflow-hidden rounded-full bg-line sweep" />
            <p className="mt-3 text-sm text-muted">
              {tn.stage === "writing"
                ? t("chat.writing")
                : tn.stage === "reading"
                  ? t("stage.3")
                  : momentsLabel
                    ? t("stage.2n", { n: momentsLabel })
                    : t("chat.searching")}
              …
            </p>
          </div>
        )}
        {(status === "streaming" || status === "done") && text && (
          <article dir={answerDir(text)} className="max-w-[66ch] text-base leading-[1.8] text-ink">
            {tn.style === "moments" ? renderMoments(text, onCite, placed, UNFOLDED) : renderAnswer(text, (n) => onCite(n))}
            {status === "streaming" && (
              <span className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[0.18em] animate-pulse bg-accent align-middle" aria-hidden />
            )}
          </article>
        )}
        {status === "error" && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-danger/25 bg-danger/[0.06] px-4 py-3 text-sm text-danger">
            <span className="min-w-0 flex-1">{tn.error || t("err.generic")}</span>
            <button type="button" onClick={() => onRetry(i)} className="shrink-0 rounded-lg border border-danger/30 px-2.5 py-1 text-xs transition hover:bg-danger/10">
              {t("chat.retry")}
            </button>
          </div>
        )}

        {/* sources chip, cost, and the hand-off to a full Research answer */}
        {status === "done" && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px]">
            {tn.sources.length > 0 && (
              <button
                type="button"
                onClick={() => setSrcOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised/60 px-2.5 py-1 text-muted transition hover:border-line2 hover:text-ink"
              >
                {srcOpen ? t("chat.hideSources") : t("chat.sources", { n: tn.sources.length, s: tn.sources.length === 1 ? "" : "s" })}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className={srcOpen ? "rotate-180" : ""}>
                  <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            {nVideos > 0 && (
              <button
                type="button"
                onClick={() => setVidOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised/60 px-2.5 py-1 text-muted transition hover:border-line2 hover:text-ink"
              >
                {vidOpen ? t("chat.hideVideos") : t("chat.videos", { n: nVideos, s: nVideos === 1 ? "" : "s" })}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className={vidOpen ? "rotate-180" : ""}>
                  <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            <button type="button" onClick={() => onResearch(tn.q)} className="inline-flex items-center gap-1 text-accent transition hover:underline">
              {t("chat.research")}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className="rtl:-scale-x-100">
                <path d="M5 12h14m0 0-5-5m5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {typeof tn.cost_usd === "number" && tn.cost_usd > 0 && (
              <span className="text-faint">≈ {aed(tn.cost_usd)}</span>
            )}
          </div>
        )}
        {status === "done" && vidOpen && nVideos > 0 && <VideoList groups={tn.videos ?? []} />}
        {status === "done" && srcOpen && tn.sources.length > 0 && (
          <div className="mt-3 space-y-2">
            {placed.map((s) => (
              <SourceCard key={s.n} s={s} anchor={`chat-${i}-src-${s.n}`} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* The archive videos whose titles matched a Chat message: each series with its videos in lesson
   order, every one a link to the video on YouTube. */
function VideoList({ groups }: { groups: VideoGroup[] }) {
  const { t } = useLang();
  const nameOf = useContext(NameContext);
  return (
    <div className="mt-3 space-y-3">
      {groups.map((g, gi) => (
        <div key={gi} className="overflow-hidden rounded-xl border border-line bg-raised">
          <div dir="auto" className="border-b border-line px-4 py-2.5">
            <p className="text-sm text-ink">{g.title}</p>
            <p className="mt-0.5 text-xs text-faint">
              {nameOf(g.channel)} · {t("chat.videos", { n: g.count, s: g.count === 1 ? "" : "s" })}
            </p>
          </div>
          <ul className="max-h-80 divide-y divide-line overflow-y-auto">
            {g.videos.map((v, vi) => (
              <li key={vi}>
                <a
                  href={v.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-3 px-4 py-2 text-[13px] transition hover:bg-paper"
                >
                  <span className="w-7 shrink-0 font-serif tabular-nums text-gold">{v.n ?? "·"}</span>
                  <span dir="auto" className="min-w-0 flex-1 truncate text-ink">
                    {/* the number is already in the gold column */}
                    {v.n != null ? v.title.replace(/^\s*\d{1,4}\s*[-–.)_]*\s*/, "") || v.title : v.title}
                  </span>
                  {v.date && <span className="shrink-0 text-xs text-faint">{v.date}</span>}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/* Topical (synthesized, the default), Verbatim (the speakers' own words, original language), or By
   scholar (on trial, to replace both: each scholar's position, key words and the moment to watch). */
function StyleToggle({ value, onChange }: { value: AnswerStyle; onChange: (s: AnswerStyle) => void }) {
  const { t } = useLang();
  return (
    <div className="inline-flex shrink-0 rounded-lg border border-line bg-raised/60 p-0.5 text-[12px]">
      {(["topical", "verbatim", "moments"] as const).map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onChange(s)}
          aria-pressed={value === s}
          className={`whitespace-nowrap rounded-md px-1.5 py-1 transition sm:px-2.5 ${value === s ? "bg-accent/12 font-medium text-accent" : "text-faint hover:text-ink"}`}
        >
          {t(`style.${s}`)}
        </button>
      ))}
    </div>
  );
}

/* Shown when a guest has used their free questions — nudges them to sign up or sign in.
   Making an account keeps the questions asked as a guest. */
function GuestPrompt({ onClose, onJoin }: { onClose: () => void; onJoin: (form: "in" | "up") => void }) {
  const dialog = useDialog(true, onClose);
  const { t } = useLang();
  return (
    <div ref={dialog} className="fixed inset-0 z-[60] flex items-center justify-center p-4 outline-none" role="dialog" aria-modal aria-label={t("guest.prompt.title")}>
      <div className="absolute inset-0 bg-black/50" onClick={onClose} aria-hidden />
      <div className="fade-up relative z-10 w-full max-w-sm overflow-hidden rounded-2xl border border-line bg-raised shadow-xl">
        <div className="px-6 pb-2 pt-6">
          <span className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-accent/10 text-accent">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
              <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.6" />
              <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <h2 dir="auto" className="font-serif text-xl font-medium text-ink">{t("guest.prompt.title")}</h2>
          <p dir="auto" className="mt-2 text-sm leading-relaxed text-muted">{t("guest.prompt.body")}</p>
        </div>
        <div className="space-y-2.5 px-6 pb-6 pt-3">
          <button type="button" onClick={() => onJoin("up")} className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-paper transition hover:bg-accent2">
            {t("guest.prompt.create")}
          </button>
          <button type="button" onClick={() => onJoin("in")} className="w-full rounded-lg border border-line bg-raised px-4 py-2.5 text-sm font-medium text-muted transition hover:border-line2 hover:text-ink">
            {t("guest.prompt.signin")}
          </button>
        </div>
      </div>
    </div>
  );
}

// Daily limits start again at midnight UTC: when that is, on this person's clock.
function resetTime(lang: Lang): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toLocaleTimeString(lang === "ar" ? "ar-u-nu-latn" : "en", { hour: "numeric", minute: "2-digit" });
}

function Reconnecting() {
  const { t } = useLang();
  return <p dir="auto" className="mt-5 rounded-lg border border-gold/40 bg-gold/[0.06] px-3.5 py-2.5 text-[13px] text-gold2">{t("status.reconnecting")}</p>;
}

/* The question above its answer: a long one is cut to a few lines, so that it doesn't push the answer down. */
function AskedQuestion({ text, searched }: { text: string; searched: string | null }) {
  const { t, lang } = useLang();
  const nameOf = useContext(NameContext);
  const [whole, setWhole] = useState(false);
  const long = text.length > 180;
  return (
    <div className="min-w-0 flex-1">
      <h1 dir="auto" className={`font-serif text-[1.4rem] font-medium leading-snug text-ink ${long && !whole ? "line-clamp-3" : ""}`}>
        {text}
      </h1>
      {long && (
        <button type="button" onClick={() => setWhole((w) => !w)} aria-expanded={whole} className="mt-1 py-1 text-[13px] text-accent hover:underline">
          {t(whole ? "asked.less" : "asked.more")}
        </button>
      )}
      {searched && (
        <p dir={lang === "ar" ? "rtl" : "ltr"} className="mt-1.5 text-[13px] text-muted">{t("asked.searched", { who: nameOf(searched) })}</p>
      )}
    </div>
  );
}

function Loading({ stage, moments }: { stage: number; moments?: string }) {
  const { t } = useLang();
  // "Searching 1.9M+ moments" with this account's own total, once known
  const key = STAGE_KEYS[stage] === "stage.2" && moments ? "stage.2n" : STAGE_KEYS[stage];
  return (
    <div className="fade-up mt-6">
      <div className="relative h-0.5 w-full overflow-hidden rounded-full bg-line sweep" />
      <p className="mt-4 text-sm text-muted">{t(key, { n: moments ?? "" })}…</p>
      <p className="mt-1 text-xs text-faint">{t("loading.note")}</p>
    </div>
  );
}

/* The answer as it streams in, with a blinking caret, and the evidences appearing beneath it as
   the answer references them. AnswerView takes over (with the cost line) once the stream finishes. */
function StreamingAnswer({ text, question, onCite, moments, fold }: { text: string; question?: string; onCite: (n: number, e?: React.MouseEvent) => void; moments?: Source[]; fold: Fold }) {
  const placed = useMemo(() => moments && placeQuotes(text, moments), [text, moments]);
  // The evidences are intentionally not shown here — they stream in after the answer and appear once
  // it's done, so the text stays smooth while it writes.
  return (
    <div className="fade-up mt-6">
      <article dir={answerDir(stripEchoedQuestion(text, question))} className="max-w-[66ch] text-base leading-[1.8] text-ink">
        {placed
          ? renderMoments(stripEchoedQuestion(text, question), onCite, placed, fold, true)
          : renderAnswer(stripEchoedQuestion(text, question), onCite)}
        <span
          className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[0.18em] animate-pulse bg-accent align-middle"
          aria-hidden
        />
      </article>
    </div>
  );
}

/* The cited evidences. Each streams in as the answer first references it. */
function SourcesList({ sources, actions, numbered = true }: { sources: Source[]; actions?: React.ReactNode; numbered?: boolean }) {
  const { t } = useLang();
  if (!sources.length) return null;
  return (
    <div id="sources" className="mt-7">
      {/* the heading shares its row with the download buttons (they wrap under it on a narrow phone) */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="font-serif text-sm font-medium text-muted">{t("sources.title")}</h3>
        {actions}
      </div>
      <div className="space-y-2">
        {sources.map((s) => (
          <SourceCard key={s.n} s={s} numbered={numbered} />
        ))}
      </div>
    </div>
  );
}

function AnswerView({ result: given, onCite, style, fold, onRetry, onAnother, onFollowUp, shareId, shared = false }: { shareId?: string | null; shared?: boolean; onRetry: () => void; onAnother: () => void; onFollowUp: () => void; result: Answer; onCite: (n: number, e?: React.MouseEvent) => void; style: AnswerStyle; fold: Fold }) {
  const { t } = useLang();
  const result = useMemo(() => ({ ...given, sources: placeQuotes(given.answer ?? "", given.sources) }), [given]);
  if (result.empty || !result.answer) {
    return (
      <div className="mt-5 rounded-xl border border-line bg-raised px-4 py-3 text-sm text-muted">
        {t("answer.empty")}
      </div>
    );
  }
  const cov = result.coverage;
  return (
    <div className="fade-up mt-6">
      <article dir={answerDir(stripEchoedQuestion(result.answer, result.q))} className="max-w-[66ch] text-base leading-[1.8] text-ink">
        {style === "moments"
          ? renderMoments(stripEchoedQuestion(result.answer, result.q), onCite, result.sources, fold)
          : renderAnswer(stripEchoedQuestion(result.answer, result.q), onCite)}
      </article>

      {style === "moments" && (
        <p dir="auto" className="mt-7 text-[13px] leading-relaxed text-muted">{t("moments.disclaimer")}</p>
      )}

      {result.partial && (
        <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-danger/25 bg-danger/[0.06] px-4 py-3 text-sm text-danger">
          <span dir="auto" className="min-w-0 flex-1 basis-60">{t("answer.partial")}</span>
          <button type="button" onClick={onRetry} className="shrink-0 rounded-lg border border-danger/30 px-3 py-1.5 text-[13px] transition hover:bg-danger/10">
            {t("answer.again")}
          </button>
        </div>
      )}

      {/* provenance + actual cost (clear, echoing the header pill) */}
      <div className="mt-7 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-4 text-[13px] text-faint">
        {result.cached ? (
          <span className="inline-flex items-center rounded-full border border-gold/45 bg-gold/[0.06] px-2.5 py-1 font-medium text-gold2">
            {t("answer.cached")}
          </span>
        ) : (
          typeof result.cost_usd === "number" && (
            <span className="inline-flex items-center rounded-full border border-gold/45 bg-gold/[0.06] px-2.5 py-1 font-medium text-gold2">
              {t("answer.cost", { cost: aed(result.cost_usd) })}
              <span className="mx-1.5 text-faint">· ${result.cost_usd.toFixed(2)}</span>
            </span>
          )
        )}
        {!result.partial && <span dir="auto">
          {t("answer.coverage", { moments: cov.moments.toLocaleString(), videos: cov.videos.toLocaleString() })}
          {result.sources.length
            ? t("answer.cited", { n: result.sources.length, channels: cov.channels, s: cov.channels === 1 ? "" : "s" })
            : ""}
          .
        </span>}
      </div>

      {shared ? (
        style !== "moments" && <SourcesList sources={result.sources} />
      ) : result.sources.length && style === "moments" ? (
        // every moment is already beside its words above: the full cards and transcripts fold away
        <details className="group/all mt-6">
          <summary className="cursor-pointer text-[13px] font-medium text-muted transition hover:text-ink">
            {t("moments.all", { n: result.sources.length })}
          </summary>
          <SourcesList sources={result.sources} numbered={false} actions={<DownloadAll result={result} />} />
        </details>
      ) : result.sources.length ? (
        <SourcesList sources={result.sources} actions={<DownloadAll result={result} />} />
      ) : (
        <div className="mt-7">
          <DownloadAll result={result} />
        </div>
      )}

      {!shared && <div className="mt-8 flex flex-wrap items-center gap-2.5 border-t border-line pt-5">
        <button type="button" onClick={onFollowUp} className="rounded-lg border border-accent px-4 py-2 text-sm font-medium text-accent transition hover:bg-accent/10">
          {t("ask.followUp")}
        </button>
        <button type="button" onClick={onAnother} className="rounded-lg border border-line bg-raised px-4 py-2 text-sm font-medium text-ink transition hover:border-line2">
          {t("ask.anotherButton")}
        </button>
        {shareId && !result.partial && <ShareAnswer key={shareId} id={shareId} />}
        <p dir="auto" className="basis-full text-[13px] leading-relaxed text-muted">{t("ask.alone")}</p>
      </div>}
    </div>
  );
}

/* The public page of an answer someone shared: the answer as they saw it, and a way in to ask one's own. */
export function SharedAnswer({ saved }: { saved: Pick<ChatDoc, "q" | "answer" | "sources" | "coverage" | "style" | "searched"> | null }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const none = () => {};
  return (
    <main className="mx-auto w-full max-w-3xl px-5 pb-16">
      <div className="flex items-center justify-between py-5">
        <Link href="/" aria-label="La Tafti" className="rounded-md p-1 transition hover:opacity-75">
          <Wordmark />
        </Link>
        <LangToggle />
      </div>
      {saved ? (
        <>
          <p dir="auto" className="mb-3 mt-4 text-[13px] text-muted">{t("shared.label")}</p>
          <AskedQuestion text={saved.q} searched={saved.searched ?? null} />
          <AnswerView shared result={{ ...saved, empty: false }} onCite={(n) => document.getElementById(`src-${n}`)?.scrollIntoView({ behavior: "smooth", block: "center" })} style={asStyle(saved.style)} fold={{ open, toggle: () => setOpen(!open) }} onRetry={none} onAnother={none} onFollowUp={none} />
        </>
      ) : (
        <p dir="auto" className="mt-10 text-[15px] text-muted">{t("shared.gone")}</p>
      )}
      <div className="mt-8 rounded-xl border border-line bg-raised p-5">
        <p dir="auto" className="font-serif text-[1.15rem] font-medium text-ink">{t("shared.cta")}</p>
        <p dir="auto" className="mt-1 text-[14px] leading-relaxed text-muted">{t("shared.ctaBody")}</p>
        <Link href="/" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-paper transition hover:bg-accent2">{t("shared.ctaButton")}</Link>
      </div>
    </main>
  );
}

/* Shares a whole answer by link. The link is made only here, after saying who can read it. */
function ShareAnswer({ id }: { id: string }) {
  const { t } = useLang();
  const [state, setState] = useState<"idle" | "ask" | "busy" | "shared">("idle");
  const [link, setLink] = useState("");
  const [word, setWord] = useState("");
  async function call(method: "POST" | "DELETE") {
    setState("busy");
    setWord("");
    try {
      const token = await idToken();
      const r = await fetch("/api/share", { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ id }) });
      const d = (await r.json()) as { path?: string };
      if (!r.ok) throw new Error();
      if (method === "DELETE") {
        setState("idle");
        setWord(t("share.stopped"));
        return;
      }
      const url = window.location.origin + d.path;
      setLink(url);
      setState("shared");
      await send(url);
    } catch {
      setState(method === "POST" ? "ask" : "shared");
      setWord(t("share.failed"));
    }
  }
  async function send(url: string) {
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) return navigator.share({ url }).catch(() => {});
    await navigator.clipboard.writeText(url).then(() => setWord(t("share.copied")), () => {});
  }
  const quiet = "rounded-lg border border-line bg-raised px-4 py-2 text-sm font-medium text-ink transition hover:border-line2";
  if (state === "idle") {
    return (
      <>
        <button type="button" onClick={() => setState("ask")} className={quiet}>{t("share.button")}</button>
        {word && <span role="status" dir="auto" className="text-[13px] text-muted">{word}</span>}
      </>
    );
  }
  return (
    <div className="order-last basis-full rounded-xl border border-line bg-raised p-4">
      <p dir="auto" className="text-[14px] leading-relaxed text-ink">{t(link ? "share.on" : "share.who")}</p>
      {link && <p dir="ltr" className="mt-2 truncate text-[13px] text-muted">{link}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <button type="button" disabled={state === "busy"} onClick={() => (link ? void send(link) : void call("POST"))} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-paper transition hover:bg-accent2 disabled:opacity-60">
          {t(link ? "share.again" : "share.make")}
        </button>
        <button type="button" disabled={state === "busy"} onClick={() => (link ? void call("DELETE").then(() => setLink("")) : setState("idle"))} className={quiet}>
          {t(link ? "share.stop" : "share.cancel")}
        </button>
        {word && <span role="status" dir="auto" className="text-[13px] text-muted">{word}</span>}
      </div>
    </div>
  );
}

/* Save text as a .txt download, named after the question. */
function saveText(name: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[\\/:*?"<>|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "La Tafti"}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* Two downloads under the sources: (1) the relevant spot of every cited source - the transcript
   window around the moment, already on the page; (2) every moment the reader judged relevant to the
   question, cited or not - fetched from the brain (stored captions only, no spend). */
function DownloadAll({ result }: { result: Answer }) {
  const { t } = useLang();
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const rel = result.relevant ?? [];
  if (!result.sources.length && !rel.length) return null;

  function downloadCited() {
    const parts = result.sources.map((s) => {
      const head = [`[${s.n}] ${s.title || ""}`, [s.channel, s.via, s.date, s.at?.time ?? s.timestamp].filter(Boolean).join(" · "), s.at?.url ?? s.url]
        .filter(Boolean)
        .join("\n");
      const lines = (s.context ?? []).map((l) => (l.ts ? `[${l.ts}] ${l.text}` : l.text)).join("\n");
      return `${head}\n${lines}`;
    });
    saveText(`${result.q} - ${t("dl.citedFile")}`, `${result.q}\n\n${parts.join("\n\n----------\n\n")}\n`);
  }

  async function downloadRelevant() {
    if (state === "loading" || !rel.length) return;
    setState("loading");
    try {
      const token = await idToken();
      const r = await fetch("/api/moments", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ refs: rel }),
      });
      const data = await r.json().catch(() => ({}));
      const ms: Moment[] = Array.isArray(data?.moments) ? data.moments : [];
      if (!r.ok || !ms.length) throw new Error("none");
      const parts = ms.map((m, i) =>
        [`[${i + 1}] ${m.title || ""}`, [m.channel, m.date, m.timestamp].filter(Boolean).join(" · "), m.url, m.text]
          .filter(Boolean)
          .join("\n"),
      );
      saveText(`${result.q} - ${t("dl.relevantFile")}`, `${result.q}\n\n${parts.join("\n\n----------\n\n")}\n`);
      setState("idle");
    } catch {
      setState("error");
      setTimeout(() => setState("idle"), 2500);
    }
  }

  const btn =
    "inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs text-muted transition hover:border-line2 hover:text-ink disabled:opacity-60";
  const icon = (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 19h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      {result.sources.length > 0 && (
        <button type="button" onClick={downloadCited} className={btn}>
          {icon}
          {t("dl.cited", { n: result.sources.length })}
        </button>
      )}
      {rel.length > 0 && (
        <button type="button" onClick={downloadRelevant} disabled={state === "loading"} className={btn}>
          {state === "loading" ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden className="animate-spin">
              <path d="M12 3a9 9 0 1 0 9 9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          ) : (
            icon
          )}
          {state === "error" ? t("dl.error") : t("dl.relevant", { n: rel.length })}
        </button>
      )}
    </div>
  );
}

/* Save a source video's transcript as a plain-text file the reader can keep: a short header
   (title, channel, date, link) then one line per segment, each prefixed with its timestamp. */
function buildTranscriptFile(s: Source, lines: Line[]) {
  const head = [
    s.title || "",
    [s.channel, s.via, s.date].filter(Boolean).join(" · "),
    s.url || "",
  ].filter(Boolean).join("\n");
  const body = lines.map((l) => (l.ts ? `[${l.ts}] ${l.text}` : l.text)).join("\n");
  const blob = new Blob([`${head}\n\n${body}\n`], { type: "text/plain;charset=utf-8" });
  const name =
    `${s.channel ? s.channel + " - " : ""}${s.title || s.url || "transcript"}`
      .replace(/[\\/:*?"<>|\n\r]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "transcript";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* A cited source. The title + timestamp (and the arrow icon) link out to the moment on YouTube;
   clicking the 3-line transcript peek opens the surrounding transcript in a scrollable panel with
   the cited line centred (cited line in full contrast, neighbours greyed). */
function SourceCard({ s, anchor, numbered = true }: { s: Source; anchor?: string; numbered?: boolean }) {
  const { t } = useLang();
  const nameOf = useContext(NameContext);
  const uploaded = useUploaded();
  const url = s.at?.url ?? s.url;
  const [open, setOpen] = useState(false);
  const [dl, setDl] = useState<"idle" | "loading" | "error">("idle");
  const scrollRef = useRef<HTMLDivElement>(null);

  // Download the whole video's transcript. Fetch it from the brain when we have the video id;
  // for an old saved chat (no id) fall back to the transcript window we already hold.
  async function downloadTranscript() {
    if (dl === "loading") return;
    if (!s.video_id) {
      const ctx = s.context ?? [];
      if (ctx.length) buildTranscriptFile(s, ctx);
      return;
    }
    setDl("loading");
    try {
      const token = await idToken();
      const qs = new URLSearchParams({ video_id: s.video_id });
      if (s.slug) qs.set("slug", s.slug);
      const r = await fetch(`/api/transcript?${qs}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
      const data = await r.json().catch(() => ({}));
      const lines: Line[] = Array.isArray(data?.lines) ? data.lines : [];
      if (!r.ok || !lines.length) throw new Error("no transcript");
      buildTranscriptFile(s, lines);
      setDl("idle");
    } catch {
      setDl("error");
      setTimeout(() => setDl("idle"), 2200);
    }
  }

  const citedRef = useRef<HTMLParagraphElement>(null);
  const ctx = s.context ?? [];
  const ci = s.at?.line ?? s.citedIdx ?? 0;
  const prev = ci > 0 ? ctx[ci - 1] : null;
  const cited = ctx[ci];
  const next = ci < ctx.length - 1 ? ctx[ci + 1] : null;

  // When the transcript opens, centre the cited line inside its own scroll box (not the page).
  // Measure against the box's own rect so it works regardless of the nearest positioned ancestor.
  useEffect(() => {
    if (!open) return;
    const box = scrollRef.current, line = citedRef.current;
    if (!box || !line) return;
    const rel = line.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTop = rel - box.clientHeight / 2 + line.clientHeight / 2;
  }, [open]);

  return (
    <div
      id={anchor ?? `src-${s.n}`}
      className="overflow-hidden rounded-xl border border-line bg-raised transition hover:border-line2"
    >
      <div className="flex items-start gap-3.5 px-4 py-3">
        {numbered && (
          <span className="mt-0.5 min-w-6 font-serif text-[15px] font-semibold tabular-nums text-gold">
            {s.n}
          </span>
        )}
        <div className="min-w-0 flex-1">
          {/* only the title + timestamp link out to the video */}
          <a href={url} target="_blank" rel="noopener noreferrer" className="group block">
            <span className="line-clamp-2 text-sm text-ink group-hover:underline" dir="auto">
              {titled(s.title, t)}
            </span>
            <span className="mt-1 block text-xs text-faint">
              <span className="font-medium text-accent group-hover:underline">{s.at?.time ?? s.timestamp}</span>
              {[s.channel && nameOf(s.channel), s.via && nameOf(s.via), uploaded(s.date)].filter(Boolean).map((x) => (
                <Fragment key={x}> · <bdi>{x}</bdi></Fragment>
              ))}
            </span>
          </a>
          {/* the preview opens the transcript (it does not go to the video) */}
          {ctx.length > 1 ? (
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="group/tr -mx-1 mt-1.5 block w-full rounded-md px-1 py-0.5 text-start transition hover:bg-line/20"
            >
              {!open && cited && (
                <span className="block text-[13px] leading-snug" dir="auto">
                  {prev && <span className="block truncate text-faint/60">{prev.text}</span>}
                  <span className="block line-clamp-2 text-ink">{cited.text}</span>
                  {next && <span className="block truncate text-faint/60">{next.text}</span>}
                </span>
              )}
              <span className="mt-1 flex items-center gap-1 text-[11px] font-medium text-faint transition group-hover/tr:text-ink">
                <svg
                  width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden
                  className={`transition-transform ${open ? "rotate-180" : ""}`}
                >
                  <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {open ? t("source.hide") : t("source.read")}
              </span>
            </button>
          ) : cited ? (
            <span className="mt-2 block text-[13px] leading-snug text-ink" dir="auto">
              {cited.text}
            </span>
          ) : null}
          {s.quotes?.length ? <QuoteList quotes={s.quotes} /> : null}
        </div>
        <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={downloadTranscript}
            disabled={dl === "loading"}
            aria-label={dl === "error" ? t("source.dlError") : t("source.download")}
            title={dl === "error" ? t("source.dlError") : t("source.download")}
            className={`rounded-md p-1 transition hover:bg-line/40 disabled:opacity-60 ${
              dl === "error" ? "text-danger" : "text-faint hover:text-accent"
            }`}
          >
            {dl === "loading" ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden className="animate-spin">
                <path d="M12 3a9 9 0 1 0 9 9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 19h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("source.open")}
            title={t("source.open")}
            className="rounded-md p-1 text-faint transition hover:bg-line/40 hover:text-accent"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M7 17 17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </a>
        </div>
      </div>
      {open && ctx.length > 0 && (
        <div
          ref={scrollRef}
          className="transcript-scroll max-h-56 overflow-y-auto border-t border-line px-4 py-3"
        >
          {ctx.map((ln, i) => (
            <p
              key={i}
              ref={i === ci ? citedRef : undefined}
              dir="auto"
              className={`py-1 text-[13px] leading-relaxed ${
                i === ci ? "font-medium text-ink" : "text-faint/70"
              }`}
            >
              {ln.ts && <span dir="ltr" className="me-2 align-middle text-[10px] tabular-nums text-muted/70">{ln.ts}</span>}
              {ln.text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/* The Quran verses / hadith whose wording a moment matches: a chip each, opening the text (Uthmani
   Quran, or the hadith with harakat + English + gradings). Worded as "matches", since it is found
   automatically from the captions. */
function QuoteList({ quotes }: { quotes: Quote[] }) {
  const { t, lang } = useLang();
  const [open, setOpen] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const label = (q: Quote) =>
    q.kind === "quran"
      ? `${t("quote.quran")} · ${lang === "ar" ? q.sura_ar : q.sura_en} ${q.ref}`
      : `${lang === "ar" ? q.book_ar : q.book_en} ${q.num}`;
  const q = open !== null ? quotes[open] : null;
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-1.5">
        {quotes.map((x, i) => (
          <button
            key={i}
            type="button"
            onClick={() => {
              setOpen(open === i ? null : i);
              setFull(false);
            }}
            aria-expanded={open === i}
            title={x.kind === "quran" ? t("quote.matchesQuran") : t("quote.matchesHadith")}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
              open === i ? "border-gold/60 bg-gold/10 text-ink" : "border-line text-muted hover:border-line2 hover:text-ink"
            }`}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden className="text-gold">
              <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15ZM4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
            <span dir="auto">{label(x)}</span>
          </button>
        ))}
      </div>
      {q && (
        <div className="mt-2 rounded-lg border border-line bg-paper/60 px-3 py-2.5">
          <p className="text-[11px] font-medium text-faint">
            {q.kind === "quran" ? t("quote.matchesQuran") : t("quote.matchesHadith")}
          </p>
          <p dir="rtl" lang="ar" className="mt-1.5 font-serif text-[16px] leading-loose text-ink">
            {q.kind === "hadith" && full && q.ar_full ? q.ar_full : q.ar}
            {q.kind === "hadith" && !full && q.ar_full && q.ar_full !== q.ar ? " …" : ""}
          </p>
          {q.kind === "hadith" && q.ar_full && q.ar_full !== q.ar && (
            <button type="button" onClick={() => setFull((f) => !f)} className="mt-1 text-[11px] font-medium text-accent hover:underline">
              {full ? t("quote.less") : t("quote.full")}
            </button>
          )}
          {q.kind === "hadith" && full && q.en && (
            <p dir="ltr" className="mt-2 text-[13px] leading-relaxed text-muted">{q.en}</p>
          )}
          {q.kind === "hadith" && !!q.grades?.length && (
            <p className="mt-2 text-[12px] text-muted">
              <span className="font-medium text-faint">{t("quote.grade")}: </span>
              {q.grades.map((g) => `${g.by}: ${g.grade}`).join(" · ")}
            </p>
          )}
          {q.kind === "hadith" && !!q.also?.length && (
            <p className="mt-1 text-[12px] text-muted">
              <span className="font-medium text-faint">{t("quote.alsoIn")}: </span>
              {q.also.map((a) => `${lang === "ar" ? a.book_ar : a.book_en} ${a.num}`).join(" · ")}
            </p>
          )}
          <p className="mt-2 text-[11px] leading-snug text-faint">
            {t("quote.note")}{" "}
            {q.kind === "quran" ? (
              <>
                <a href={q.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  Quran.com
                </a>
                {" · "}
                {t("quote.quranSource")}{" "}
                <a href="https://tanzil.net" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  Tanzil.net
                </a>
              </>
            ) : (
              <>
                {t("quote.hadithSource")}{" "}
                <a href="https://github.com/fawazahmed0/hadith-api" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  hadith-api
                </a>
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

/* Lightweight renderer: paragraphs, headings, bullets, **bold**, and [n] citation chips.
   Line-based so a "### Heading" is caught even when the model glues it to the next line. */
const HEADING = /^\s*(#{1,4})\s+(.*)$/;
const QUOTE = /^\s*>\s?/;
const BULLET = /^\s*([-*•]|\d+[.)])\s+/;

/* The model often opens by echoing the question as a heading; the page already shows the
   question above the answer, so drop that leading echo to avoid a duplicate. */
function stripEchoedQuestion(answer: string, question?: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const q = norm(question || "");
  if (!q) return answer;
  const lines = answer.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++; // skip any leading blank lines
  const m = i < lines.length ? lines[i].match(HEADING) : null;
  if (m) {
    const h = norm(m[2]);
    if (h === q || (h.length >= 8 && (q.includes(h) || h.includes(q)))) {
      return lines.slice(i + 1).join("\n").replace(/^\n+/, "");
    }
  }
  return answer;
}

// One base direction for the whole answer, from its dominant script, so headings, bullets and quotes
// all align the same way instead of each block picking its own (an English channel heading drifting
// left over right-aligned Arabic quotes, or an Arabic speaker label flipping an English quote). Mixed
// English/Arabic within a line is still ordered correctly by the browser's bidi algorithm. Verbatim
// answers are mostly their quotes, so they follow the quotes' script.
// The quoted lines of a "moments" answer don't count: they keep their own direction in their cards.
function answerDir(answer: string): "rtl" | "ltr" {
  const text = answer.replace(/^\s*>.*$/gm, "");
  const ar = (text.match(/[؀-ۿ]/g) || []).length;
  const lat = (text.match(/[A-Za-z]/g) || []).length;
  return ar > lat ? "rtl" : "ltr";
}

// With `moments` (the answer's sources so far) the answer is in the "moments" style: "> " blocks become
// quote cards with their video, and every citation a link that opens the video at that time.
function renderAnswer(text: string, onCite: (n: number, e?: React.MouseEvent) => void, moments?: Source[]) {
  const lines = text.split("\n");
  const out: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const h = line.match(HEADING);
    if (h) {
      out.push(
        <h3 key={key++} className="mb-2 mt-6 font-serif text-[1.15rem] font-medium text-ink">
          {inline(h[2], `h-${key}`, onCite, moments)}
        </h3>
      );
      i++;
      continue;
    }

    if (moments && QUOTE.test(line)) {
      const block: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        block.push(lines[i].replace(QUOTE, ""));
        i++;
      }
      out.push(<MomentCard key={key++} lines={block} sources={moments} />);
      continue;
    }

    if (BULLET.test(line)) {
      const items: string[] = [];
      while (i < lines.length && BULLET.test(lines[i])) {
        items.push(lines[i].replace(BULLET, ""));
        i++;
      }
      const k = key++;
      out.push(
        <ul key={k} className="my-3 space-y-1.5 ps-1">
          {items.map((it, li) => (
            <li key={li} className="flex gap-2.5">
              <span className="mt-[0.7em] h-1 w-1 shrink-0 rounded-full bg-gold" />
              <span className="min-w-0 flex-1">{inline(it, `${k}-${li}`, onCite, moments)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // gather a paragraph: consecutive lines that aren't blank, headings, or bullets
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !BULLET.test(lines[i]) && !(moments && QUOTE.test(lines[i]))) {
      para.push(lines[i]);
      i++;
    }
    out.push(
      <p key={key++} className="my-3.5">
        {inline(para.join(" "), `p-${key}`, onCite, moments)}
      </p>
    );
  }

  return out;
}

function InShort() {
  const { t } = useLang();
  return <p className="-mb-2 mt-7 text-[0.8rem] font-semibold text-muted">{t("moments.inShort")}</p>;
}

type Fold = { open: boolean; toggle: () => void };

// A "moments" answer. On a practical question the writer puts the scholars who answer it most directly
// first, then a line of only "---", then everyone else: that part stays closed behind "Show all".
// It opens with the first scholar's quote and its video, to show at once that every answer leads to the moment.
function renderMoments(text: string, onCite: (n: number, e?: React.MouseEvent) => void, sources: Source[], fold: Fold, writing = false) {
  const lead = leadQuote(text, writing);
  const top = (lead || writing) && <LeadCard lead={lead} sources={sources} />;
  const [first, rest, closing] = splitScholars(lead ? lead.rest : text);
  const names = scholarNames(rest);
  // what stands before the first scholar's section sums up the whole answer: say so, or under his card it
  // reads as if he said it
  const at = first.search(/^\s*#{1,4}\s/m);
  const summary = at < 0 ? first : first.slice(0, at);
  const opening = (
    <>
      {top}
      {top && at !== 0 && summary.trim() && <InShort />}
      {renderAnswer(summary, onCite, sources)}
      {at >= 0 && renderAnswer(first.slice(at), onCite, sources)}
    </>
  );
  if (!names.length) return opening;
  return (
    <>
      {opening}
      <MoreScholars total={scholarNames(splitScholars(text)[0]).length + names.length} names={names} open={fold.open} onToggle={fold.toggle}>
        {renderAnswer(rest, onCite, sources)}
      </MoreScholars>
      {closing && renderAnswer(closing, onCite, sources)}
    </>
  );
}

/* inline: **bold** (may contain *italic*), *italic*, and [n] / [n, m] citations.
   Bold is matched lazily so it spans nested single-* italics; italics are parsed within. */
function inline(text: string, key: string, onCite: (n: number, e?: React.MouseEvent) => void, moments?: Source[]) {
  const nodes: React.ReactNode[] = [];
  // 1) pull out citation chips first (they don't nest with emphasis)
  const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).filter(Boolean);
  parts.forEach((p, pi) => {
    const cite = p.match(/^\[(\d+(?:\s*,\s*\d+)*)\]$/);
    if (cite) {
      const nums = cite[1].split(",").map((x) => parseInt(x.trim(), 10));
      if (moments) {
        // the punctuation after a time stays on its line
        const stop = parts[pi + 1]?.match(/^[.,;:!?،؛؟]+/)?.[0] ?? "";
        if (stop) parts[pi + 1] = parts[pi + 1].slice(stop.length);
        nodes.push(
          <span key={`${key}-c${pi}`} className={nums.length === 1 ? "whitespace-nowrap" : undefined}>
            <TimeLinks nums={nums} said={parts[pi - 1] ?? ""} sources={moments} />
            {stop}
          </span>
        );
        return;
      }
      nodes.push(
        <span key={`${key}-c${pi}`} dir="ltr" className="cites">
          {nums.map((n, j) => (
            <span key={j}>
              <button type="button" className="cite" onClick={(e) => onCite(n, e)} title={`Jump to source ${n}`}>
                {n}
              </button>
              {j < nums.length - 1 ? <span className="cite-sep" /> : ""}
            </span>
          ))}
        </span>
      );
      return;
    }
    // 2) bold spans (lazy, so **a *b* c** is one bold with an italic inside)
    p.split(/(\*\*.+?\*\*)/g)
      .filter(Boolean)
      .forEach((seg, si) => {
        const b = seg.match(/^\*\*(.+?)\*\*$/);
        if (b) {
          nodes.push(
            <strong key={`${key}-${pi}-b${si}`} className="font-semibold text-ink">
              {italics(b[1], `${key}-${pi}-b${si}`)}
            </strong>
          );
        } else {
          italics(seg, `${key}-${pi}-${si}`).forEach((n) => nodes.push(n));
        }
      });
  });
  return nodes;
}

/* the italic pass, used on plain text and inside bold */
function italics(text: string, key: string) {
  return text
    .split(/(\*[^*]+\*)/g)
    .filter(Boolean)
    .map((seg, i) => {
      const m = seg.match(/^\*([^*]+)\*$/);
      return m ? (
        <em key={`${key}-i${i}`} className="italic">
          {m[1]}
        </em>
      ) : (
        // an Arabic quote inside an English sentence keeps its quote marks at its own two ends
        seg.split(/([“«]\s*[\u0600-\u06FF][^”»]*[”»])/).map((x, j) => (j % 2 ? <bdi key={`${key}-i${i}-${j}`} dir="rtl">{x}</bdi> : <span key={`${key}-i${i}-${j}`}>{x}</span>))
      );
    });
}
