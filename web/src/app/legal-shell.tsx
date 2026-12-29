import Link from "next/link";
import { ReactNode } from "react";

const LABELS = { home: "Home", about: "About", privacy: "Privacy", terms: "Terms" };

// Shared frame for the /about, /privacy and /terms pages: back-to-home link, title, content, footer.
// The legal pages are in English only; /about passes the reader's language, its labels and a language switch.
export function LegalShell({ title, updated, lang = "en", labels = LABELS, corner, children }: {
  title: string;
  updated?: string;
  lang?: "en" | "ar";
  labels?: typeof LABELS;
  corner?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main dir={lang === "ar" ? "rtl" : "ltr"} lang={lang} className="mx-auto w-full max-w-2xl px-5 py-10 sm:py-14">
      <div className="flex items-center justify-between">
        <Link href="/" className="inline-flex items-center gap-1.5 text-[13px] text-muted transition hover:text-ink">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden className={lang === "ar" ? "-scale-x-100" : ""}>
            <path d="M15 6l-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="font-serif text-accent">La Tafti</span>
        </Link>
        {corner}
      </div>
      <h1 className="mt-6 font-serif text-[1.9rem] font-medium leading-tight text-ink">{title}</h1>
      {updated && <p className="mt-1.5 text-[13px] text-faint">Last updated {updated}</p>}
      <article className="legal mt-7">{children}</article>
      <footer className="mt-14 border-t border-line pt-5 text-[13px] text-faint">
        <Link href="/" className="transition hover:text-ink">{labels.home}</Link>
        <span className="mx-2.5">·</span>
        <Link href="/about" className="transition hover:text-ink">{labels.about}</Link>
        <span className="mx-2.5">·</span>
        <Link href="/privacy" className="transition hover:text-ink">{labels.privacy}</Link>
        <span className="mx-2.5">·</span>
        <Link href="/terms" className="transition hover:text-ink">{labels.terms}</Link>
      </footer>
    </main>
  );
}
