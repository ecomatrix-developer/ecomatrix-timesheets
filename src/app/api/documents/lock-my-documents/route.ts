import { NextResponse } from "next/server";
import { getSession, lockMyDocuments } from "@/lib/session";

/**
 * Abeer, 2026-12-01: hit via navigator.sendBeacon on the "pagehide" event
 * (MyDocumentsClient.tsx) — a real tab close/hard refresh/URL navigation
 * can tear the page down before an in-flight Server Action call from a
 * useEffect cleanup reliably finishes; sendBeacon is built specifically
 * to survive that, but it can only POST to a plain URL, not call a
 * Server Action directly, hence this tiny route handler.
 */
export async function POST() {
  const session = await getSession();
  if (session) {
    await lockMyDocuments();
  }
  return NextResponse.json({ ok: true });
}
