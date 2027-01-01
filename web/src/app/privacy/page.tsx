import type { Metadata } from "next";
import { LegalShell } from "../legal-shell";

export const metadata: Metadata = {
  title: "Privacy Policy · La Tafti",
  description: "How La Tafti handles your account and data.",
};

export default function PrivacyPage() {
  return (
    <LegalShell title="Privacy Policy" updated="30 December 2026">
      <p>
        La Tafti (&ldquo;the service&rdquo;, &ldquo;we&rdquo;) is a free tool for searching and asking
        questions across a library of Islamic lecture transcripts. This policy explains what we collect,
        why, and what choices you have. We keep it short because we collect little.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account.</strong> When you sign in with Google or with an email and password, we
          receive your email address and a unique account identifier from Firebase Authentication. We do
          not receive or store your Google password.
        </li>
        <li>
          <strong>Your questions and answers.</strong> Each question you ask and the answer you receive are
          saved to your account so your history appears in the sidebar. You can delete any of them at any
          time.
        </li>
        <li>
          <strong>Your starred scholars.</strong> If you star scholars, the list is kept with your account so
          their answers come first. Remove a star and it is gone from the list.
        </li>
        <li>
          <strong>Usage count.</strong> We count how many times your account uses La Tafti each day, on the
          website and through a connected assistant, to enforce the daily limits and to see whether people
          come back. The limits reset each day; the daily numbers are kept. They say nothing about what you
          asked.
        </li>
        <li>
          <strong>How often questions repeat.</strong> For each question we also keep a short code that holds none of
          its words, to count how often the same matter is asked again. It is kept without your account or the
          time, so we can&rsquo;t tell which one is yours.
        </li>
      </ul>
      <p>
        We do not use tracking cookies or third-party advertising, and we do not build advertising profiles.
        Sign-in uses only the storage needed to keep you signed in.
      </p>

      <h2>How your questions are processed</h2>
      <p>
        To produce an answer, your question is sent to our search service and to an AI provider
        (Anthropic&rsquo;s Claude) which generates the answer from the relevant transcript excerpts. Parts of the
        answer are written by an OpenAI model, which we reach through Vercel&rsquo;s AI Gateway: your question and
        the excerpts go there without your name or email, on a setting under which neither company keeps them
        or trains on them. To find
        passages that match its meaning, and not only its words, the text of your search also goes to Google
        (the Gemini API), without your name or email. Under its terms Google doesn&rsquo;t use it to improve its
        products, and keeps it for a limited time to detect misuse. Please
        avoid including sensitive personal information in your questions. Answers link to public YouTube
        videos at the cited moments; opening a link takes you to YouTube under its own terms and privacy
        policy. Answers also show each video&rsquo;s preview picture, which your browser
        loads from YouTube&rsquo;s image server.
      </p>

      <h2>Using La Tafti in Claude or ChatGPT</h2>
      <p>
        If you connect La Tafti to Claude or ChatGPT, the assistant sends us the searches, quotes to check and
        Research questions it makes for you (never your whole conversation), and we send back passages and answers
        from the archive. Research answers it asks for count toward your daily answers and are saved to your
        history, and it can read your saved questions and answers. We keep a daily count of its searches on your
        account. It only gets access after you sign in and allow it, and &ldquo;Disconnect Claude and ChatGPT&rdquo; in
        the sidebar ends that access everywhere. What the assistant does with the results is covered by the terms
        and privacy policy of its own maker, Anthropic or OpenAI.
      </p>

      <h2>Where your data lives</h2>
      <p>
        Accounts, usage counts, and saved history are stored in Google Firebase (Firestore and Firebase
        Authentication). Your saved history is readable only by your own signed-in account, except an answer you
        choose to share: anyone with its link can read that one until you stop sharing it. We do not sell
        your data or share it with anyone except the providers needed to run the service (Google Firebase
        and the Gemini API, Anthropic, OpenAI, and Vercel and our other hosting providers).
      </p>

      <h2>Keeping and deleting your data</h2>
      <ul>
        <li>Delete any saved question from the sidebar whenever you like.</li>
        <li>
          To delete your entire account and its data, contact us (below) and we will remove it. You can
          also stop using the service at any time.
        </li>
      </ul>

      <h2>Children</h2>
      <p>
        The service is not directed to children under 13 (or the minimum age of digital consent in your
        country), and we do not knowingly collect their data.
      </p>

      <h2>Changes</h2>
      <p>
        We may update this policy as the service evolves. Material changes will be reflected by the
        &ldquo;last updated&rdquo; date above.
      </p>

      <h2>Contact</h2>
      <p>
        Questions or requests about your data: <a href="mailto:omniveradigital@gmail.com">omniveradigital@gmail.com</a>.
      </p>
    </LegalShell>
  );
}
