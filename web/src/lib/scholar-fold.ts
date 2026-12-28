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
