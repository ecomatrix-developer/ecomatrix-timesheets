import "server-only";
import { supabaseAdmin } from "./supabaseAdmin";
import { getAllProjects, toProjectMap } from "./data";
import { getDateInfoForMonth, MONTH_NAMES } from "./dateUtils";
import { computeDailyOvertime, computePtoTotal, mergeGridEntryCell } from "./timesheetMath";
import { categoryDisplayLabel, SPECIAL_VACATION_BANKING_CATEGORY } from "./constants";
import type { PublicUser, TimesheetEntry } from "./types";

export interface ReportExportRow {
  key: string;
  label: string;
  hoursByDate: Record<string, number>;
  total: number;
}

export interface ReportExportProjectSummaryRow {
  projectNumber: string | null;
  name: string;
  client: string;
  status: string;
  hours: number;
}

export interface ReportExportData {
  employee: PublicUser;
  year: number;
  month: number;
  monthLabel: string;
  dates: string[];
  rows: ReportExportRow[];
  dailyTotals: Record<string, number>;
  dailyOvertime: Record<string, number>;
  grandTotal: number;
  monthlyTotal: number;
  ptoSummary: number;
  vacationSummary: number;
  specialVacationTotal: number;
  overtimeSummary: number;
  projectSummary: ReportExportProjectSummaryRow[];
}

/**
 * Re-derives everything the Reports page shows for one employee+month —
 * the metric cards, the timesheet grid, and the full (unpaginated,
 * unfiltered) Project Summary list — for the "Export CSV"/"Export Excel"
 * buttons. Deliberately a fresh, self-contained query rather than a
 * refactor of reports/page.tsx's own inline computation (duplicates a
 * little logic, but keeps the already-working page untouched). Mirrors
 * reports/page.tsx exactly: submitted-only (never a live draft value),
 * same month/year-scoped queries, same PTO/overtime/vacation formulas.
 */
export async function buildEmployeeReportExportData(
  employee: PublicUser,
  year: number,
  month: number
): Promise<ReportExportData> {
  const dateInfo = getDateInfoForMonth(year, month);
  const monthFirstDate = dateInfo[0].date;
  const monthLastDate = dateInfo[dateInfo.length - 1].date;
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  const [projects, { data: monthEntries, error: entriesErr }, { data: submittedDaysYear, error: sdErr }, { data: yearEntries, error: yearErr }] =
    await Promise.all([
      getAllProjects(),
      supabaseAdmin
        .from("timesheet_entries")
        .select("*")
        .eq("employee_id", employee.id)
        .gte("entry_date", monthFirstDate)
        .lte("entry_date", monthLastDate),
      supabaseAdmin
        .from("submitted_days")
        .select("entry_date, total_hours")
        .eq("employee_id", employee.id)
        .gte("entry_date", yearStart)
        .lte("entry_date", yearEnd),
      supabaseAdmin
        .from("timesheet_entries")
        .select("category, hours, entry_date")
        .eq("employee_id", employee.id)
        .gte("entry_date", yearStart)
        .lte("entry_date", yearEnd)
        .in("category", ["Special Vacation", "Special Vacation Banking"]),
    ]);
  if (entriesErr) throw entriesErr;
  if (sdErr) throw sdErr;
  if (yearErr) throw yearErr;

  const projectMap = toProjectMap(projects);
  const submittedDatesYear = new Set((submittedDaysYear ?? []).map((s) => s.entry_date));
  const allEntries = ((monthEntries as TimesheetEntry[] | null) ?? []).filter((e) => submittedDatesYear.has(e.entry_date));

  const rowMap = new Map<string, ReportExportRow>();
  const byCategoryTotals: Record<string, number> = {};
  const projectTotalsById: Record<string, number> = {};
  const cellByDateRow: Record<string, Record<string, { hours: number; comment: string }>> = {};

  for (const e of allEntries) {
    const key = e.project_id ? `p:${e.project_id}` : `c:${e.category}`;
    let row = rowMap.get(key);
    if (!row) {
      const label = e.project_id
        ? projectMap[e.project_id]
          ? `${projectMap[e.project_id].client_name} — ${projectMap[e.project_id].name}`
          : "Unknown project"
        : categoryDisplayLabel(e.category ?? "");
      row = { key, label, hoursByDate: {}, total: 0 };
      rowMap.set(key, row);
    }
    const hours = Number(e.hours ?? 0);
    cellByDateRow[e.entry_date] ??= {};
    const merged = mergeGridEntryCell(cellByDateRow[e.entry_date][key], hours, e.comment ?? "");
    cellByDateRow[e.entry_date][key] = merged;
    if (e.category) byCategoryTotals[e.category] = (byCategoryTotals[e.category] ?? 0) + hours;
    if (e.project_id) projectTotalsById[e.project_id] = (projectTotalsById[e.project_id] ?? 0) + hours;
  }
  // Recompute each row's hoursByDate/total from the summed-per-cell map
  // above, so a date with two raw rows for the same project/category is
  // counted once, correctly summed — not overwritten.
  for (const [date, byRow] of Object.entries(cellByDateRow)) {
    for (const [key, cell] of Object.entries(byRow)) {
      const row = rowMap.get(key)!;
      row.hoursByDate[date] = cell.hours;
      row.total += cell.hours;
    }
  }

  const rows = [...rowMap.values()].sort((a, b) => a.label.localeCompare(b.label));

  // Abeer, 2026-12-02: Special Vacation Banking's own row keeps its real
  // -4/-7.75 value, but it's excluded from the Daily Total/Overtime rows —
  // netting it in would cancel out genuine project hours logged the same
  // day and wrongly zero out real overtime. Same exclusion as the on-screen
  // TimesheetGrid (see SPECIAL_VACATION_BANKING_CATEGORY in lib/constants.ts).
  const bankingRowKey = `c:${SPECIAL_VACATION_BANKING_CATEGORY}`;
  const dailyTotals: Record<string, number> = {};
  const dailyOvertime: Record<string, number> = {};
  let grandTotal = 0;
  let overtimeSummary = 0;
  for (const d of dateInfo) {
    let dayTotal = 0;
    for (const row of rows) {
      if (row.key === bankingRowKey) continue;
      dayTotal += row.hoursByDate[d.date] ?? 0;
    }
    dailyTotals[d.date] = dayTotal;
    const overtime = computeDailyOvertime(d.date, dayTotal);
    dailyOvertime[d.date] = overtime;
    grandTotal += dayTotal;
    overtimeSummary += overtime;
  }

  const ptoSummary = computePtoTotal(byCategoryTotals);
  const vacationSummary = byCategoryTotals["Annual/Earned Leave"] ?? 0;

  const submittedDays = (submittedDaysYear ?? []).filter((s) => s.entry_date >= monthFirstDate && s.entry_date <= monthLastDate);
  const monthlyTotal = submittedDays.reduce((sum, s) => sum + Number(s.total_hours ?? 0), 0);

  let specialVacationYear = 0;
  let specialVacationBankedYear = 0;
  for (const e of yearEntries ?? []) {
    if (!submittedDatesYear.has(e.entry_date)) continue;
    const hours = Number(e.hours ?? 0);
    if (e.category === "Special Vacation") specialVacationYear += hours;
    else if (e.category === "Special Vacation Banking") specialVacationBankedYear += hours;
  }

  const projectSummary: ReportExportProjectSummaryRow[] = projects
    .filter((p) => (projectTotalsById[p.id] ?? 0) > 0)
    .map((p) => ({
      projectNumber: p.project_number ?? null,
      name: p.name,
      client: p.client_name,
      status: p.status,
      hours: projectTotalsById[p.id],
    }))
    .sort((a, b) => b.hours - a.hours);

  return {
    employee,
    year,
    month,
    monthLabel: `${MONTH_NAMES[month - 1]} ${year}`,
    dates: dateInfo.map((d) => d.date),
    rows,
    dailyTotals,
    dailyOvertime,
    grandTotal,
    monthlyTotal,
    ptoSummary,
    vacationSummary,
    specialVacationTotal: specialVacationYear + specialVacationBankedYear,
    overtimeSummary,
    projectSummary,
  };
}
