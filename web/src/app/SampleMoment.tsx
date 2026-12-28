"use client";

import { MomentCard, type MomentSource } from "./Moments";
import { useLang } from "../lib/i18n";

// One real answer, shown before anyone has asked: what the site does is clearer seen than described.
const WORDS = "فان امن واستعمل هذا المعجون ونظف اسنانه ثم مج فمه من هذا المعجون ومن اثاره فانه حينئذ لا حرج على الصائم من ان يستعمل معجون الاسنان";
const SOURCE: MomentSource = {
  n: 7,
  timestamp: "15:00",
  title: "برنامج فتاوى | 4/9/2026 | الشيخ د. سالم محمد الدوبي",
  channel: "Dr. Salim al-Dubi",
  via: "Fatawa Islamiyya",
  date: "2026-09-28",
  url: "https://youtu.be/odr_8QjiCkY?t=900",
};

export default function SampleMoment({ className = "" }: { className?: string }) {
  const { t, lang } = useLang();
  return (
    <section className={className} aria-label={t("sample.label")}>
      <p dir="auto" className="text-[13px] text-muted">{t("sample.label")}</p>
      <p dir="auto" className="mt-1 font-serif text-[1.05rem] font-medium text-ink">{t("sample.q")}</p>
      <p dir="auto" className="mt-1 text-[14px] text-muted">{t("sample.who")}</p>
      <MomentCard lines={[`${WORDS} [7]`, ...(lang === "ar" ? [] : [t("sample.translation")])]} sources={[SOURCE]} />
    </section>
  );
}
