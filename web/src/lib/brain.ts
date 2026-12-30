// Calls to the search server, and telling "it's restarting for an update" apart from
// "it answered, but something went wrong".
const BRAIN_URL = process.env.BRAIN_URL || "http://127.0.0.1:8000";
const BRAIN_KEY = process.env.BRAIN_KEY || "";

class BrainError extends Error {
  constructor(public why: number | "timeout" | "unreachable") {
    super(`search server: ${why}`);
  }
}

/* One request to the search server, with the key it asks for. */
export const brainFetch = (path: string, init: RequestInit = {}): Promise<Response> =>
  fetch(`${BRAIN_URL}${path}`, { ...init, headers: { ...init.headers, ...(BRAIN_KEY ? { "X-Brain-Key": BRAIN_KEY } : {}) } });

export async function askBrain<T>(path: string, wait: number, init: RequestInit = {}): Promise<T> {
  let r: Response;
  try {
    r = await brainFetch(path, { ...init, cache: "no-store", signal: AbortSignal.timeout(wait) });
    if (r.ok) return (await r.json()) as T;
  } catch (e) {
    throw new BrainError((e as Error)?.name === "TimeoutError" ? "timeout" : "unreachable");
  }
  throw new BrainError(r.status);
}

// While it restarts nothing answers, Railway answers for it (404, 502, 503, 504), or it says 503 itself.
export async function isUpdating(e: unknown): Promise<boolean> {
  if (!(e instanceof BrainError)) return false;
  if (e.why !== "timeout") return e.why === "unreachable" || [404, 502, 503, 504].includes(e.why);
  try {
    return !(await askBrain<{ ready?: boolean }>("/health", 4000)).ready; // slow, or not there?
  } catch {
    return true;
  }
}
