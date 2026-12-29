"use client";

import { LegalShell } from "../legal-shell";
import { LangToggle, useLang } from "../../lib/i18n";

const MAIL = "omniveradigital@gmail.com";
const Mail = () => <a dir="ltr" href={`mailto:${MAIL}`}>{MAIL}</a>;

// Prose in both languages, kept here rather than in the dictionary: it is only ever read as a page.
export default function About() {
  const { t, lang } = useLang();
  return (
    <LegalShell
      title={t("footer.about")}
      lang={lang}
      labels={{ home: t("footer.home"), about: t("footer.about"), privacy: t("footer.privacy"), terms: t("footer.terms") }}
      corner={<LangToggle />}
    >
      {lang === "ar" ? <Arabic /> : <English />}
    </LegalShell>
  );
}

function English() {
  return (
    <>
      <p>
        You have a question, and a scholar has probably answered it. But the answer may be 40 minutes into a lesson
        on something else, because a student happened to ask. La Tafti finds that minute and opens the video there.
      </p>

      <h2>How it works</h2>
      <ul>
        <li>You ask in English or Arabic.</li>
        <li>La Tafti searches transcripts of the scholars&rsquo; lessons, lectures and question sessions.</li>
        <li>It shows what each scholar said, with a link to the moment they said it.</li>
      </ul>

      <h2>It gives no rulings of its own</h2>
      <p>
        <span lang="ar">«لا تفتي»</span> means &ldquo;don&rsquo;t give fatwas&rdquo;, and that is the idea: the answer is the
        scholar&rsquo;s, not the website&rsquo;s.
      </p>
      <p>
        An AI finds the passages and writes the answer around them, and it can make mistakes. The transcripts come
        from speech, so they have mistakes too. <strong>Always open the video and hear it for yourself</strong>, and take
        your own situation to a scholar you trust.
      </p>

      <h2>Who makes it</h2>
      <p>
        La Tafti is an independent project. It is not run by the scholars or their channels, and they have not
        reviewed its answers. The videos belong to their owners, and every link opens the original on YouTube.
      </p>

      <h2>Contact</h2>
      <p>
        Found a mistake, or is one of these videos yours? Write to <Mail />.
      </p>
    </>
  );
}

function Arabic() {
  return (
    <>
      <p>
        عندك سؤال، والغالب أن أحد العلماء أجاب عنه. لكن الجواب قد يكون في الدقيقة الأربعين من درس في موضوع آخر، لأن
        طالبًا سأل عنه. «لا تفتي» تجد لك تلك الدقيقة وتفتح المقطع عندها.
      </p>

      <h2>كيف تعمل</h2>
      <ul>
        <li>تسأل بالعربية أو الإنجليزية.</li>
        <li>تبحث «لا تفتي» في نصوص دروس العلماء ومحاضراتهم ومجالس الأسئلة.</li>
        <li>تعرض لك ما قاله كل عالم، مع رابط إلى اللحظة التي قاله فيها.</li>
      </ul>

      <h2>لا تفتي من عندها</h2>
      <p>اسمها هو فكرتها: الجواب جواب الشيخ، لا جواب الموقع.</p>
      <p>
        يبحث الذكاء الاصطناعي عن المقاطع ويكتب الجواب بناءً عليها، وقد يخطئ. والنصوص مفرَّغة آليًّا من الصوت، ففيها أخطاء
        أيضًا. <strong>افتح المقطع دائمًا واسمع بنفسك</strong>، واعرض حالتك على عالم تثق به.
      </p>

      <h2>من وراءها</h2>
      <p>
        «لا تفتي» مشروع مستقل. لا يديره العلماء ولا قنواتهم، ولم يراجعوا أجوبته. والمقاطع ملك لأصحابها، وكل رابط يفتح
        المقطع الأصلي على YouTube.
      </p>

      <h2>للتواصل</h2>
      <p>
        وجدت خطأ، أو كان أحد هذه المقاطع لك؟ راسلنا على <Mail />.
      </p>
    </>
  );
}
