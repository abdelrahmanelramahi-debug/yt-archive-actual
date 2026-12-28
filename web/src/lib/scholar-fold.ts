// A "By scholar" answer to a practical question puts the scholars who answer it most directly first, then
// a line of only "---", then everyone else in short. The page folds that second part away (app/page.tsx);
// the connector sends plain text, where there is nothing to fold (mcp-research.ts).
const FOLD = /^\s*-{3,}\s*$/;
const SECTION = /^\s*#{1,4}\s+(.*)$/;

/* The names heading each section, in order. */
export const scholarNames = (text: string): string[] =>
  text.split("\n").flatMap((l) => l.match(SECTION)?.[1].replace(/\*\*/g, "").trim() || []);

/* The part to show, and the part to fold away: "" unless the line stands between two sections. */
export function splitScholars(text: string): [string, string] {
  const lines = text.replace(/\n\s*-{1,2}$/, "").split("\n"); // a fold line still being written
  const at = lines.findIndex((l, i) => FOLD.test(l) && lines.slice(0, i).some((x) => SECTION.test(x)));
  const kept = lines.filter((l) => !FOLD.test(l)).join("\n");
  if (at < 0) return [kept, ""];
  const rest = lines.slice(at + 1).filter((l) => !FOLD.test(l)).join("\n");
  return scholarNames(rest).length ? [lines.slice(0, at).filter((l) => !FOLD.test(l)).join("\n"), rest] : [kept, ""];
}

/* The whole answer without the line, for where nothing folds. */
export const unfolded = (text: string): string => splitScholars(text).filter(Boolean).join("\n");
