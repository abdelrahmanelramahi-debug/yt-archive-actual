import type { Metadata, Viewport } from "next";
import { Inter, Fraunces, IBM_Plex_Sans_Arabic } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { AuthProvider } from "../lib/auth";
import { LangProvider } from "../lib/i18n";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

// Characterful literary serif — carries the page's identity (headline + question).
const fraunces = Fraunces({
  subsets: ["latin"],
  variable: "--font-fraunces",
  display: "swap",
  axes: ["opsz", "SOFT"],
});

// Arabic face for the Arabic interface (Latin stays Inter/Fraunces; Arabic glyphs fall to this).
const plexArabic = IBM_Plex_Sans_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600"],
  variable: "--font-arabic",
  display: "swap",
});

const PROMISE = "Ask any question about Islam and hear the scholars answer it, on video, at the exact moment.";

export const metadata: Metadata = {
  metadataBase: new URL("https://latafti.com"),
  // what a link to the site shows in WhatsApp and elsewhere
  openGraph: { type: "website", siteName: "La Tafti", title: "La Tafti", description: PROMISE, images: [{ url: "/share.png", width: 1200, height: 630 }] },
  twitter: { card: "summary_large_image", title: "La Tafti", description: PROMISE, images: ["/share.png"] },
  title: "La Tafti",
  appleWebApp: { title: "La Tafti" }, // the name under the home-screen icon
  description:
    "Not a fatwa — the words of the scholars themselves, traced to the moment they were said. Ask across thousands of hours of lectures and debates, with timestamps.",
};

// Pinch-zoom stays enabled (no maximum-scale); the 16px inputs are what stop focus auto-zoom.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // One controllable (non-media) <meta theme-color> so a client effect can re-point it when the
  // mobile sidebar opens/closes — iOS tints the top/bottom safe-area strips from it, and a
  // translucent backdrop can leave a stale blend there otherwise. themeInit fixes it for dark
  // before paint; page.tsx keeps it in sync after.
  themeColor: "#fafaf8",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Set the theme before paint so there's no flash of the wrong colours. Default follows the OS.
  const themeInit = `(function(){try{var c=localStorage.getItem('theme')||'system';var t=c==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):c;var e=document.documentElement;e.setAttribute('data-theme',t);e.setAttribute('data-theme-choice',c);var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content',t==='dark'?'#16150f':'#fafaf8');var l=localStorage.getItem('lang')||(/^ar\\b/i.test(navigator.language)?'ar':'en');if(l==='ar'){e.setAttribute('lang','ar');e.setAttribute('dir','rtl');}}catch(e){document.documentElement.setAttribute('data-theme','light');}})();`;
  return (
    <html
      lang="en"
      className={`${inter.variable} ${fraunces.variable} ${plexArabic.variable}`}
      data-theme="light"
      suppressHydrationWarning
    >
      <body>
        <Script id="theme-init" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: themeInit }} />
        <LangProvider>
          <AuthProvider>{children}</AuthProvider>
        </LangProvider>
      </body>
    </html>
  );
}
