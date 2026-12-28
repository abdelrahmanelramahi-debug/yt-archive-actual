import { NextRequest, NextResponse } from "next/server";
import { listHistory, verifyIdToken } from "../../../lib/firebase-admin";

// The headings of the account's last 300 questions, for the sidebar's search and its older questions. The
// page itself follows only the newest 40, which it holds whole.
export async function GET(req: NextRequest) {
  const auth = await verifyIdToken(req.headers.get("authorization"));
  if (!auth) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    return NextResponse.json({ items: await listHistory(auth.uid, 300) });
  } catch {
    return NextResponse.json({ error: "Could not load your history." }, { status: 503 });
  }
}
