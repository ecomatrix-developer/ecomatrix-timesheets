import { redirect } from "next/navigation";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getAllUsers, getAllProjects, toProjectMap } from "@/lib/data";
import { getDateInfoForMonth, todayYearMonth } from "@/lib/dateUtils";
import { computeDailyOvertime, computePtoTotal, mergeGridEntryCell } from "@/lib/timesheetMath";
import { categoryDisplayLabel, PAGE_SIZE, SPECIAL_VACATION_BANKING_CATEGORY } from "@/lib/constants";
import type { Project, TimesheetEntry } from "@/lib/types";
import PageTransition from "@/components/PageTransition";
import ReportsClient from "./ReportsClient";
import type { GridEntryValue } from "@/components/TimesheetGrid";

export const dynamic = "force-dynamic";

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{
    employee?: string;
    month?: string;
    year?: string;
    submissionsPage?: string;
    totalsPage?: string;
    psPage?: string;
    psStatus?: string | string[];
    psSearch?: string;
  }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isSuperAdminOnly(session)) redirect("/dashboard");

  const resolvedSearchParams = await searchParams;
  const { year: defaultYear, month: defaultMonth } = todayYearMonth();
  const year = parseInt(resolvedSearchParams.year ?? "", 10) || defaultYear;
  const month = parseInt(resolvedSearchParams.month ?? "", 10) || defaultMonth;
  const dateInfoForMonth = getDateInfoForMonth(year, month);
  const monthFirstDate = dateInfoForMonth[0].date;
  const monthLastDate = dateInfoForMonth[dateInfoForMonth.length - 1].date;
  const selectedUsername = resolvedSearchParams.employee ?? "";
  const submissionsPage = Math.max(1, parseInt(resolvedSearchParams.submissionsPage ?? "1", 10) || 1);
  const totalsPage = Math.max(1, parseInt(resolvedSearchParams.totalsPage ?? "1", 10) || 1);
  const psPage = Math.max(1, parseInt(resolvedSearchParams.psPage ?? "1", 10) || 1);

  // Project Summary status filter — defaults to "active" only when the
  // filter has never been touched (no `psStatus` key at all), same pattern
  // as the standalone Projects page.
  const psStatusParam = resolvedSearchParams.psStatus;
  const psStatusWasTouched = "psStatus" in resolvedSearchParams;
  const psSelectedStatuses = Array.isArray(psStatusParam)
    ? psStatusParam
    : psStatusParam
    ? [psStatusParam]
    : psStatusWasTouched
    ? []
    : ["active"];
  const psSearch = (resolvedSearchParams.psSearch ?? "").trim().toLowerCase();

  const [users, projects] = await Promise.all([getAllUsers(), getAllProjects()]);
  // Abeer, 2026-11-27: "its not showing the admins and superadmins
  // sheets" — the old `role === "employee"` filter used the legacy
  // binary role column, which a DB trigger syncs to "admin" for every
  // Admin AND Super Admin account (see types.ts's Role comment), so both
  // tiers silently vanished from this picker even though they submit
  // timesheets through the exact same /timesheet page as anyone else.
  // Every account can appear here now; there's nothing left on `role` to
  // usefully filter by.
  const employees = users;
  const projectMap = toProjectMap(projects);

  let selectedEmployee = null as null | (typeof users)[number];
  if (selectedUsername) {
    selectedEmployee = users.find((u) => u.username === selectedUsername) ?? null;
  }

  // Submission Log, Project Totals, and the Project Summary accordion only
  // make sense once an employee is selected (the UI hides these sections
  // entirely until then) — skip their queries otherwise.
  const userById = new Map(users.map((u) => [u.id, u]));
  let submissions: { employeeName: string; date: string; totalHours: number; submittedAt: string }[] = [];
  let submissionsTotal = 0;
  let submissionsTotalPages = 1;
  let safeSubmissionsPage = 1;
  let projectTotals: { label: string; hours: number }[] = [];
  let totalsTotalPages = 1;
  let safeTotalsPage = 1;
  let allProjectTotalsLength = 0;
  const projectTotalsById: Record<string, number> = {};

  // Detailed grid + PTO/overtime summary for selected employee
  let gridData = null;

  if (selectedEmployee) {
    // Submission log for the selected employee — paginated server-side so
    // only PAGE_SIZE rows are ever fetched for the page shown.
    function submissionsBaseQuery() {
      return supabaseAdmin
        .from("submitted_days")
        .select("employee_id, entry_date, total_hours, submitted_at", { count: "exact" })
        .eq("employee_id", selectedEmployee!.id)
        .gte("entry_date", monthFirstDate)
        .lte("entry_date", monthLastDate);
    }

    const dateInfo = dateInfoForMonth;
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;

    // These four don't depend on each other — issue them together instead
    // of one after another. Note: `allEntries`/`entries` used to be two
    // separate queries for the exact same table/employee/date-range (just
    // different column lists) — now fetched once and reused for both the
    // project-totals aggregation below and the grid data further down.
    //
    // Abeer, 2026-11-29: "only those cells and all should be visible which
    // are submitted by users... not like if they fill in hours just for
    // placeholder it will be visible there" — Reports reads the exact same
    // live timesheet_entries table the employee's own grid writes to on
    // every keystroke, so an unsubmitted draft value used to show up here
    // immediately, same as a submitted one. submittedDaysYear now covers
    // the whole year (not just the selected month) so both the month-
    // scoped grid/totals AND the year-scoped Special Vacation figures
    // below can each be filtered down to genuinely submitted days only.
    const [
      { count: submissionsCount, error: subCountErr },
      { data: monthEntries, error: entriesErr },
      { data: submittedDaysYear, error: sdErr },
      { data: yearEntries, error: yearErr },
    ] = await Promise.all([
      submissionsBaseQuery(),
      supabaseAdmin
        .from("timesheet_entries")
        .select("*")
        .eq("employee_id", selectedEmployee.id)
        .gte("entry_date", monthFirstDate)
        .lte("entry_date", monthLastDate),
      supabaseAdmin
        .from("submitted_days")
        .select("entry_date, total_hours")
        .eq("employee_id", selectedEmployee.id)
        .gte("entry_date", yearStart)
        .lte("entry_date", yearEnd),
      supabaseAdmin
        .from("timesheet_entries")
        .select("category, hours, entry_date")
        .eq("employee_id", selectedEmployee.id)
        .gte("entry_date", yearStart)
        .lte("entry_date", yearEnd)
        .in("category", ["Special Vacation", "Special Vacation Banking"]),
    ]);
    if (subCountErr) throw subCountErr;
    if (entriesErr) throw entriesErr;
    if (sdErr) throw sdErr;
    if (yearErr) throw yearErr;

    const submittedDatesYear = new Set((submittedDaysYear ?? []).map((s) => s.entry_date));
    const submittedDays = (submittedDaysYear ?? []).filter(
      (s) => s.entry_date >= monthFirstDate && s.entry_date <= monthLastDate
    );
    // Only a day the employee has actually submitted (locked) counts as
    // real, reportable hours — a value still sitting unsubmitted in the
    // live grid is a draft, not a report-worthy fact yet.
    const allEntries = ((monthEntries as TimesheetEntry[] | null) ?? []).filter((e) =>
      submittedDatesYear.has(e.entry_date)
    );

    submissionsTotal = submissionsCount ?? 0;
    submissionsTotalPages = Math.max(1, Math.ceil(submissionsTotal / PAGE_SIZE));
    safeSubmissionsPage = Math.min(submissionsPage, submissionsTotalPages);
    const subFrom = (safeSubmissionsPage - 1) * PAGE_SIZE;
    const subTo = subFrom + PAGE_SIZE - 1;

    const { data: submissionLog, error: subLogErr } = await submissionsBaseQuery()
      .order("submitted_at", { ascending: false })
      .range(subFrom, subTo);
    if (subLogErr) throw subLogErr;

    submissions = (submissionLog ?? []).map((s) => ({
      employeeName: userById.get(s.employee_id)?.name ?? s.employee_id,
      date: s.entry_date,
      totalHours: Number(s.total_hours),
      submittedAt: s.submitted_at,
    }));

    // Aggregate project totals for the selected employee, scoped to the
    // selected date range. This also feeds the Project Summary accordion's
    // per-project hours badge below.

    // Note: this still needs every matching timesheet_entries row to
    // compute the per-project sums in memory (Supabase's JS client has no
    // GROUP BY), but the RENDERED list below is paginated server-side so
    // the browser never has to mount more than PAGE_SIZE rows either.
    const allProjectTotals: { label: string; hours: number }[] = [];
    const totalsMap = new Map<string, number>();
    for (const e of allEntries ?? []) {
      const key = e.project_id ? `p:${e.project_id}` : `c:${e.category}`;
      totalsMap.set(key, (totalsMap.get(key) ?? 0) + Number(e.hours ?? 0));
    }
    for (const [key, hours] of totalsMap.entries()) {
      // Abeer, 2026-11-22: "projects ka calculator 0 wale hatana hai" — a
      // comment-only or zero-hour entry shouldn't show up as a 0.00h row.
      if (hours <= 0) continue;
      if (key.startsWith("p:")) {
        const p = projectMap[key.slice(2)];
        allProjectTotals.push({ label: p ? `${p.client_name} — ${p.name}` : "Unknown project", hours });
      } else {
        allProjectTotals.push({ label: categoryDisplayLabel(key.slice(2)), hours });
      }
    }
    allProjectTotals.sort((a, b) => b.hours - a.hours);
    allProjectTotalsLength = allProjectTotals.length;

    totalsTotalPages = Math.max(1, Math.ceil(allProjectTotals.length / PAGE_SIZE));
    safeTotalsPage = Math.min(totalsPage, totalsTotalPages);
    const totalsFrom = (safeTotalsPage - 1) * PAGE_SIZE;
    projectTotals = allProjectTotals.slice(totalsFrom, totalsFrom + PAGE_SIZE);

    // Project-id-keyed totals for the "Project Summary" accordion's inline
    // hours badge (separate from the label-keyed list above).
    for (const e of allEntries ?? []) {
      if (!e.project_id) continue;
      projectTotalsById[e.project_id] = (projectTotalsById[e.project_id] ?? 0) + Number(e.hours ?? 0);
    }

    // Detailed grid + PTO/overtime summary — reuses the same `allEntries`
    // fetched above instead of re-querying the identical table/employee/
    // date-range a second time just for a different column list.
    const entriesByDate: Record<string, Record<string, GridEntryValue>> = {};
    const projectIdsWithEntries = new Set<string>();
    const byCategoryTotals: Record<string, number> = {};

    for (const e of allEntries ?? []) {
      const rowKey = e.project_id ? `p:${e.project_id}` : `c:${e.category}`;
      entriesByDate[e.entry_date] ??= {};
      const hours = Number(e.hours ?? 0);
      entriesByDate[e.entry_date][rowKey] = mergeGridEntryCell(entriesByDate[e.entry_date][rowKey], hours, e.comment ?? "");
      if (e.project_id) projectIdsWithEntries.add(e.project_id);
      if (e.category) byCategoryTotals[e.category] = (byCategoryTotals[e.category] ?? 0) + hours;
    }

    const ptoSummary = computePtoTotal(byCategoryTotals);
    // Mirrors v1's /reports vacation_summary: month-scoped, same range as
    // PTO above (NOT the year-wide figure — that's special vacation only).
    const vacationSummary = byCategoryTotals["Annual/Earned Leave"] ?? 0;

    // Abeer, 2026-12-02: Special Vacation Banking's own cell keeps its
    // real -4/-7.75 value in entriesByDate, but it's excluded from the
    // day total here — netting it in would cancel out genuine project
    // hours logged the same day and wrongly zero out real overtime.
    const bankingRowKey = `c:${SPECIAL_VACATION_BANKING_CATEGORY}`;
    let overtimeSummary = 0;
    for (const d of dateInfo) {
      const dayTotal = Object.entries(entriesByDate[d.date] ?? {})
        .filter(([key]) => key !== bankingRowKey)
        .reduce((s, [, v]) => s + v.hours, 0);
      overtimeSummary += computeDailyOvertime(d.date, dayTotal);
    }

    const submittedMap = new Map((submittedDays ?? []).map((s) => [s.entry_date, Number(s.total_hours)]));
    const monthlyTotal = [...submittedMap.values()].reduce((a, b) => a + b, 0);

    let specialVacationYear = 0;
    let specialVacationBankedYear = 0;
    for (const e of yearEntries ?? []) {
      if (!submittedDatesYear.has(e.entry_date)) continue;
      const hours = Number(e.hours ?? 0);
      if (e.category === "Special Vacation") specialVacationYear += hours;
      else if (e.category === "Special Vacation Banking") specialVacationBankedYear += hours;
    }

    gridData = {
      dateInfo,
      entriesByDate,
      submittedDates: [...submittedMap.keys()],
      monthlyTotal,
      ptoSummary,
      vacationSummary,
      specialVacationYear,
      specialVacationBankedYear,
      overtimeSummary,
      projectsWithEntries: projects.filter((p: Project) => projectIdsWithEntries.has(p.id)),
    };
  }

  // Mirrors v1's "Project Summary" accordion exactly: v1's equivalent list
  // (`projects_with_hours`) is explicitly built as `[p for p in all_projects
  // if project_totals.get(p['id'], 0) > 0]` — i.e. ONLY projects the
  // selected employee actually has hours > 0 on (for the selected month,
  // same scope as projectTotalsById above), never every project in the
  // database. Filterable by status (defaults to "active" projects only)
  // and a free-text search across name/number/client, same as v1's
  // ps_page pagination.
  const psFilteredProjects = projects.filter((p) => {
    if ((projectTotalsById[p.id] ?? 0) <= 0) return false;
    if (psSelectedStatuses.length > 0 && !psSelectedStatuses.includes(p.status)) return false;
    if (psSearch) {
      const haystack = `${p.name} ${p.project_number ?? ""} ${p.client_name}`.toLowerCase();
      if (!haystack.includes(psSearch)) return false;
    }
    return true;
  });
  const psTotalPages = Math.max(1, Math.ceil(psFilteredProjects.length / PAGE_SIZE));
  const safePsPage = Math.min(psPage, psTotalPages);
  const psFrom = (safePsPage - 1) * PAGE_SIZE;
  const paginatedProjects = [...psFilteredProjects]
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(psFrom, psFrom + PAGE_SIZE);

  return (
    <PageTransition>
      <ReportsClient
        employees={employees}
        selectedUsername={selectedUsername}
        year={year}
        month={month}
        submissions={submissions}
        submissionsPage={safeSubmissionsPage}
        submissionsTotalPages={submissionsTotalPages}
        submissionsTotal={submissionsTotal}
        projectTotals={projectTotals}
        totalsPage={safeTotalsPage}
        totalsTotalPages={totalsTotalPages}
        totalsTotal={allProjectTotalsLength}
        paginatedProjects={paginatedProjects}
        projectTotalsById={projectTotalsById}
        psPage={safePsPage}
        psTotalPages={psTotalPages}
        psTotal={psFilteredProjects.length}
        psSelectedStatuses={psSelectedStatuses}
        psSearch={resolvedSearchParams.psSearch ?? ""}
        gridData={gridData}
      />
    </PageTransition>
  );
}
