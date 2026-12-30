import { NextRequest, NextResponse } from "next/server";
import { siteOrigin, verifyAccess, metadataUrl, MCP_SCOPE, type Grant } from "../../lib/mcp-auth";
import { ASK_STYLE } from "../../lib/answer-style";
import { consumeMcp, consumeDaily, favouritesOrNone, getMcpGen, isAdminEmail, refundUse } from "../../lib/firebase-admin";
import { allowedChannels, channelNameOverrides } from "../../lib/channels";
import { research, historyList, historyOpen, toolText, updating, remind, type ToolResult } from "../../lib/mcp-research";
import { askBrain, isUpdating } from "../../lib/brain";
import { INSTRUCTIONS, RECHECK, openingCheck, SKILL, SKILL_FILE } from "../../lib/mcp-guide";

// The Claude connector: an MCP server (Streamable HTTP, stateless, JSON replies) that lets an account's
// own Claude do what the account can do on the website: search the archive, find videos, read
// transcripts, have La Tafti write a full Research answer, and look back through its history. Every
// request needs a La Tafti access token; without one Claude gets a 401 pointing at the sign-in metadata
// and starts the sign-in. Searches count against the account's daily connector allowance, Research
// against its daily answers; everything stays within the channels it may see. The brain does the work.

// Two generations of MCP side by side. The older one opens with initialize; the 2026-07-28 one sends its
// version with every request instead, asks server/discover, and is the only one that can carry a skill.
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MODERN = "2026-07-28";
const SERVER = { name: "latafti", title: "La Tafti", version: "1.1.0", websiteUrl: "https://latafti.com" };
const FRESH = { ttlMs: 600_000, cacheScope: "public" }; // the same for every account; checked again after ten minutes
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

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
      "Search what the scholars actually said across the archive's transcribed lectures and Q&A (Arabic and English), by meaning and by exact words. Returns passages of speech, best first, each with the minute before and after it (as far as they fit), the channel, video title, date, a YouTube link that opens at that moment, and a video_id; then about 50 further matches in a line each. For questions about what scholars say on a ruling, a topic, a hadith or a book. Quick, and doesn't use the account's daily answers. A passage is about a minute long, so the ruling or its condition can lie in the minutes after it, which read_transcript returns. The exact situation, other wordings and the general rule behind it each bring up different passages, so several searches find more than one. The answer is often in a video about something else, which the title won't show.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The question or topic, in English or Arabic." },
        arabic_terms: {
          type: "array",
          items: { type: "string" },
          maxItems: 12,
          description:
            'Arabic words a scholar or caller would say about this, mostly one or two words each, e.g. ["السبلان", "إعفاء اللحية"]. Many channels are matched only by their exact Arabic words, so a search without any misses most of them. A singular does not match a plural built differently (قبر, قبور). Rare technical terms are found first.',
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
      "Check whether quotes are word for word what a video's transcript says. For each one: whether it is exact, differs (with the transcript's own words) or isn't in that video, and a YouTube link that opens on the words; then the transcript from two minutes before to three minutes after each. Where another upload of the same talk is captioned with a different ruling at that line, it says so, and whether a listening model heard the quoted words. Spelling variants and harakat don't matter; the (t=SECONDS) marks are ignored. It checks the words, not who says them.",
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
        opening: {
          type: "array",
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              scholar: { type: "string", description: "A scholar the opening names." },
              says: { type: "string", description: "All that the opening says he holds, in its own words." },
              quotes: { type: "array", items: { type: "integer", minimum: 1 }, description: "Which of the quotes above carry it, by their place in the list (1 is the first)." },
            },
            required: ["scholar", "says", "quotes"],
          },
          description: "The opening of the answer these quotes are for, one entry for each scholar it names. Returned beside the quotes it rests on, to compare the two.",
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
      "La Tafti writes its full Research answer, as on latafti.com: it searches every channel and goes scholar by scholar, with each one's position, his own words and their translation, every point cited with its numbered source. For a thorough survey or La Tafti's own answer; search_lectures suits quick lookups. Takes from about a minute to a few minutes (deep), and uses one of the account's daily answers. If it isn't finished within about a minute, it returns a job_id for check_research.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, in English or Arabic, as the user would ask it on the website." },
        depth: {
          type: "string",
          enum: ["quick", "standard", "deep"],
          default: "standard",
          description: "quick: for a narrow point. standard: the default, a minute or two. deep: a few minutes, for broad or disputed questions.",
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
      "Wait for a Research answer that was still being written, by the job_id that research returned. Each call waits up to about a minute and returns the answer, or says it's still being written. Doesn't use another daily answer.",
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
      "List the questions this La Tafti account has asked (on the website or through the connector), newest first: each one's id, date, and whether it was a Research answer or a conversation from the Chat the site used to have.",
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
    used = await consumeMcp(g.sub, g.gen, isAdminEmail(g.em));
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
      headers: { "Content-Type": "application/json", "X-User-Id": g.sub, ...(isAdminEmail(g.em) ? { "X-Admin": "1" } : {}) }, // admins: no limits
      body: JSON.stringify({
        tool: name,
        arguments: args,
        channels,
        prefer: prefer.length ? prefer : undefined, // the scholars this account starred
        channel_names: Object.keys(names).length ? names : undefined,
      }),
    });
    const text = String(d.text || "");
    const checked = name === "check_quotes" && !d.is_error;
    const said = toolText(checked ? [text, openingCheck(args.opening, args.quotes), RECHECK].filter(Boolean).join("\n\n") : text, !!d.is_error);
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
    const used = await consumeDaily(g.sub, false, "connector", isAdminEmail(g.em));
    if (used.remaining < 0) {
      return toolText(
        `This La Tafti account has used today's ${used.cap} Research answers; they reset at midnight (UTC). search_lectures still works, and doesn't use them.`,
        true
      );
    }
    const [names, prefer] = await Promise.all([channelNameOverrides(), favouritesOrNone(g.sub, isAdminEmail(g.em))]);
    const depth = ["quick", "standard", "deep"].includes(String(args.depth)) ? String(args.depth) : undefined;
    const admin = isAdminEmail(g.em);
    return await research(
      g.sub,
      { question, channels: allow.channels, sheikhs: strList(args.sheikhs), prefer: prefer.length ? prefer : undefined, mode: depth, style: ASK_STYLE, channel_names: Object.keys(names).length ? names : undefined },
      used.remaining,
      admin
    );
  } catch (e) {
    if (await isUpdating(e)) return updating(); // couldn't list the channels: no daily answer counted yet
    return toolText("La Tafti couldn't do that just now - try again in a moment.", true);
  }
}

const badParams = (id: unknown, message: string) => ({ jsonrpc: "2.0", id, error: { code: -32602, message } });

async function handle(m: Rpc, g: Grant, modern = false) {
  if (!m || typeof m !== "object" || typeof m.method !== "string") {
    // a response or something unreadable: nothing to answer unless it carries an id
    return m && typeof m === "object" && "id" in m && !("result" in m || "error" in m)
      ? { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32600, message: "Invalid request" } }
      : null;
  }
  const notification = m.id === undefined || m.id === null;
  const ok = (result: object) =>
    notification
      ? null
      : { jsonrpc: "2.0", id: m.id, result: modern ? { resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": SERVER } } : result };
  const p = m.params && typeof m.params === "object" ? m.params : {};
  switch (m.method) {
    case "initialize": {
      const asked = String(p.protocolVersion || "");
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: INSTRUCTIONS,
      });
    }
    case "server/discover":
      return ok({
        supportedVersions: [MODERN],
        capabilities: { tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } },
        instructions: INSTRUCTIONS,
        ...FRESH,
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok(modern ? { tools: TOOLS, ...FRESH } : { tools: TOOLS });
    case "skills/list":
      return ok({ resultType: "complete", skills: [SKILL], ...FRESH });
    case "skills/get":
      return p.uri === SKILL.uri ? ok({ resultType: "complete", skill: SKILL, ...FRESH }) : badParams(m.id, `Unknown skill: ${String(p.uri)}`);
    case "resources/list": // the skill is found through skills/list
      return ok({ resources: [], ...FRESH });
    case "resources/templates/list":
      return ok({ resourceTemplates: [], ...FRESH });
    case "resources/read":
      return p.uri === SKILL_FILE.uri ? ok({ contents: [SKILL_FILE], ...FRESH }) : badParams(m.id, `Unknown resource: ${String(p.uri)}`);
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

// A request of the newer generation repeats its version, method and target in headers, and is refused when
// they differ. Null: nothing wrong.
function refuseModern(req: NextRequest, m: Rpc, version: unknown) {
  const fail = (code: number, message: string, data?: object) =>
    NextResponse.json({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message, ...(data ? { data } : {}) } }, { status: 400 });
  const header = req.headers.get("mcp-protocol-version");
  if (header !== version) return fail(-32020, `Header mismatch: MCP-Protocol-Version is ${header ?? "missing"}, the request says ${version ?? "nothing"}`);
  if (version !== MODERN) return fail(-32022, "Unsupported protocol version", { supported: [MODERN], requested: version });
  if (req.headers.get("mcp-method") !== m.method) return fail(-32020, "Header mismatch: Mcp-Method does not match the request's method");
  const target = m.method === "tools/call" ? m.params?.name : m.method === "resources/read" ? m.params?.uri : undefined;
  if (target !== undefined) {
    const raw = req.headers.get("mcp-name") ?? "";
    const coded = raw.match(/^=\?base64\?(.*)\?=$/)?.[1];
    if ((coded === undefined ? raw : Buffer.from(coded, "base64").toString("utf8")) !== target) {
      return fail(-32020, "Header mismatch: Mcp-Name does not match the request");
    }
  }
  return null;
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
  const version = many ? undefined : (msgs[0]?.params?._meta as Record<string, unknown> | undefined)?.[VERSION_KEY];
  const modern = !many && (version !== undefined || req.headers.get("mcp-protocol-version") === MODERN);
  const refused = modern ? refuseModern(req, msgs[0], version) : null;
  if (refused) return refused;
  const out = await Promise.all(msgs.map((m) => handle(m, grant, modern)));
  if (out.includes(REVOKED)) return unauthorized(site, true); // disconnected: Claude must sign in again
  const replies = out.filter((x) => x !== null);
  if (replies.length === 0) return new Response(null, { status: 202 }); // notifications only
  const unknown = modern && (replies[0] as { error?: { code?: number } }).error?.code === -32601;
  return NextResponse.json(many ? replies : replies[0], { status: unknown ? 404 : 200, headers: { "Cache-Control": "no-store" } });
}

// No server-to-client stream and no sessions: this server only answers POSTs.
export function GET() {
  return new Response("La Tafti's Claude connector takes MCP requests by POST.", { status: 405, headers: { Allow: "POST" } });
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
