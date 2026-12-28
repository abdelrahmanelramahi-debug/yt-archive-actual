// A "By scholar" answer to a practical question puts the scholars who answer it most directly first, then
// a line of only "---", then everyone else in short. The page folds that second part away (app/page.tsx);
// the connector sends plain text, where there is nothing to fold (mcp-research.ts).
const FOLD = /^\s*-{3,}\s*$/;
const SECTION = /^\s*#{1,4}\s+(.*)$/;

/* The names heading each section, in order. */
export const scholarNames = (text: string): string[] =>
  text.split("\n").flatMap((l) => l.match(SECTION)?.[1].replace(/\*\*/g, "").trim() || []);

/* A last paragraph after the last quote belongs to the whole answer (what it found nothing on), not to the
   scholar above it: [the rest, that paragraph]. */
function closingLine(rest: string): [string, string] {
  const m = rest.match(/^([\s\S]*\n)\s*\n([^\n]+)\s*$/);
  const before = m?.[1].trimEnd().split("\n").pop() ?? "";
  return m && !/^\s*[#>*•-]/.test(m[2]) && /^\s*[>*•-]/.test(before) ? [m[1], m[2]] : [rest, ""];
}

/* The part to show, the part to fold away ("" unless the line stands between two sections), and the
   closing line to show under the fold. */
export function splitScholars(text: string): [string, string, string] {
  const lines = text.replace(/\n\s*-{1,2}$/, "").split("\n"); // a fold line still being written
  const at = lines.findIndex((l, i) => FOLD.test(l) && lines.slice(0, i).some((x) => SECTION.test(x)));
  const kept = lines.filter((l) => !FOLD.test(l)).join("\n");
  if (at < 0) return [kept, "", ""];
  const rest = lines.slice(at + 1).filter((l) => !FOLD.test(l)).join("\n");
  if (!scholarNames(rest).length) return [kept, "", ""];
  return [lines.slice(0, at).join("\n"), ...closingLine(rest)];
}

/* The whole answer without the line, for where nothing folds. */
export const unfolded = (text: string): string => splitScholars(text).filter(Boolean).join("\n");

// stands where a quote was, once the quote has moved to the top of the answer
export const MOVED = "\u2191";

/* The first scholar's name and quote, to open the answer with, and the text with a one-line pointer in the
   quote's place (so it isn't shown twice); a section that was only the quote goes altogether. Null when there is none, or, while the answer is being written, until the quote is whole. */
export function leadQuote(text: string, writing = false): { name: string; quote: string[]; rest: string } | null {
  const lines = text.split("\n");
  const head = lines.findIndex((l) => SECTION.test(l));
  if (head < 0) return null;
  const isQuote = (l: string) => /^\s*>/.test(l);
  let from = head + 1;
  while (from < lines.length && !isQuote(lines[from]) && !SECTION.test(lines[from])) from++;
  if (from >= lines.length || !isQuote(lines[from])) return null;
  let to = from;
  while (to < lines.length && isQuote(lines[to])) to++;
  if (writing && to === lines.length) return null;
  const next = lines.findIndex((l, i) => i >= to && (SECTION.test(l) || FOLD.test(l)));
  const quoteOnly = !(writing && next < 0) && ![...lines.slice(head + 1, from), ...lines.slice(to, next < 0 ? undefined : next)].some((l) => l.trim());
  return {
    name: lines[head].match(SECTION)![1].replace(/\*\*/g, "").trim(),
    quote: lines.slice(from, to).map((l) => l.replace(/^\s*>\s?/, "")),
    rest: (quoteOnly
      ? [...lines.slice(0, head), ...lines.slice(to)]
      : [...lines.slice(0, from), lines[from].replace(/^(\s*>\s?)/, `$1${MOVED}`), ...lines.slice(to)]
    ).join("\n"),
  };
}
