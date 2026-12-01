import { NextRequest, NextResponse } from "next/server";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { getAllUsers } from "@/lib/data";
import { buildEmployeeReportExportData } from "@/lib/reportsExportData";

function csvEscape(value: string | number): string {
  const s = String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvRow(values: (string | number)[]): string {
  return values.map(csvEscape).join(",");
}

/**
 * Abeer, 2026-12-01: "when selected employee for the reports view then
 * only export as csv and export as excel should appear so that on csv it
 * will download the data of that employee with the timesheets grid data
 * along with project summary and metric cards values" — one flat CSV with
 * three sections: metric cards, the timesheet grid, then the full Project
 * Summary table.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session || !isSuperAdminOnly(session)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const username = searchParams.get("employee") ?? "";
  const year = parseInt(searchParams.get("year") ?? "", 10);
  const month = parseInt(searchParams.get("month") ?? "", 10);
  if (!username || !Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return NextResponse.json({ error: "employee, year, and month query params are required" }, { status: 400 });
  }

  const users = await getAllUsers();
  const employee = users.find((u) => u.username === username);
  if (!employee) {
    return NextResponse.json({ error: "Employee not found" }, { status: 404 });
  }

  const data = await buildEmployeeReportExportData(employee, year, month);

  const lines: string[] = [];
  lines.push(csvRow([`Timesheet Report — ${employee.name} — ${data.monthLabel}`]));
  lines.push("");

  lines.push(csvRow(["Metric", "Value (hours)"]));
  lines.push(csvRow(["Monthly Total", data.monthlyTotal.toFixed(2)]));
  if (data.ptoSummary > 0) lines.push(csvRow(["PTO Summary", data.ptoSummary.toFixed(2)]));
  if (data.vacationSummary > 0) lines.push(csvRow(["Annual/Earned Leave Summary", data.vacationSummary.toFixed(2)]));
  if (data.specialVacationTotal > 0) lines.push(csvRow(["Special Vacation (year-to-date)", data.specialVacationTotal.toFixed(2)]));
  lines.push(csvRow(["Overtime Summary", data.overtimeSummary.toFixed(2)]));
  lines.push("");

  lines.push(csvRow(["Timesheet Grid"]));
  lines.push(csvRow(["Project / Category", ...data.dates, "Total"]));
  for (const row of data.rows) {
    lines.push(csvRow([row.label, ...data.dates.map((d) => (row.hoursByDate[d] ? row.hoursByDate[d].toFixed(2) : "")), row.total.toFixed(2)]));
  }
  lines.push(
    csvRow(["Daily Total", ...data.dates.map((d) => (data.dailyTotals[d] ? data.dailyTotals[d].toFixed(2) : "")), data.grandTotal.toFixed(2)])
  );
  lines.push(
    csvRow(["Overtime", ...data.dates.map((d) => (data.dailyOvertime[d] ? data.dailyOvertime[d].toFixed(2) : "")), data.overtimeSummary.toFixed(2)])
  );
  lines.push("");

  lines.push(csvRow(["Project Summary"]));
  lines.push(csvRow(["Project Number", "Project Name", "Client", "Status", "Hours"]));
  for (const p of data.projectSummary) {
    lines.push(csvRow([p.projectNumber ?? "", p.name, p.client, p.status, p.hours.toFixed(2)]));
  }
  if (data.projectSummary.length === 0) lines.push(csvRow(["No project hours recorded for this month."]));

  const csv = lines.join("\n");
  const filename = `Report_${employee.name.replace(/[^a-zA-Z0-9]+/g, "_")}_${data.monthLabel.replace(/\s+/g, "_")}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
