import { redirect, notFound } from "next/navigation";
import { getSession } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getDateInfoForMonth, todayYearMonth } from "@/lib/dateUtils";
import { mergeGridEntryCell } from "@/lib/timesheetMath";
import { CATEGORIES_FOR_GRID } from "@/lib/constants";
import type { Project, TimesheetEntry } from "@/lib/types";
import PageTransition from "@/components/PageTransition";
import TimesheetGrid, { type GridEntryValue } from "@/components/TimesheetGrid";

export const dynamic = "force-dynamic";

// This route replaces v1's /admin/timesheet_view/<username>, which raised a
// NameError on every request (app.py:1938 referenced `dates_in_month`, a
// name that was never defined in that function — the local variable was
// actually named `dates`). Here the date list is computed once, correctly,
// via getDateInfoForMonth, with no such bug possible.
export default async function AdminTimesheetViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>;
  searchParams: Promise<{ month?: string; year?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "admin") redirect("/login");

  const { username: rawUsername } = await params;
  const resolvedSearchParams = await searchParams;
  const username = decodeURIComponent(rawUsername);

  // allProjects doesn't depend on which employee this is, so fetch it
  // alongside the employee lookup instead of after.
  const [{ data: employee, error: userErr }, { data: allProjects, error: projErr }] = await Promise.all([
    supabaseAdmin.from("users").select("id, name, username").eq("username", username).maybeSingle(),
    supabaseAdmin.from("projects").select("*").order("name"),
  ]);
  if (userErr) throw userErr;
  if (projErr) throw projErr;
  if (!employee) notFound();

  const { year: defYear, month: defMonth } = todayYearMonth();
  const year = parseInt(resolvedSearchParams.year ?? "", 10) || defYear;
  const month = parseInt(resolvedSearchParams.month ?? "", 10) || defMonth;

  const dateInfo = getDateInfoForMonth(year, month);
  const firstDate = dateInfo[0].date;
  const lastDate = dateInfo[dateInfo.length - 1].date;

  const [{ data: entries, error: entErr }, { data: submitted, error: subErr }] = await Promise.all([
    supabaseAdmin
      .from("timesheet_entries")
      .select("*")
      .eq("employee_id", employee.id)
      .gte("entry_date", firstDate)
      .lte("entry_date", lastDate),
    supabaseAdmin
      .from("submitted_days")
      .select("entry_date, total_hours")
      .eq("employee_id", employee.id)
      .gte("entry_date", firstDate)
      .lte("entry_date", lastDate),
  ]);
  if (entErr) throw entErr;
  if (subErr) throw subErr;

  // Abeer, 2026-11-29: "only those cells and all should be visible which
  // are submitted by users" — same fix as /reports: this read the same
  // live timesheet_entries table the employee's own grid writes to on
  // every keystroke, with no gate on submission status at all, so an
  // unsubmitted draft value showed up here identically to a submitted one.
  const submittedDatesSet = new Set((submitted ?? []).map((s) => s.entry_date));
  const entriesByDate: Record<string, Record<string, GridEntryValue>> = {};
  const projectIdsWithEntries = new Set<string>();
  for (const e of (entries ?? []) as TimesheetEntry[]) {
    if (!submittedDatesSet.has(e.entry_date)) continue;
    const rowKey = e.project_id ? `p:${e.project_id}` : `c:${e.category}`;
    entriesByDate[e.entry_date] ??= {};
    const hours = Number(e.hours ?? 0);
    entriesByDate[e.entry_date][rowKey] = mergeGridEntryCell(entriesByDate[e.entry_date][rowKey], hours, e.comment ?? "");
    if (e.project_id) projectIdsWithEntries.add(e.project_id);
  }

  const projectsWithEntries = ((allProjects ?? []) as Project[]).filter((p) =>
    projectIdsWithEntries.has(p.id)
  );
  const submittedDates = [...submittedDatesSet];

  return (
    <PageTransition>
      <TimesheetGrid
        key={`${year}-${month}`}
        projects={projectsWithEntries}
        categories={[...CATEGORIES_FOR_GRID]}
        dateInfo={dateInfo}
        entriesByDate={entriesByDate}
        submittedDates={submittedDates}
        year={year}
        month={month}
        readOnly
        employeeLabel={employee.name}
      />
    </PageTransition>
  );
}
