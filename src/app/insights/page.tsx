import { redirect } from "next/navigation";
import { unstable_cache } from "next/cache";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getAllProjects, getAllProjectScopes, getInsightsEligibleEmployees } from "@/lib/data";
import PageTransition from "@/components/PageTransition";
import InsightsClient from "./InsightsClient";
import type { Project, ProjectScope } from "@/lib/types";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 1000;

/**
 * Fetches every timesheet_entries row (not date-scoped) in one parallel
 * batch of range() queries — PostgREST caps a single select at 1000 rows,
 * so a plain .select() here would silently truncate the real data. The
 * table is small at this company's scale (a few thousand rows), so
 * shipping the full history to the client and letting every chart filter
 * it in memory is both simpler and far more responsive than a server round
 * trip per filter tweak — it's what lets each chart card below carry its
 * own independent date-range override with zero network cost.
 */
async function getAllTimesheetEntriesForInsights() {
  const { count, error: countErr } = await supabaseAdmin
    .from("timesheet_entries")
    .select("*", { count: "exact", head: true });
  if (countErr) throw countErr;

  const total = count ?? 0;
  const batches = Math.max(1, Math.ceil(total / BATCH_SIZE));
  // .order("id") is required, not cosmetic: Postgres gives no row-order
  // guarantee across separate .range() calls without an explicit order, so
  // two batches of the same query can skip or duplicate rows at the
  // boundary once the table exceeds BATCH_SIZE rows (confirmed live — see
  // the identical fix in src/lib/ai/dataTools.ts).
  const results = await Promise.all(
    Array.from({ length: batches }, (_, i) =>
      supabaseAdmin
        .from("timesheet_entries")
        .select("project_id, category, employee_id, hours, comment, entry_date")
        .order("id")
        .range(i * BATCH_SIZE, i * BATCH_SIZE + BATCH_SIZE - 1)
    )
  );

  const entries: {
    project_id: string | null;
    category: string | null;
    employee_id: string;
    hours: number;
    comment: string | null;
    entry_date: string;
  }[] = [];
  for (const r of results) {
    if (r.error) throw r.error;
    entries.push(...(r.data ?? []));
  }
  return entries;
}

/**
 * Abeer, 2026-11-29: "make sure all the superadmin and admin and other
 * roles dashboards metrics are also calculated properly" — same fix
 * already applied to /reports, /admin/timesheet_view, and the main
 * Dashboard: every chart here was reading timesheet_entries directly,
 * with no gate on submission status, so an unsubmitted draft value
 * counted identically to a genuinely submitted one. Batched the same way
 * as getAllTimesheetEntriesForInsights above, since submitted_days can
 * also exceed PostgREST's 1000-row cap at scale.
 */
async function getAllSubmittedDaysForInsights(): Promise<Set<string>> {
  const { count, error: countErr } = await supabaseAdmin
    .from("submitted_days")
    .select("*", { count: "exact", head: true });
  if (countErr) throw countErr;

  const total = count ?? 0;
  const batches = Math.max(1, Math.ceil(total / BATCH_SIZE));
  const results = await Promise.all(
    Array.from({ length: batches }, (_, i) =>
      supabaseAdmin
        .from("submitted_days")
        .select("employee_id, entry_date")
        .order("id")
        .range(i * BATCH_SIZE, i * BATCH_SIZE + BATCH_SIZE - 1)
    )
  );

  const keys = new Set<string>();
  for (const r of results) {
    if (r.error) throw r.error;
    for (const row of r.data ?? []) keys.add(`${row.employee_id}|${row.entry_date}`);
  }
  return keys;
}

/**
 * All project_scope_links across every project (not paginated — Insights
 * loads every project up front) keyed by project id, mirroring the
 * Projects page's own scopeNamesByProject lookup. Swallows a missing-table
 * error the same way that page does, so this still works untouched before
 * supabase_patch_9 has run.
 */
async function getAllProjectScopeNames(): Promise<Record<string, string[]>> {
  const scopeNamesByProject: Record<string, string[]> = {};
  try {
    const { data: links, error } = await supabaseAdmin
      .from("project_scope_links")
      .select("project_id, project_scopes(name)");
    if (error) throw error;
    for (const l of (links ?? []) as unknown as {
      project_id: string;
      project_scopes: { name: string } | { name: string }[] | null;
    }[]) {
      const embedded = l.project_scopes;
      const name = Array.isArray(embedded) ? embedded[0]?.name : embedded?.name;
      if (!name) continue;
      (scopeNamesByProject[l.project_id] ??= []).push(name);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "PGRST205") throw err;
  }
  return scopeNamesByProject;
}

// Abeer, 2026-11-23: "add proper caching to these pages ... Insights ...
// only leave reports, timesheets as without caching." getAllProjects()
// stays UNCACHED (Reports and the AI assistant's tools both depend on it
// staying live) — this wraps the RESULT of calling it, specific to this
// page, so Insights gets its own 60s-fresh cached snapshot without
// touching what that shared function returns anywhere else. No params, so
// there's exactly one cache entry.
const getInsightsDataUncached = async (): Promise<{
  projects: Project[];
  entries: Awaited<ReturnType<typeof getAllTimesheetEntriesForInsights>>;
  employees: { id: string; name: string }[];
  scopes: ProjectScope[];
  scopeNamesByProject: Record<string, string[]>;
}> => {
  const [projects, users, rawEntries, submittedKeys, scopes, scopeNamesByProject] = await Promise.all([
    getAllProjects(),
    getInsightsEligibleEmployees(),
    getAllTimesheetEntriesForInsights(),
    getAllSubmittedDaysForInsights(),
    getAllProjectScopes(),
    getAllProjectScopeNames(),
  ]);
  const entries = rawEntries.filter((e) => submittedKeys.has(`${e.employee_id}|${e.entry_date}`));
  const employees = users.map((u) => ({ id: u.id, name: u.name }));
  return { projects, entries, employees, scopes, scopeNamesByProject };
};
const getInsightsData = unstable_cache(getInsightsDataUncached, ["insights-data"], {
  revalidate: 60,
  tags: ["insights"],
});

export default async function InsightsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isSuperAdminOnly(session)) redirect("/login");

  const { projects, entries, employees, scopes, scopeNamesByProject } = await getInsightsData();

  return (
    <PageTransition>
      <InsightsClient
        entries={entries}
        projects={projects}
        employees={employees}
        scopes={scopes}
        scopeNamesByProject={scopeNamesByProject}
      />
    </PageTransition>
  );
}
