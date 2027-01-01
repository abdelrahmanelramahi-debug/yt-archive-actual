"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLang } from "../lib/i18n";
import { useDialog } from "../lib/use-dialog";

const ICON = "mt-0.5 shrink-0 text-accent";
const Verbatim = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M9.5 5H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1.5c0 2.5-1 3.8-3 4.5M20 5h-3.5a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2H18c0 2.5-1 3.8-3 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const WhoSaid = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M16 21v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 19.5V21M10 12.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5ZM20 21v-1.5a3.5 3.5 0 0 0-2.6-3.4M16 5.2a3.75 3.75 0 0 1 0 7.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const History = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M3 3v5h5M3.05 13a9 9 0 1 0 2.13-5.5L3 8M12 7v5l3 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Arabic = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
    <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
const Answers = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M12 3l1.9 4.8L19 9l-4.3 2.6L16 17l-4-2.8L8 17l1.3-5.4L5 9l5.1-1.2L12 3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>
);
const Depth = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M12 3 3 8l9 5 9-5-9-5ZM4 12l8 4.5L20 12M4 16l8 4.5L20 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Download = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 19h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Book = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15ZM4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
  </svg>
);
const Chat = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M8 9.5h8M8 12.5h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
const Fixes = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M14.7 6.3a4 4 0 0 1-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 1 5.4-5.4l-2.6 2.6-1.4-1.4 2.6-2.6Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Plug = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7Zm5 9v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Star = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className={ICON}>
    <path d="M12 3.1 14.6 5.7h3.7v3.7l2.6 2.6-2.6 2.6v3.7h-3.7L12 20.9l-2.6-2.6H5.7v-3.7L3.1 12l2.6-2.6V5.7h3.7Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
  </svg>
);

// Updates, newest first. Add a new entry at the TOP, with a fresh id that starts with its date. The id
// of the top entry is what "seen" is tracked against. An entry stays silent unless an item is marked
// `big`: only something new that most people would use, or need to know, earns a pop-up.
type Update = { id: string; items: { key: string; icon: ReactNode; big?: true }[] };
const UPDATES: Update[] = [
  {
    id: "2027-01-01",
    items: [{ key: "onedepth", icon: Answers }],
  },
  {
    id: "2026-12-30",
    items: [
      { key: "oneanswer", icon: Answers, big: true },
    ],
  },
  {
    id: "2026-12-29g",
    items: [
      { key: "aiwarning", icon: Plug },
    ],
  },
  {
    id: "2026-12-29f",
    items: [
      { key: "accountid", icon: Fixes },
    ],
  },
  {
    id: "2026-12-29e",
    items: [
      { key: "wider", icon: Plug },
    ],
  },
  {
    id: "2026-12-29d",
    items: [
      { key: "stars", icon: Answers, big: true },
    ],
  },
  {
    id: "2026-12-29c",
    items: [
      { key: "meaning", icon: Arabic, big: true },
    ],
  },
  {
    id: "2026-12-29b",
    items: [
      { key: "whole", icon: WhoSaid, big: true },
      { key: "front", icon: Star },
    ],
  },
  {
    id: "2026-12-29",
    items: [
      { key: "chatgpt", icon: Plug },
    ],
  },
  {
    id: "2026-12-28k",
    items: [
      { key: "flow", icon: Chat },
      { key: "guest", icon: History },
    ],
  },
  {
    id: "2026-12-28j",
    items: [{ key: "fair", icon: Star }],
  },
  {
    id: "2026-12-28i",
    items: [
      { key: "smoother", icon: Fixes },
      { key: "share", icon: WhoSaid },
    ],
  },
  {
    id: "2026-12-28h",
    items: [
      { key: "connector3", icon: Plug },
    ],
  },
  {
    id: "2026-12-28g",
    items: [
      { key: "topcard", icon: WhoSaid },
    ],
  },
  {
    id: "2026-12-28f",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-12-28e",
    items: [
      { key: "showall", icon: WhoSaid },
    ],
  },
  {
    id: "2026-12-28d",
    items: [
      { key: "connector2", icon: WhoSaid },
    ],
  },
  {
    id: "2026-12-28c",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-12-28b",
    items: [
      { key: "scholar", icon: WhoSaid },
    ],
  },
  {
    id: "2026-12-28",
    items: [
      { key: "sheikh", icon: WhoSaid, big: true },
    ],
  },
  {
    id: "2026-11-17e",
    items: [
      { key: "icon2", icon: Star },
    ],
  },
  {
    id: "2026-11-17d",
    items: [
      { key: "updating", icon: Fixes },
    ],
  },
  {
    id: "2026-11-17c",
    items: [
      { key: "claude2", icon: Plug },
    ],
  },
  {
    id: "2026-11-17b",
    items: [
      { key: "claude", icon: Plug, big: true },
    ],
  },
  {
    id: "2026-11-17",
    items: [
      { key: "search", icon: Chat },
    ],
  },
  {
    id: "2026-11-16c",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-16b",
    items: [
      { key: "chatfix", icon: Chat },
    ],
  },
  {
    id: "2026-11-16",
    items: [
      { key: "chat", icon: Chat },
    ],
  },
  {
    id: "2026-11-09e",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-09d",
    items: [
      { key: "icon", icon: Answers },
    ],
  },
  {
    id: "2026-11-09c",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-09b",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-09",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-08c",
    items: [
      { key: "allch", icon: WhoSaid },
    ],
  },
  {
    id: "2026-11-08b",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-08",
    items: [
      { key: "complete", icon: Fixes },
      { key: "downloads", icon: Download },
    ],
  },
  {
    id: "2026-11-01d",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-11-01c",
    items: [
      { key: "faster", icon: Answers },
    ],
  },
  {
    id: "2026-11-01b",
    items: [
      { key: "scholars", icon: Book, big: true },
    ],
  },
  {
    id: "2026-11-01",
    items: [
      { key: "sc", icon: WhoSaid, big: true },
    ],
  },
  {
    id: "2026-10-31g",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-31f",
    items: [
      { key: "resume", icon: History },
    ],
  },
  {
    id: "2026-10-31e",
    items: [
      { key: "quotes", icon: Book },
    ],
  },
  {
    id: "2026-10-31d",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-31c",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-31b",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-31",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-30f",
    items: [
      { key: "bugfix", icon: Fixes },
    ],
  },
  {
    id: "2026-10-30e",
    items: [
      { key: "polish", icon: Fixes },
    ],
  },
  {
    id: "2026-10-30d",
    items: [
      { key: "fixes", icon: Fixes },
    ],
  },
  {
    id: "2026-10-30c",
    items: [
      { key: "comprehensive", icon: Depth },
      { key: "download", icon: Download },
    ],
  },
  {
    id: "2026-10-30b",
    items: [
      { key: "verbatim", icon: Verbatim },
      { key: "whosaid", icon: WhoSaid },
    ],
  },
  {
    id: "2026-10-30",
    items: [
      { key: "history", icon: History },
      { key: "arabic", icon: Arabic },
      { key: "answers", icon: Answers },
    ],
  },
];
const LATEST_ID = UPDATES[0].id;
const MOST = 3; // pages in one pop-up: the newest few, not every one they missed
const REST = 7 * 24 * 60 * 60 * 1000; // at most one pop-up a week, however often the site changes

// What to pop up for someone who last acknowledged `seen`, at time `at` (ms, 0 if not recorded).
function updatesToShow(seen: string, at: number, now: number): Update[] {
  // people from before the time was recorded: the day in the id they acknowledged is close enough
  const last = at || Date.parse(seen.slice(0, 10)) || 0;
  if (now - last < REST) return []; // not lost: `seen` stays put, so these wait for the next pop-up
  const idx = UPDATES.findIndex((u) => u.id === seen);
  const missed = (idx === -1 ? UPDATES : UPDATES.slice(0, idx))
    .map((u) => ({ ...u, items: u.items.filter((it) => it.big) }))
    .filter((u) => u.items.length);
  // an id that is no longer listed says nothing about what they missed: just the newest one
  return missed.slice(0, idx === -1 ? 1 : MOST);
}

function markSeen() {
  try {
    localStorage.setItem("seenUpdate", LATEST_ID);
    localStorage.setItem("seenUpdateAt", String(Date.now()));
  } catch {
    /* ignore */
  }
}

export default function UpdatePopup() {
  const { t, dir } = useLang();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  // only the entries newer than the one this person last acknowledged (newest-first)
  const [toShow, setToShow] = useState<Update[]>([]);

  useEffect(() => {
    let seen: string | null = null;
    let at = 0;
    try {
      seen = localStorage.getItem("seenUpdate");
      at = Number(localStorage.getItem("seenUpdateAt")) || 0;
    } catch {
      return; // storage blocked: don't pop up at all rather than replay everything
    }
    if (!seen) {
      // brand-new visitor: nothing here is "new" to them, so show nothing — just mark where they
      // start, so only entries shipped AFTER this first visit ever pop up for them.
      markSeen();
      return;
    }
    const unseen = updatesToShow(seen, at, Date.now());
    if (unseen.length) {
      setToShow(unseen);
      setOpen(true);
    }
  }, []);

  function dismiss() {
    markSeen();
    setOpen(false);
  }

  const dialog = useDialog(open, dismiss);

  if (!open) return null;
  const multi = toShow.length > 1;

  return (
    <div ref={dialog} className="fixed inset-0 z-[60] flex items-center justify-center p-4 outline-none" role="dialog" aria-modal aria-labelledby="whatsnew-title">
      <div className="absolute inset-0 bg-black/50" onClick={dismiss} aria-hidden />
      <div className="fade-up relative z-10 max-h-full w-full max-w-sm overflow-y-auto rounded-2xl border border-line bg-raised shadow-xl">
        <div className="px-6 pb-2 pt-6">
          <span className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-accent/10 text-accent">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M12 3l1.9 4.8L19 9l-4.3 2.6L16 17l-4-2.8L8 17l1.3-5.4L5 9l5.1-1.2L12 3Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          </span>
          <h2 id="whatsnew-title" className="font-serif text-xl font-medium text-ink">{t("whatsnew.title")}</h2>
        </div>

        {/* paged content — the track slides; kept dir=ltr so the transform is predictable, while each
            page's own content follows the interface language */}
        <div className="overflow-hidden py-4" dir="ltr">
          <div
            className="flex transition-transform duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)]"
            style={{ transform: `translateX(-${page * 100}%)` }}
          >
            {toShow.map((u, i) => (
              <ul key={u.id} dir={dir} aria-hidden={i !== page} className="w-full shrink-0 list-none space-y-4 px-6">
                {u.items.map((it) => (
                  <li key={it.key} className="flex items-start gap-3">
                    {it.icon}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{t(`whatsnew.${it.key}.t`)}</p>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{t(`whatsnew.${it.key}.b`)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ))}
          </div>
        </div>

        {multi && (
          <div className="flex items-center justify-center gap-3 pb-0.5" dir="ltr">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              aria-label="Newer update"
              className="rounded-md p-1 text-faint transition enabled:hover:text-ink disabled:opacity-25"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="m15 6-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="text-[12px] tabular-nums text-muted">{page + 1} / {toShow.length}</span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(toShow.length - 1, p + 1))}
              disabled={page === toShow.length - 1}
              aria-label="Older update"
              className="rounded-md p-1 text-faint transition enabled:hover:text-ink disabled:opacity-25"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="m9 6 6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}

        <div className="px-6 pb-6 pt-3">
          <button
            type="button"
            onClick={dismiss}
            className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-paper transition hover:bg-accent2"
          >
            {t("whatsnew.dismiss")}
          </button>
        </div>
      </div>
    </div>
  );
}
