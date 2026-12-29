import { NextRequest, NextResponse } from "next/server";
import { FAVOURITES_MAX, setFavourites, verifyIdToken } from "../../../lib/firebase-admin";

// Save the scholars this account starred. The page reads them with the picker's list (/api/channels), and
// the ask routes and the connector read them from the account themselves.
export async function PUT(req: NextRequest) {
  const auth = await verifyIdToken(req.headers.get("authorization"));
  if (!auth) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { favourites?: unknown } | null;
  if (!Array.isArray(body?.favourites)) return NextResponse.json({ error: "Nothing to save." }, { status: 400 });
  const ids = body.favourites.filter((x): x is string => typeof x === "string" && /^[\w-]{1,80}$/.test(x));
  const favourites = [...new Set(ids)].slice(0, FAVOURITES_MAX);
  try {
    await setFavourites(auth.uid, favourites);
  } catch {
    return NextResponse.json({ error: "Couldn't save that just now." }, { status: 503 });
  }
  return NextResponse.json({ favourites });
}
