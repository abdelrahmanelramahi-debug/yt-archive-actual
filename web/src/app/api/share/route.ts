import { NextRequest, NextResponse } from "next/server";
import { shareAnswer, sharedId, unshareAnswer, verifyIdToken } from "../../../lib/firebase-admin";

// A saved answer's public link (/s/<id>): made only when its owner asks (POST), gone when they say so (DELETE).
// The page it opens is a copy of the question and answer, with nothing about who asked.
async function owned(req: NextRequest) {
  const auth = await verifyIdToken(req.headers.get("authorization"));
  const { id } = (await req.json().catch(() => ({}))) as { id?: unknown };
  return auth && !auth.anon && typeof id === "string" ? { uid: auth.uid, id } : null;
}

export async function POST(req: NextRequest) {
  const mine = await owned(req);
  if (!mine) return NextResponse.json({ error: "Sign in to share an answer." }, { status: 401 });
  try {
    if (!(await shareAnswer(mine.uid, mine.id))) return NextResponse.json({ error: "There is no such answer." }, { status: 404 });
    return NextResponse.json({ path: `/s/${sharedId(mine.uid, mine.id)}` });
  } catch {
    return NextResponse.json({ error: "Could not make the link." }, { status: 503 });
  }
}

export async function DELETE(req: NextRequest) {
  const mine = await owned(req);
  if (!mine) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    await unshareAnswer(mine.uid, mine.id);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not stop sharing." }, { status: 503 });
  }
}
