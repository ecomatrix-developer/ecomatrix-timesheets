import { redirect } from "next/navigation";
import { getSession, isAccountant } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getAllUsers, getDocumentCountsByEmployee, getTotalDocumentFolderCount, getAllLeaveRequests } from "@/lib/data";
import PageTransition from "@/components/PageTransition";
import AccountantDashboardClient from "./AccountantDashboardClient";
import DashboardStats from "./DashboardStats";
import DashboardProjectsTable from "./DashboardProjectsTable";
import DashboardOverview from "./DashboardOverview";
import EmployeeOverview, { type EmployeeDayStatus, type EmployeeProjectHours } from "./EmployeeOverview";
import DateRangePicker from "@/components/DateRangePicker";
import { getDateBuckets, getDateStrings, resolveDateRange } from "@/lib/dateRange";
import { getDateInfoBetween } from "@/lib/dateUtils";
import { PAGE_SIZE, SPECIAL_VACATION_BANKING_CATEGORY } from "@/lib/constants";
import { computeDailyOvertime, computeDailyRegular, computePtoTotal } from "@/lib/timesheetMath";
import { isWhollyHalfDayRow } from "@/lib/leavePolicy";
import { filterSelectableProjects } from "@/lib/projectVisibility";
import type { Project } from "@/lib/types";

/**
 * Personal "This Month" + recent-activity + project-breakdown data for an
 * employee's own dashboard — scoped entirely to session.userId, unlike the
 * admin overview above which is org-wide. Computed from scratch each
 * request (page is already force-dynamic).
 */
async function buildEmployeeOverviewData(userId: string, from: string, to: string) {
  const [{ data: periodEntries, error: periodErr }, { data: periodSubmitted, error: submittedErr }] = await Promise.all([
    supabaseAdmin
      .from("timesheet_entries")
      .select("entry_date, hours, project_id, category")
      .eq("employee_id", userId)
      .gte("entry_date", from)
      .lte("entry_date", to),
    supabaseAdmin
      .from("submitted_days")
      .select("entry_date")
      .eq("employee_id", userId)
      .gte("entry_date", from)
      .lte("entry_date", to),
  ]);
  if (periodErr) throw periodErr;
  if (submittedErr) throw submittedErr;

  // Daily totals -> capped regular/overtime split, same rule as /timesheet.
  // Abeer, 2026-12-02: Special Vacation Banking's own category total below
  // still tracks its real -4/-7.75 value, but it's excluded from
  // dailyTotals — netting it in would cancel out genuine project hours
  // logged the same day and wrongly zero out real overtime.
  const dailyTotals = new Map<string, number>();
  const categoryTotals: Record<string, number> = {};
  const projectHoursMap = new Map<string, number>();
  for (const e of periodEntries ?? []) {
    const hours = Number(e.hours ?? 0);
    if (e.category !== SPECIAL_VACATION_BANKING_CATEGORY) {
      dailyTotals.set(e.entry_date, (dailyTotals.get(e.entry_date) ?? 0) + hours);
    }
    if (e.project_id) {
      projectHoursMap.set(e.project_id, (projectHoursMap.get(e.project_id) ?? 0) + hours);
    } else if (e.category) {
      categoryTotals[e.category] = (categoryTotals[e.category] ?? 0) + hours;
    }
  }

  let periodRegularHours = 0;
  let periodOvertimeHours = 0;
  for (const [date, total] of dailyTotals) {
    periodRegularHours += computeDailyRegular(date, total);
    periodOvertimeHours += computeDailyOvertime(date, total);
  }
  const periodPtoHours = computePtoTotal(categoryTotals);

  let projectHours: EmployeeProjectHours[] = [];
  if (projectHoursMap.size > 0) {
    const { data: projects, error: projErr } = await supabaseAdmin
      .from("projects")
      .select("id, name")
      .in("id", [...projectHoursMap.keys()]);
    if (projErr) throw projErr;
    const nameById = new Map((projects ?? []).map((p) => [p.id, p.name]));
    projectHours = [...projectHoursMap.entries()]
      .map(([id, hours]) => ({ name: nameById.get(id) ?? "Unknown project", hours }))
      .sort((a, b) => b.hours - a.hours);
  }

  const recentHoursByDate = new Map<string, number>();
  for (const [date, hours] of dailyTotals) {
    recentHoursByDate.set(date, hours);
  }
  const submittedSet = new Set((periodSubmitted ?? []).map((s) => s.entry_date));

  const recentDays: EmployeeDayStatus[] = getDateStrings(from, to).map((date) => {
    const d = new Date(date + "T00:00:00Z");
    const dayLabel = `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
    return {
      date,
      dayLabel,
      hours: recentHoursByDate.get(date) ?? 0,
      submitted: submittedSet.has(date),
    };
  });

  return {
    periodLabel: `${from} to ${to}`,
    periodRegularHours,
    periodOvertimeHours,
    periodPtoHours,
    recentDays,
    projectHours,
  };
}

/**
 * All the data the admin-only "Hours & Compliance" / "Project Portfolio"
 * dashboard sections need, computed from scratch each request (this page
 * is already `force-dynamic`). Kept deliberately separate from the
 * existing project stat tiles/table above, which every role can see.
 */
async function buildDashboardOverviewData(from: string, to: string) {
  // Period billable/non-billable trend, daily for short ranges and weekly for longer ranges.
  const dateBuckets = getDateBuckets(from, to);
  const weekdayDates = getDateInfoBetween(from, to)
    .filter((date) => date.weekday < 5)
    .map((date) => date.date);

  // None of these four queries depend on each other — fetch them all at
  // once instead of one-after-another (was 4 sequential round trips).
  const [users, entriesRes, submittedRes, projectsRes] = await Promise.all([
    getAllUsers(),
    supabaseAdmin
      .from("timesheet_entries")
      .select("entry_date, hours, project_id, employee_id, category")
      .gte("entry_date", from)
      .lte("entry_date", to),
    supabaseAdmin.from("submitted_days").select("employee_id, entry_date").gte("entry_date", from).lte("entry_date", to),
    supabaseAdmin.from("projects").select("id, name, status, project_type"),
  ]);
  // Abeer, 2026-11-29: "include admins and superadmins there we need
  // them" — compliance now tracks every account, not just the legacy
  // non-admin-tier "employee" role bucket.
  const employees = users;
  const userById = new Map(users.map((u) => [u.id, u]));

  const { data: rawEntries, error: entriesErr } = entriesRes;
  if (entriesErr) throw entriesErr;
  const { data: submittedDocsForFilter, error: subErrForFilter } = submittedRes;
  if (subErrForFilter) throw subErrForFilter;

  // Abeer, 2026-11-29: "make sure all the superadmin and admin and other
  // roles dashboards metrics are also calculated properly" — this read
  // the same live timesheet_entries table an employee's own grid writes
  // to on every keystroke, with no gate on submission status, so an
  // unsubmitted draft value fed straight into the billable/non-billable
  // trend, the overtime flags, and the top-projects list immediately —
  // same bug already fixed for /reports and /admin/timesheet_view.
  const submittedKeys = new Set(
    (submittedDocsForFilter ?? []).map((s) => `${s.employee_id}|${s.entry_date}`)
  );
  const entries = (rawEntries ?? []).filter((e) => submittedKeys.has(`${e.employee_id}|${e.entry_date}`));

  const monthlyHours = dateBuckets.map((bucket) => {
    let billable = 0;
    let nonBillable = 0;
    for (const e of entries ?? []) {
      if (e.entry_date < bucket.from || e.entry_date > bucket.to) continue;
      const hours = Number(e.hours ?? 0);
      if (e.project_id) billable += hours;
      else nonBillable += hours;
    }
    return { label: bucket.label, billable: Math.round(billable * 100) / 100, nonBillable: Math.round(nonBillable * 100) / 100 };
  });

  const billableSplit = monthlyHours.reduce(
    (acc, m) => ({ billable: acc.billable + m.billable, nonBillable: acc.nonBillable + m.nonBillable }),
    { billable: 0, nonBillable: 0 }
  );

  // Calculate actual overtime over the selected range, then scale the flag
  // threshold by the number of weeks in that range.
  const empDailyHours = new Map<string, Map<string, number>>();
  for (const e of entries ?? []) {
    if (e.category === SPECIAL_VACATION_BANKING_CATEGORY) continue;
    if (!empDailyHours.has(e.employee_id)) empDailyHours.set(e.employee_id, new Map());
    const employeeDays = empDailyHours.get(e.employee_id)!;
    employeeDays.set(e.entry_date, (employeeDays.get(e.entry_date) ?? 0) + Number(e.hours ?? 0));
  }
  const overtimeThreshold = 5 * Math.ceil(getDateStrings(from, to).length / 7);
  const overtimeFlags = [...empDailyHours.entries()]
    .map(([id, dailyHours]) => ({
      id,
      hours: [...dailyHours.entries()].reduce(
        (sum, [date, total]) => sum + computeDailyOvertime(date, total),
        0
      ),
    }))
    .filter((employee) => employee.hours > overtimeThreshold)
    .map(({ id, hours }) => ({ name: userById.get(id)?.name ?? id, hours }))
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 8);

  const submittedDocs = submittedDocsForFilter;

  const submittedByEmployee = new Map<string, Set<string>>();
  for (const s of submittedDocs ?? []) {
    if (!submittedByEmployee.has(s.employee_id)) submittedByEmployee.set(s.employee_id, new Set());
    submittedByEmployee.get(s.employee_id)!.add(s.entry_date);
  }
  const compliance = employees
    .map((emp) => {
      const submitted = submittedByEmployee.get(emp.id) ?? new Set();
      const missing = weekdayDates.filter((d) => !submitted.has(d));
      return { name: emp.name, compliant: missing.length === 0, missingDays: missing.length };
    })
    .sort((a, b) => Number(a.compliant) - Number(b.compliant));

  // Top 5 projects by hours in the selected range.
  const { data: allProjects, error: projErr } = projectsRes;
  if (projErr) throw projErr;
  const projectMap = new Map((allProjects ?? []).map((p) => [p.id, p]));

  const projHours = new Map<string, number>();
  for (const e of entries ?? []) {
    if (!e.project_id) continue;
    projHours.set(e.project_id, (projHours.get(e.project_id) ?? 0) + Number(e.hours ?? 0));
  }
  const topProjects = [...projHours.entries()]
    .map(([id, hours]) => ({ name: projectMap.get(id)?.name ?? "Unknown project", hours }))
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 5);

  const statusCounts: Record<string, number> = {};
  const typeCountsMap: Record<string, number> = {};
  for (const p of allProjects ?? []) {
    statusCounts[p.status] = (statusCounts[p.status] ?? 0) + 1;
    typeCountsMap[p.project_type] = (typeCountsMap[p.project_type] ?? 0) + 1;
  }
  const typeCounts = Object.entries(typeCountsMap).map(([name, value]) => ({ name, value }));

  return { monthlyHours, billableSplit, statusCounts, typeCounts, compliance, topProjects, overtimeFlags, overtimeThreshold };
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    project_type?: string | string[];
    search_term?: string;
    page?: string;
    dateFrom?: string;
    dateTo?: string;
    datePreset?: string;
  }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  // Abeer, 2026-11-27: "for accountant this dashboard wont work, make
  // some other dashboard for accountant so that its relevant" — everything
  // below this (project portfolio, timesheet overview) is irrelevant to an
  // Accountant's job, which is entirely Documents + Leaves View. Branches
  // out before any of those project/timesheet queries even run.
  if (isAccountant(session)) {
    let totalEmployees = 0;
    let totalDocuments = 0;
    let totalFolders = 0;
    let onLeaveToday: { name: string; leaveType: string; half: boolean }[] = [];
    try {
      const [users, docCounts, folderCount, allRequests] = await Promise.all([
        getAllUsers(),
        getDocumentCountsByEmployee(),
        getTotalDocumentFolderCount(),
        getAllLeaveRequests(),
      ]);
      totalEmployees = users.length;
      totalDocuments = Object.values(docCounts).reduce((sum, n) => sum + n, 0);
      totalFolders = folderCount;
      const todayIso = new Date().toISOString().slice(0, 10);
      onLeaveToday = allRequests
        .filter((r) => r.status === "approved" && r.start_date <= todayIso && r.end_date >= todayIso)
        .map((r) => ({
          name: r.employee_name ?? "Employee",
          leaveType: r.leave_type,
          // Abeer, 2026-11-27: "on calender its not showing proper half
          // day and full day" — day_type is always "full" now (half/full
          // is decided per date, see buildSegments in leaveActions.ts),
          // so this infers it from days_count instead, same as the
          // Leave Calendar and Leave page lists do.
          half: isWhollyHalfDayRow(r.start_date, r.end_date, r.days_count),
        }));
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code !== "PGRST205") throw err;
    }

    return (
      <PageTransition>
        <AccountantDashboardClient
          totalEmployees={totalEmployees}
          totalDocuments={totalDocuments}
          totalFolders={totalFolders}
          onLeaveToday={onLeaveToday}
        />
      </PageTransition>
    );
  }

  const resolvedSearchParams = await searchParams;
  const dateRange = resolveDateRange(resolvedSearchParams);
  const statusesParam = resolvedSearchParams.status;
  const selectedStatuses = Array.isArray(statusesParam)
    ? statusesParam
    : statusesParam
    ? [statusesParam]
    : [];
  const typesParam = resolvedSearchParams.project_type;
  const selectedTypes = Array.isArray(typesParam) ? typesParam : typesParam ? [typesParam] : [];
  const searchTerm = (resolvedSearchParams.search_term ?? "").trim();
  const page = Math.max(1, parseInt(resolvedSearchParams.page ?? "1", 10) || 1);

  function matchesFilters(p: Project): boolean {
    if (selectedStatuses.length > 0 && !selectedStatuses.includes(p.status)) return false;
    if (selectedTypes.length > 0 && !selectedTypes.includes(p.project_type)) return false;
    if (searchTerm) {
      const haystack = `${p.client_name} ${p.name} ${p.project_number ?? ""} ${p.project_type}`.toLowerCase();
      if (!haystack.includes(searchTerm.toLowerCase())) return false;
    }
    return true;
  }

  // Abeer, 2026-11-29: "the roles such as BD and intern and consultant
  // will have different projects and all at the time of creation so why
  // to show all projects and data inside the dashboard for them" — the
  // project stat cards and table below now only ever reflect what this
  // session could actually select on the Timesheet page
  // (isProjectSelectableBySession in lib/projectVisibility.ts): Admin and
  // Super Admin still see every project (that check always returns true
  // for them, so their dashboard is unchanged), Employee sees everything
  // unless a project was explicitly narrowed away from "employee", and
  // Intern/Consultant/Marketing & BD only see projects explicitly opted
  // into their type. Switched from count-only queries to fetching every
  // project once and filtering/paginating in memory, since
  // visible_user_types can't be pushed down into a status/type/search
  // SQL filter the same way a plain column can.
  const [{ data: allProjectsRaw, error: allProjectsErr }, overviewData, employeeOverviewData] = await Promise.all([
    supabaseAdmin.from("projects").select("*"),
    session.role === "admin" ? buildDashboardOverviewData(dateRange.from, dateRange.to) : Promise.resolve(null),
    session.role === "employee" ? buildEmployeeOverviewData(session.userId, dateRange.from, dateRange.to) : Promise.resolve(null),
  ]);
  if (allProjectsErr) {
    console.error("[dashboard] projects query failed:", allProjectsErr);
    throw new Error(`Dashboard projects query failed: ${allProjectsErr.message}`);
  }
  const visibleProjects = filterSelectableProjects((allProjectsRaw ?? []) as Project[], session);

  const counts = {
    active: visibleProjects.filter((p) => p.status === "active").length,
    completed: visibleProjects.filter((p) => p.status === "completed").length,
    "re-work": visibleProjects.filter((p) => p.status === "re-work").length,
    archived: visibleProjects.filter((p) => p.status === "archived").length,
  };
  const totalProjects = visibleProjects.length;

  const filteredProjects = visibleProjects.filter(matchesFilters).sort((a, b) => a.name.localeCompare(b.name));
  const totalFilteredProjects = filteredProjects.length;
  const totalPages = Math.max(1, Math.ceil(totalFilteredProjects / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const from = (safePage - 1) * PAGE_SIZE;
  const pageProjects = filteredProjects.slice(from, from + PAGE_SIZE);

  return (
    <PageTransition>
      <div className="w-full">
        <div className="flex flex-col gap-4 mb-6 pb-3 border-b border-[color:var(--glass-border)] xl:flex-row xl:items-center xl:justify-between">
          <h1 className="text-2xl font-semibold">Dashboard</h1>
          <div className="flex min-w-0 flex-wrap items-center justify-start gap-2 xl:justify-end">
            <DateRangePicker from={dateRange.from} to={dateRange.to} preset={dateRange.preset} />
          </div>
        </div>

        <div className="mb-6">
          <DashboardStats counts={counts} total={totalProjects} />
        </div>

        {employeeOverviewData && (
          <div className="mb-6">
            <EmployeeOverview {...employeeOverviewData} />
          </div>
        )}

        {overviewData && (
          <div className="mb-6">
            <DashboardOverview {...overviewData} />
          </div>
        )}

        <DashboardProjectsTable
          projects={(pageProjects ?? []) as Project[]}
          page={safePage}
          totalPages={totalPages}
          totalItems={totalFilteredProjects}
          isAdmin={session.role === "admin"}
        />
      </div>
    </PageTransition>
  );
}
