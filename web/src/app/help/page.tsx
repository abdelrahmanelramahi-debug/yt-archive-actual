import type { Metadata } from "next";
import { LegalShell } from "../legal-shell";

export const metadata: Metadata = {
  title: "La Tafti in Claude and ChatGPT · Help",
  description: "How to connect La Tafti to Claude or ChatGPT, what it can do there, and what to check.",
};

export default function HelpPage() {
  return (
    <LegalShell title="La Tafti in Claude and ChatGPT" updated="29 December 2026">
      <p>
        Connect La Tafti to Claude or ChatGPT and ask there. The assistant searches the scholars&rsquo; lectures for
        you and answers with their words and a link to the minute each was said.
      </p>

      <h2>Before you rely on an answer</h2>
      <p>
        Claude and ChatGPT are AI, and the transcripts are made from speech by machine. Either can get a
        scholar&rsquo;s words wrong or leave out a condition he gave. Open the link and listen before you act on an
        answer. What the AI writes is not a fatwa.
      </p>

      <h2>What you need</h2>
      <p>
        A La Tafti account, which is free (guests can&rsquo;t connect), and a Claude or ChatGPT account that allows
        custom connectors.
      </p>

      <h2>Connect it to Claude</h2>
      <ol>
        <li>Open Settings, then Connectors, and choose Add custom connector.</li>
        <li>Name it La Tafti and paste the address: <code>https://latafti.com/mcp</code></li>
        <li>Press Connect, sign in to La Tafti, and press &ldquo;I understand, allow&rdquo;.</li>
        <li>In a chat, check that La Tafti is switched on in the tools menu, then ask.</li>
      </ol>
      <p>
        In Claude Code: <code>claude mcp add --transport http latafti https://latafti.com/mcp</code>
      </p>

      <h2>Connect it to ChatGPT</h2>
      <p>This works on the ChatGPT website, on plans that allow custom MCP servers.</p>
      <ol>
        <li>Open Plugins, press the plus button, and choose Add custom MCP server.</li>
        <li>Name it La Tafti, paste the same address, and choose OAuth if it asks how to sign in.</li>
        <li>Create it, sign in to La Tafti, and press &ldquo;I understand, allow&rdquo;.</li>
        <li>In a new chat, type @ and pick La Tafti, then ask.</li>
      </ol>

      <h2>What to ask</h2>
      <ul>
        <li>What do the scholars say about praying with a phone that keeps ringing?</li>
        <li>Give me Ibn Baz&rsquo;s own words on combining prayers because of rain.</li>
        <li>Find the lessons on Kitab at-Tawhid and go through the first one with me.</li>
        <li>What did I ask La Tafti last week?</li>
      </ul>

      <h2>What it can do</h2>
      <ul>
        <li>Search what was said in the lectures, and the video titles.</li>
        <li>Read a video&rsquo;s transcript, up to 20 minutes at a time.</li>
        <li>Check that a quote is word for word what the transcript says.</li>
        <li>Have La Tafti write a full Research answer, which is saved to your history.</li>
        <li>List and open your saved questions.</li>
      </ul>
      <p>It can&rsquo;t delete anything or change your account.</p>

      <h2>Limits</h2>
      <p>
        Each account has a number of searches a day through Claude and ChatGPT, shown under &ldquo;Use in Claude&rdquo; in
        the menu. Research answers count toward your daily answers on the website. Both start again at midnight UTC.
      </p>

      <h2>If something goes wrong</h2>
      <ul>
        <li><strong>&ldquo;La Tafti is being updated&rdquo;:</strong> wait a few minutes and ask again.</li>
        <li><strong>It asks you to connect again:</strong> sign in once more. This happens after you disconnect it.</li>
        <li><strong>It answers without La Tafti:</strong> check that it is switched on in that chat, and name it in your question.</li>
        <li><strong>It didn&rsquo;t find an answer:</strong> that doesn&rsquo;t mean no scholar spoke about it. Ask in other words.</li>
      </ul>

      <h2>Disconnecting</h2>
      <p>
        Open &ldquo;Use in Claude&rdquo; in the La Tafti menu and press &ldquo;Disconnect Claude and ChatGPT&rdquo;. That signs
        them out everywhere. What is sent and kept is described in the <a href="/privacy">Privacy Policy</a>.
      </p>

      <h2>Contact</h2>
      <p>
        Questions or problems: <a href="mailto:omniveradigital@gmail.com">omniveradigital@gmail.com</a>.
      </p>
    </LegalShell>
  );
}
