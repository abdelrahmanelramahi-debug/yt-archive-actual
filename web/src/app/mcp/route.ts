import { NextRequest, NextResponse } from "next/server";
import { siteOrigin, verifyAccess, metadataUrl, MCP_SCOPE, type Grant } from "../../lib/mcp-auth";
import { trialStyle } from "../../lib/trial-style";
import { consumeMcp, consumeDaily, favouritesOrNone, getMcpGen, isAdminEmail, refundUse } from "../../lib/firebase-admin";
import { allowedChannels, channelNameOverrides } from "../../lib/channels";
import { research, historyList, historyOpen, toolText, updating, remind, AI_LINE, type ToolResult } from "../../lib/mcp-research";
import { askBrain, isUpdating } from "../../lib/brain";

// The Claude connector: an MCP server (Streamable HTTP, stateless, JSON replies) that lets an account's
// own Claude do what the account can do on the website: search the archive, find videos, read
// transcripts, have La Tafti write a full Research answer, and look back through its history. Every
// request needs a La Tafti access token; without one Claude gets a 401 pointing at the sign-in metadata
// and starts the sign-in. Searches count against the account's daily connector allowance, Research
// against its daily answers; everything stays within the channels it may see. The brain does the work.

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

// Finding and answering below follow the site's "By scholar" answer (AGENT_PROMPT in the brain's app.py),
// reworded for an assistant in a chat: when that changes, change this too. Some assistants don't read
// these instructions, so search_lectures' own description carries the heart of them.
const INSTRUCTIONS = `La Tafti (لا تفتي, "don't issue fatwas") is a searchable archive of Islamic scholars' lectures, lessons and Q&A sessions, transcribed from tens of thousands of videos in Arabic and English. Use it whenever the user asks what the scholars say about a ruling, a topic, a hadith or a book. Every ruling comes from the archive, never from your own knowledge. In short: search two or three times in different words, read around what you find, and answer in the scholars' own words, each checked and linked to the moment he said it.

What it is for: getting an obscure question answered by a scholar the user trusts, in his own words, one click from the minute he said it. The answer is often in a video about something else: a question about blood on a bandage, answered 23 minutes into a lesson on Hajj because a student asked. So judge a passage by what is said in it, never by the video's title, and when that is where the answer was, name the lesson.

Finding the answer yourself (most questions; doesn't use the account's daily answers):
1. Two or three search_lectures calls: the user's exact situation, the same in other words, and the general rule behind it. Give each 5 to 8 arabic_terms, mostly one or two words: the fiqh term, the wording of a hadith on it, and the plain words a caller would use, with the everyday verb (ينسى, يشك) and not only the noun. A singular doesn't find a plural built differently (قبر, قبور), nor the reverse: give both. Many channels match only exact Arabic words, and long phrases rarely match, so few results mean the words were too narrow, not that nothing was said.
2. read_transcript around every passage that could bear on the answer, and around any of the further matches listed in a line each after them that could: the direct answer is sometimes there. A passage is about a minute; most come with the minute before and after it, but the ruling or its condition can lie further on, and the words can be a caller's or a view the scholar goes on to reject.
3. Search again for what is still open, in the scholars' own wording. Look for each part of the question (is it allowed, is the prayer valid, what to do now). Before leaving a part open, search for it by itself at least twice, in different words.
4. check_quotes, once, with every quote you are about to give. It says whether the words are really in the transcript and gives the link that opens on them.

Writing it, unless the user wants another layout:
- First, one to three sentences with the verdict and who says so, naming any scholar who differs.
- Then a section per scholar, most direct answer first (a scholar the user starred on La Tafti, which the search results name, comes before the others when he answers it): his position in one sentence; his exact words, copied from one passage in their original language, with a translation if needed and the link to the moment he says them, not the start of the discussion; then any condition or evidence he gives, each with its link.
- Practical questions: keep it short, three or four scholars in full, then every other scholar you already read who answers it, each in one line with a few of his words and the link (don't search only to fill this part). Disagreements: every position.
- Last, only when it matters, one line on a part of the question you didn't find an answer to. Never open with that, and never say or hint that no scholar rules on something or that the archive has nothing on it: another search might find it. If you applied a scholar's general rule to the case, say he gave it as a general rule.
- End every answer drawn from La Tafti, whatever its layout or length, with this line in the user's language: "${AI_LINE}"
- Never guess who is speaking, merge differing views or pick a side. If his view changed, give the dates, latest first.

Other tools:
- sheikhs, on every search and on research: use it when the user wants only certain sheikhs. It covers each one's own channel and the shared ones he speaks on, without the others there. Otherwise leave it out.
- research when the user wants La Tafti's own full answer, or asks for "research", "deep" or "verbatim". It takes a minute or more and uses one of the account's daily answers, so not for a quick lookup. Depth: quick for a narrow point, standard by default, deep for broad or disputed topics. If it's still writing, call check_research with its job_id.
- find_videos when the user names a book, a lesson series or a lecture.
- my_history and open_saved when the user refers to something they asked La Tafti before.`;

const CHANNELS_ARG = {
  type: "array",
  items: { type: "string" },
  description: "Only these channels (slugs from list_channels). Leave out to search every channel.",
};
const SHEIKHS_ARG = {
  type: "array",
  items: { type: "string" },
  description:
    'Only these sheikhs, on whichever channels they speak, e.g. ["Aziz bin Farhan"]. Use it when the user asks for particular people ("only Sheikh Aziz", "what do Ibn Baz and Ibn Uthaymeen say"), with the names as they gave them, in English or Arabic, or the ids from list_channels. Otherwise leave it out: everyone is searched.',
};
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const SPEECH = new Set(["search_lectures", "read_transcript", "check_quotes"]); // what an answer is written from

const TOOLS = [
  {
    name: "search_lectures",
    title: "Search the scholars' lectures",
    description:
      "Search what the scholars actually said across the archive's transcribed lectures and Q&A (Arabic and English). Returns passages of speech, best first, each with the minute before and after it (as far as they fit), the channel, video title, date, a YouTube link that opens at that moment, and a video_id; then about 50 further matches in a line each, to open with read_transcript when one could hold the answer. Matches by meaning and by exact words. Quick, and doesn't use the account's daily answers: the default way to answer a question yourself. One search is not enough to answer from: search the exact situation, other wordings and the general rule, read around the useful passages with read_transcript, then search again for what is open. The answer is often in a video about something else, so go by the words, not the title. Answer with the verdict first, then a section per scholar with his exact words and the link to that moment, unless the user wants another layout, and end with a line saying it was written by AI, which can make mistakes, so the links should be opened and heard.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The question or topic, in English or Arabic." },
        arabic_terms: {
          type: "array",
          items: { type: "string" },
          maxItems: 12,
          description:
            'Arabic words a scholar or caller would say about this, mostly one or two words each, e.g. ["السبلان", "إعفاء اللحية"]. Many channels are matched only by their exact Arabic words, so always include some, with both the singular and a plural built differently (قبر, قبور); rare technical terms are found first.',
        },
        other_phrasings: {
          type: "array",
          items: { type: "string" },
          maxItems: 5,
          description: "Other ways to put the search, searched together with the query.",
        },
        sheikhs: SHEIKHS_ARG,
        channels: CHANNELS_ARG,
        max_results: { type: "integer", minimum: 1, maximum: 40, default: 20, description: "How many passages to return in full (default 20); up to 60 further matches come as a line each." },
      },
      required: ["query"],
    },
    annotations: { title: "Search the scholars' lectures", ...READ_ONLY },
  },
  {
    name: "find_videos",
    title: "Find videos by title",
    description:
      'Find videos by their title: a lesson series on a book (e.g. "الآجرومية", "Kitab at-Tawhid"), a named lecture, or a topic likely to be in titles. Returns the matching series, each with its videos in lesson order (links and video_ids) and any lesson numbers missing from the archive.',
    inputSchema: {
      type: "object",
      properties: {
        titles: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 4,
          description: "Phrases from the titles, e.g. both the Arabic and the English name of the book.",
        },
        sheikhs: SHEIKHS_ARG,
        channels: CHANNELS_ARG,
      },
      required: ["titles"],
    },
    annotations: { title: "Find videos by title", ...READ_ONLY },
  },
  {
    name: "read_transcript",
    title: "Read a video's transcript",
    description:
      "Read part of one video's transcript, with a (t=SECONDS) mark every 15 seconds or so to put in a link that opens there: the context around a passage (start a minute or two before it), or a whole short lesson. Up to 20 minutes per call; call again to carry on.",
    inputSchema: {
      type: "object",
      properties: {
        video_id: { type: "string", description: "The video_id from search_lectures or find_videos (a YouTube link works too)." },
        start: { type: "string", description: 'Where to start, as a time like "25:29" or "1:02:03" (default: the beginning).' },
        minutes: { type: "number", minimum: 0.5, maximum: 20, default: 5, description: "How many minutes to read (default 5)." },
      },
      required: ["video_id"],
    },
    annotations: { title: "Read a video's transcript", ...READ_ONLY },
  },
  {
    name: "check_quotes",
    title: "Check quotes against the transcript",
    description:
      "Check that quotes are word for word what a video's transcript says, before giving them to the user. For each one: whether it is exact, differs (with the transcript's own words) or isn't in that video, and a YouTube link that opens on the words. Spelling variants and harakat don't matter; the (t=SECONDS) marks are ignored. It checks the words, not who says them.",
    inputSchema: {
      type: "object",
      properties: {
        quotes: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              video_id: { type: "string", description: "The video the quote is from (its video_id or YouTube link)." },
              quote: { type: "string", description: "The quote in its original language, not a translation." },
            },
            required: ["video_id", "quote"],
          },
          description: "The quotes to check, up to 20.",
        },
      },
      required: ["quotes"],
    },
    annotations: { title: "Check quotes against the transcript", ...READ_ONLY },
  },
  {
    name: "research",
    title: "Write a La Tafti Research answer",
    description:
      "Have La Tafti write its full Research answer, exactly as on latafti.com: it reads up to hundreds of moments across the channels and writes a long briefing of what the scholars say, every point cited with its numbered source. Use it when the user wants a thorough survey or La Tafti's own answer, not for quick lookups (search_lectures is for those). Takes from about 30 seconds (quick) to a few minutes (deep), and uses one of the account's daily answers. If it isn't finished within about a minute you get a job_id: call check_research with it.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, in English or Arabic, as the user would ask it on the website." },
        depth: {
          type: "string",
          enum: ["quick", "standard", "deep"],
          default: "standard",
          description: "quick: about 120 moments, ~30 s, for a narrow point. standard: about 500 moments, a minute or two, the default. deep: about 1,000 moments, a few minutes, for broad or disputed questions.",
        },
        style: {
          type: "string",
          enum: ["topical", "verbatim", "moments"],
          default: "topical",
          description: "topical: organised by point (default). verbatim: grouped by scholar, quoting their own words. moments: one section per scholar with their position, a key quote and its translation.",
        },
        sheikhs: SHEIKHS_ARG,
        channels: CHANNELS_ARG,
      },
      required: ["question"],
    },
    annotations: { title: "Write a La Tafti Research answer", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "check_research",
    title: "Wait for a Research answer",
    description:
      "Keep waiting for a Research answer that was still being written: pass the job_id that research or the last check_research gave you. Each call waits up to about a minute; call again while it says it's still writing. Doesn't use another daily answer.",
    inputSchema: {
      type: "object",
      properties: { job_id: { type: "string", description: "The job_id from research." } },
      required: ["job_id"],
    },
    annotations: { title: "Wait for a Research answer", ...READ_ONLY },
  },
  {
    name: "my_history",
    title: "List my saved questions",
    description:
      "List the questions this La Tafti account has asked (on the website or through you), newest first: each one's id, date, and whether it was a Research answer or a Chat conversation.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "List my saved questions", ...READ_ONLY },
  },
  {
    name: "open_saved",
    title: "Open a saved answer",
    description: "Read one saved Research answer or Chat conversation from the account's history in full, with its sources. Pass the id from my_history.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The id from my_history." } },
      required: ["id"],
    },
    annotations: { title: "Open a saved answer", ...READ_ONLY },
  },
  {
    name: "list_channels",
    title: "List the channels and sheikhs",
    description:
      "List the scholars' channels in the archive: each one's slug (to limit a search), name, number of videos, and whether it is searched by meaning or by exact Arabic words. Then every sheikh and speaker, with the id and name to limit a search to them.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "List the channels and sheikhs", ...READ_ONLY },
  },
];

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> };
const REVOKED = Symbol("revoked");

const SEARCH_TOOLS = new Set(["search_lectures", "find_videos", "read_transcript", "check_quotes", "list_channels"]);

const strList = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, 60) : undefined;

async function callTool(params: Record<string, unknown>, g: Grant): Promise<ToolResult | typeof REVOKED> {
  const name = String(params?.name || "");
  const args = (params?.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
  if (!SEARCH_TOOLS.has(name)) return otherTool(name, args, g);
  let used;
  try {
    used = await consumeMcp(g.sub, g.gen);
  } catch {
    return toolText("Couldn't check your La Tafti allowance just now - try again in a moment.", true);
  }
  if (used.revoked) return REVOKED;
  if (used.remaining < 0) {
    return toolText(`This La Tafti account has used today's ${used.cap} searches. They reset at midnight (UTC).`, true);
  }
  let channels: string[] | undefined;
  try {
    const allow = await allowedChannels(isAdminEmail(g.em), undefined, g.sub);
    if (allow.blocked) return toolText("There are no channels this account can search.", true);
    channels = allow.channels;
  } catch (e) {
    await refundUse(g.sub, "mcp");
    if (await isUpdating(e)) return updating();
    return toolText("Couldn't check which channels you can search - try again in a moment.", true);
  }
  const [names, prefer] = await Promise.all([channelNameOverrides(), favouritesOrNone(g.sub, isAdminEmail(g.em))]);
  try {
    const d = await askBrain<{ text?: string; is_error?: boolean }>("/mcp/call", 55_000, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-User-Id": g.sub },
      body: JSON.stringify({
        tool: name,
        arguments: args,
        channels,
        prefer: prefer.length ? prefer : undefined, // the scholars this account starred
        channel_names: Object.keys(names).length ? names : undefined,
      }),
    });
    const said = toolText(String(d.text || ""), !!d.is_error);
    return SPEECH.has(name) ? remind(said) : said;
  } catch (e) {
    await refundUse(g.sub, "mcp"); // the user got nothing for it, so it isn't counted
    if (await isUpdating(e)) return updating();
    return toolText("La Tafti couldn't do that just now - try again in a moment.", true);
  }
}

// Research, its wait, and the history: these check the connection is still allowed themselves (the
// search tools do it as part of counting the connector allowance).
async function otherTool(name: string, args: Record<string, unknown>, g: Grant): Promise<ToolResult | typeof REVOKED> {
  try {
    if ((await getMcpGen(g.sub)) !== g.gen) return REVOKED;
  } catch {
    return toolText("Couldn't check your La Tafti account just now - try again in a moment.", true);
  }
  try {
    if (name === "check_research") {
      const jobId = typeof args.job_id === "string" ? args.job_id.trim() : "";
      if (!/^[0-9a-f]{32}$/.test(jobId)) return toolText("Give the job_id that research returned.", true);
      return await research(g.sub, { job_id: jobId }, undefined, isAdminEmail(g.em));
    }
    if (name === "my_history") return await historyList(g.sub);
    if (name === "open_saved") return await historyOpen(g.sub, typeof args.id === "string" ? args.id.trim() : "");
    // research: one of the account's daily answers, as on the website
    const question = typeof args.question === "string" ? args.question.trim().slice(0, 2000) : "";
    if (!question) return toolText("Give the question to research.", true);
    const allow = await allowedChannels(isAdminEmail(g.em), strList(args.channels), g.sub);
    if (allow.blocked) return toolText("None of those channels can be searched from this account.", true);
    const used = await consumeDaily(g.sub, false);
    if (used.remaining < 0) {
      return toolText(
        `This La Tafti account has used today's ${used.cap} Research answers; they reset at midnight (UTC). search_lectures still works, and doesn't use them.`,
        true
      );
    }
    const [names, prefer] = await Promise.all([channelNameOverrides(), favouritesOrNone(g.sub, isAdminEmail(g.em))]);
    const depth = ["quick", "standard", "deep"].includes(String(args.depth)) ? String(args.depth) : undefined;
    const style = ["topical", "verbatim", "moments"].includes(String(args.style)) ? String(args.style) : undefined;
    const admin = isAdminEmail(g.em);
    return await research(
      g.sub,
      { question, channels: allow.channels, sheikhs: strList(args.sheikhs), prefer: prefer.length ? prefer : undefined, mode: depth, style: trialStyle(style, admin), channel_names: Object.keys(names).length ? names : undefined },
      used.remaining,
      admin
    );
  } catch (e) {
    if (await isUpdating(e)) return updating(); // couldn't list the channels: no daily answer counted yet
    return toolText("La Tafti couldn't do that just now - try again in a moment.", true);
  }
}

async function handle(m: Rpc, g: Grant) {
  if (!m || typeof m !== "object" || typeof m.method !== "string") {
    // a response or something unreadable: nothing to answer unless it carries an id
    return m && typeof m === "object" && "id" in m && !("result" in m || "error" in m)
      ? { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32600, message: "Invalid request" } }
      : null;
  }
  const notification = m.id === undefined || m.id === null;
  const ok = (result: unknown) => (notification ? null : { jsonrpc: "2.0", id: m.id, result });
  const p = m.params && typeof m.params === "object" ? m.params : {};
  switch (m.method) {
    case "initialize": {
      const asked = String(p.protocolVersion || "");
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "latafti", title: "La Tafti", version: "1.0.0", websiteUrl: "https://latafti.com" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      if (!TOOLS.some((t) => t.name === p.name)) {
        return notification ? null : { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Unknown tool: ${String(p.name)}` } };
      }
      const res = await callTool(p, g);
      return res === REVOKED ? REVOKED : ok(res);
    }
    default:
      if (notification || m.method.startsWith("notifications/")) return null;
      return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

function unauthorized(site: string, invalid: boolean) {
  const challenge =
    `Bearer resource_metadata="${metadataUrl(site)}", scope="${MCP_SCOPE}"` + (invalid ? `, error="invalid_token"` : "");
  return NextResponse.json(
    { error: invalid ? "invalid_token" : "unauthorized", error_description: "Sign in to La Tafti to use this connector." },
    { status: 401, headers: { "WWW-Authenticate": challenge } }
  );
}

export async function POST(req: NextRequest) {
  const site = siteOrigin(req);
  const token = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  const grant = token ? await verifyAccess(site, token) : null;
  if (!grant) return unauthorized(site, !!token);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const many = Array.isArray(body);
  const msgs = (many ? body : [body]) as Rpc[];
  if (msgs.length === 0 || msgs.length > 20) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, { status: 400 });
  }
  const out = await Promise.all(msgs.map((m) => handle(m, grant)));
  if (out.includes(REVOKED)) return unauthorized(site, true); // disconnected: Claude must sign in again
  const replies = out.filter((x) => x !== null);
  if (replies.length === 0) return new Response(null, { status: 202 }); // notifications only
  return NextResponse.json(many ? replies : replies[0], { headers: { "Cache-Control": "no-store" } });
}

// No server-to-client stream and no sessions: this server only answers POSTs.
export function GET() {
  return new Response("La Tafti's Claude connector takes MCP requests by POST.", { status: 405, headers: { Allow: "POST" } });
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
