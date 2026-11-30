import { redirect } from "next/navigation";
import { getSession, isMyDocumentsUnlocked } from "@/lib/session";
import { getDocumentsForEmployee, getDocumentFoldersForEmployee } from "@/lib/data";
import PageTransition from "@/components/PageTransition";
import MyDocumentsClient from "./MyDocumentsClient";
import MyDocumentsPasswordGate from "./MyDocumentsPasswordGate";
import type { EmployeeDocument, DocumentFolder } from "@/lib/types";

export const dynamic = "force-dynamic";

// Every authenticated user gets this page, scoped to their own documents
// only — the server query itself filters by session.userId, never a
// client-supplied id, so there's no way to request someone else's.
export default async function MyDocumentsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // Abeer, 2026-11-30: "it should ask for the user's login password before
  // letting it in" — re-entry gate on top of the normal session (see
  // isMyDocumentsUnlocked in session.ts). Checked BEFORE fetching any
  // document data, so nothing is sent to the browser while locked.
  if (!(await isMyDocumentsUnlocked(session.userId))) {
    return (
      <PageTransition>
        <MyDocumentsPasswordGate />
      </PageTransition>
    );
  }

  // This page is reachable by every current user, not gated behind a
  // not-yet-granted role the way /manage_roles is — so unlike that page,
  // this one must not 500 for everyone if supabase_patch_8_documents.sql
  // hasn't been run yet. Treat a missing table as "no documents." Checked
  // live: PostgREST reports this as its own PGRST205 ("table not found in
  // schema cache"), not the raw Postgres 42P01 — it resolves the table
  // before the query ever reaches Postgres.
  let documents: EmployeeDocument[] = [];
  let folders: DocumentFolder[] = [];
  try {
    [documents, folders] = await Promise.all([
      getDocumentsForEmployee(session.userId),
      getDocumentFoldersForEmployee(session.userId),
    ]);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "PGRST205") throw err;
  }

  return (
    <PageTransition>
      <MyDocumentsClient documents={documents} folders={folders} />
    </PageTransition>
  );
}
