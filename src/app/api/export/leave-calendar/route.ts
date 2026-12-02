import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { getAllLeaveRequests } from "@/lib/data";
import { enumerateDateRange, isWhollyHalfDayRow } from "@/lib/leavePolicy";
import type { LeaveType } from "@/lib/types";

// Abeer, 2026-12-02: "in the leave calendar for the super admins... give
// an export view which will be directly converting that particular
// calendar into an Excel and they can export it" — one row per employee
// who has an approved request touching the range, one column per date,
// same abbreviation/color-coding the on-screen calendar already uses
// (LeaveCalendar.tsx's LEAVE_TYPE_COLORS/LEAVE_TYPE_DOT).
const LEAVE_TYPE_ABBR: Record<LeaveType, string> = {
  annual: "AL",
  sick: "SL",
  unpaid: "UL",
  casual: "CL",
  other: "OT",
  special_vacation: "SVL",
  special_vacation_banking: "SVW",
  statutory_holiday: "HOL",
};

const LEAVE_TYPE_LABEL: Record<LeaveType, string> = {
  annual: "Annual",
  sick: "Sick",
  unpaid: "Unpaid",
  casual: "Casual",
  other: "Other",
  special_vacation: "Special Vacation Leave day",
  special_vacation_banking: "Special Vacation Work Day",
  statutory_holiday: "Statutory Holiday",
};

const LEAVE_TYPE_FILL: Record<LeaveType, string> = {
  annual: "FFDCEBFF",
  sick: "FFFCE1E6",
  unpaid: "FFE9ECEF",
  casual: "FFF1E6FB",
  other: "FFDDF4F1",
  special_vacation: "FFE6E3FB",
  special_vacation_banking: "FFFCEFD9",
  statutory_holiday: "FFFBE3F7",
};

// Abeer, 2026-12-02: "make it proper show what is UL and AL and all" —
// short header so the date columns stay narrow (a full "2026-12-01" was
// getting clipped by Excel at a usable column width); "MMM d" (e.g. "Dec
// 1") is unambiguous and about half the width.
function shortDateLabel(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${MONTH_ABBR[m - 1]} ${d}`;
}

const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session || !isSuperAdminOnly(session)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const start = searchParams.get("start") ?? "";
  const end = searchParams.get("end") ?? "";
  if (!dateFormat.test(start) || !dateFormat.test(end) || end < start) {
    return NextResponse.json({ error: "Valid start/end (yyyy-MM-dd, start <= end) query params are required" }, { status: 400 });
  }

  const dates = enumerateDateRange(start, end);
  const allRequests = await getAllLeaveRequests();
  const inRange = allRequests.filter(
    (r) => r.status === "approved" && r.start_date <= end && r.end_date >= start
  );

  // employeeId -> date -> {type, half}
  const byEmployee = new Map<string, Map<string, { type: LeaveType; half: boolean }>>();
  const employeeNames = new Map<string, string>();
  for (const r of inRange) {
    employeeNames.set(r.employee_id, r.employee_name ?? "Employee");
    const half = isWhollyHalfDayRow(r.start_date, r.end_date, r.days_count);
    const requestDates = enumerateDateRange(r.start_date, r.end_date);
    const employeeMap = byEmployee.get(r.employee_id) ?? new Map();
    for (const d of requestDates) {
      if (d < start || d > end) continue;
      employeeMap.set(d, { type: r.leave_type, half });
    }
    byEmployee.set(r.employee_id, employeeMap);
  }

  const employeeIds = [...employeeNames.keys()].sort((a, b) =>
    (employeeNames.get(a) ?? "").localeCompare(employeeNames.get(b) ?? "")
  );

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Leave Calendar");

  sheet.getColumn(1).width = 22;
  for (let i = 0; i < dates.length; i++) sheet.getColumn(i + 2).width = 7;

  // Abeer, 2026-12-02: "generate a short summary at the top as well when
  // exports leaves" — total days per employee in this range, before the
  // day-by-day grid.
  const titleRow = sheet.addRow([`Leave Calendar: ${start} to ${end}`]);
  titleRow.font = { bold: true, size: 13 };
  sheet.mergeCells(titleRow.number, 1, titleRow.number, Math.min(dates.length + 1, 8));

  sheet.addRow([]);
  const summaryHeaderRow = sheet.addRow(["Summary", "Total Days in Range"]);
  summaryHeaderRow.font = { bold: true };
  let grandTotalDays = 0;
  for (const employeeId of employeeIds) {
    const employeeMap = byEmployee.get(employeeId)!;
    let totalDays = 0;
    for (const entry of employeeMap.values()) totalDays += entry.half ? 0.5 : 1;
    grandTotalDays += totalDays;
    sheet.addRow([employeeNames.get(employeeId) ?? "Employee", totalDays]);
  }
  if (employeeIds.length === 0) {
    sheet.addRow(["No approved leave in this range", 0]);
  } else {
    const totalRow = sheet.addRow(["Total", grandTotalDays]);
    totalRow.font = { bold: true };
  }

  sheet.addRow([]);
  // Abeer, 2026-12-02: "make it proper show what is UL and AL and all" —
  // spells out every abbreviation used in the grid below, right above it.
  const legendText =
    Object.entries(LEAVE_TYPE_ABBR)
      .map(([type, abbr]) => `${abbr} = ${LEAVE_TYPE_LABEL[type as LeaveType]}`)
      .join("   ") + "   ½ = Half day";
  const legendRow = sheet.addRow([legendText]);
  legendRow.font = { italic: true, size: 9, color: { argb: "FF6B7280" } };
  sheet.mergeCells(legendRow.number, 1, legendRow.number, Math.min(dates.length + 1, 8));
  sheet.addRow([]);

  const headerRow = sheet.addRow(["Employee", ...dates.map(shortDateLabel)]);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF212529" } };
    cell.alignment = { horizontal: "center" };
  });

  for (const employeeId of employeeIds) {
    const employeeMap = byEmployee.get(employeeId)!;
    const row = sheet.addRow([
      employeeNames.get(employeeId) ?? "Employee",
      ...dates.map((d) => {
        const entry = employeeMap.get(d);
        if (!entry) return "";
        return LEAVE_TYPE_ABBR[entry.type] + (entry.half ? "½" : "");
      }),
    ]);
    row.eachCell((cell, colNumber) => {
      if (colNumber === 1) return;
      const d = dates[colNumber - 2];
      const entry = employeeMap.get(d);
      if (!entry) return;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LEAVE_TYPE_FILL[entry.type] } };
      cell.alignment = { horizontal: "center" };
    });
  }

  if (employeeIds.length === 0) {
    sheet.addRow(["No approved leave in this range"]);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const filename = `Leave_Calendar_${start}_to_${end}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
