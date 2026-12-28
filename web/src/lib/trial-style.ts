// The rebuilt "By scholar" answer (the brain searches, reads and searches again before it writes) is on
// trial: admins get it when they pick "By scholar", everyone else keeps the current one. The brain calls
// it "agent"; the page shows and saves both as "moments". To end the trial, drop this file and its uses.
export function trialStyle(style: string | undefined, admin: boolean): string | undefined {
  if (admin) return style === "moments" ? "agent" : style;
  return style === "agent" ? "moments" : style;
}
