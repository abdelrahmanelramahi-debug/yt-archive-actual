"use client";

import { useState } from "react";
import { MomentCard, type MomentSource } from "./Moments";
import { useLang } from "../lib/i18n";

// Real answers, shown before anyone has asked: what the site does is clearer seen than described. Each one sat in
// a lesson on something else, and each is by a different sheikh. The words are the transcript's own; the
// question, the lesson and the translation are in the dictionary under the same key.
const SAMPLES: { key: string; words: string; source: Omit<MomentSource, "n"> }[] = [
  {
    key: "wifi",
    words: "عنده الحق الذي له لا تستعمله الا باذنه لا تقدم على شيء هو حق له لا تنتفع منه الا باذنه",
    source: {
      timestamp: "1:04:26",
      title: "كتاب الفتن / شرح سنن ابن ماجه / الشيخ عبد المحسن بن حمد العباد البدر(16/1)",
      channel: "Shaykh Abdul-Muhsin al-Abbad",
      date: "2016-11-28",
      url: "https://youtu.be/egj3CG7qfPQ?t=3866",
    },
  },
  {
    key: "phone",
    words: "أما المصحف الضمني الذي في الهاتف فإنه لا يمس. وإنما الذي يمس هو الهاتف. فيجوز لمن يقرأ في الهاتف أن يقرأ ولو بغير وضوء",
    source: {
      timestamp: "58:23",
      title: "(11) شرح كتاب النكاح من دليل الطالب فضيلة الشيخ أ.د. سليمان الرحيلي",
      channel: "Shaykh Sulaiman al-Ruhaili",
      date: "2024-02-23",
      url: "https://youtu.be/ryjBeS7c4tM?t=3503",
    },
  },
  {
    key: "blood",
    words: "يجوز في القول الراجح من اقوال اهل العلم ان يصلي الانسان ولو عليه شيء من الدم وان كان هذا مخالف لقول جماهير اهل العلم",
    source: {
      timestamp: "41:20",
      title: "الدرس (25) (أحكام الصلح) تفسير آيات الأحكام | لفضيلة الشيخ د/ عزيز فرحان العنزي",
      channel: "Dr. Aziz Bin Farhan",
      date: "2023-02-11",
      url: "https://youtu.be/5_ZbsGsbfWI?t=2480",
    },
  },
];

export default function SampleMoment({ className = "" }: { className?: string }) {
  const { t, lang } = useLang();
  const [i, setI] = useState(0);
  const { key, words, source } = SAMPLES[i];
  const who = t(`sample.${key}.who`);
  return (
    <section className={className} aria-label={t("sample.label")}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted">{t("sample.label")}</p>
        {/* above the card, so it stays under the finger when the next example is taller */}
        <button type="button" onClick={() => setI((i + 1) % SAMPLES.length)} className="-my-2 shrink-0 whitespace-nowrap py-2 text-[13px] font-medium text-accent hover:underline">
          {t("sample.next")}
        </button>
      </div>
      <div aria-live="polite">
        <p className="mt-1 font-serif text-[1.05rem] font-medium text-ink">{t(`sample.${key}.q`)}</p>
        <p className="mt-1 text-[14px] text-muted">
          <span className="font-medium text-ink">{who}</span>{t("sample.in", { lesson: t(`sample.${key}.lesson`) })}
        </p>
        <MomentCard
          key={key}
          lines={[`${words} [1]`, ...(lang === "ar" ? [] : [t(`sample.${key}.translation`)])]}
          sources={[{ ...source, n: 1, channel: who }]}
        />
      </div>
    </section>
  );
}
