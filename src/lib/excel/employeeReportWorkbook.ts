import "server-only";
import ExcelJS from "exceljs";
import type { ReportExportData } from "@/lib/reportsExportData";

const FONT_FAMILY = "Calibri";
const TITLE_FILL = "FFDCEEFA";
const TITLE_COLOR = "FF296487";
const SECTION_FILL = "FFF2F2F2";
const HEADER_FILL = "FFE9ECEF";
const TOTAL_FILL = "FFFFF2CC";
const OVERTIME_COLOR = "FFC0392B";
const THIN = { style: "thin" as const, color: { argb: "FFBFBFBF" } };
const THIN_BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN };

/**
 * Builds the per-employee Reports export workbook: metric cards, the
 * timesheet grid (same rows/columns as the on-screen TimesheetGrid), then
 * the full Project Summary table — one sheet, three stacked sections, so
 * it reads the same way the Reports page itself does top to bottom.
 */
export function buildEmployeeReportWorkbook(data: ReportExportData): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Ecomatrix Timesheets";
  workbook.created = new Date();

  const lastCol = Math.max(data.dates.length + 2, 5);
  const ws = workbook.addWorksheet("Report", { views: [{ state: "frozen", xSplit: 1 }] });
  ws.getColumn(1).width = 32;
  for (let c = 2; c <= data.dates.length + 1; c++) ws.getColumn(c).width = 7;
  ws.getColumn(data.dates.length + 2).width = 10;

  function setCell(
    row: number,
    col: number,
    value: ExcelJS.CellValue,
    opts: { bold?: boolean; italic?: boolean; color?: string; fill?: string; align?: "left" | "center" | "right"; numFmt?: string; border?: boolean; size?: number } = {}
  ) {
    const cell = ws.getCell(row, col);
    cell.value = value;
    cell.font = { name: FONT_FAMILY, size: opts.size ?? 11, bold: opts.bold ?? false, italic: opts.italic ?? false, color: opts.color ? { argb: opts.color } : undefined };
    if (opts.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: opts.fill } };
    if (opts.align) cell.alignment = { horizontal: opts.align, vertical: "middle" };
    if (opts.numFmt) cell.numFmt = opts.numFmt;
    if (opts.border) cell.border = THIN_BORDER;
    return cell;
  }

  let r = 1;
  ws.mergeCells(r, 1, r, lastCol);
  setCell(r, 1, `Timesheet Report — ${data.employee.name} — ${data.monthLabel}`, { bold: true, size: 14, color: TITLE_COLOR, fill: TITLE_FILL, align: "center" });
  ws.getRow(r).height = 22;
  r += 2;

  // ---- Metric cards ----
  setCell(r, 1, "Metric Summary", { bold: true, fill: SECTION_FILL });
  r++;
  const metricRows: [string, number][] = [["Monthly Total", data.monthlyTotal]];
  if (data.ptoSummary > 0) metricRows.push(["PTO Summary", data.ptoSummary]);
  if (data.vacationSummary > 0) metricRows.push(["Annual/Earned Leave Summary", data.vacationSummary]);
  if (data.specialVacationTotal > 0) metricRows.push(["Special Vacation (year-to-date)", data.specialVacationTotal]);
  metricRows.push(["Overtime Summary", data.overtimeSummary]);
  for (const [label, hours] of metricRows) {
    setCell(r, 1, label, { border: true });
    setCell(r, 2, hours, { border: true, numFmt: "0.00", align: "right" });
    r++;
  }
  r += 1;

  // ---- Timesheet grid ----
  setCell(r, 1, "Timesheet Grid", { bold: true, fill: SECTION_FILL });
  r++;
  const gridHeaderRow = r;
  setCell(r, 1, "Project / Category", { bold: true, fill: HEADER_FILL, border: true });
  data.dates.forEach((d, i) => setCell(r, 2 + i, d.slice(5), { bold: true, fill: HEADER_FILL, border: true, align: "center" }));
  setCell(r, data.dates.length + 2, "Total", { bold: true, fill: HEADER_FILL, border: true, align: "center" });
  r++;

  for (const row of data.rows) {
    setCell(r, 1, row.label, { border: true });
    data.dates.forEach((d, i) => {
      const hours = row.hoursByDate[d] ?? 0;
      setCell(r, 2 + i, hours === 0 ? null : hours, { border: true, align: "center", numFmt: "0.##" });
    });
    setCell(r, data.dates.length + 2, row.total, { border: true, align: "center", numFmt: "0.00" });
    r++;
  }

  setCell(r, 1, "Daily Total", { bold: true, border: true, fill: TOTAL_FILL });
  data.dates.forEach((d, i) => {
    const hours = data.dailyTotals[d] ?? 0;
    setCell(r, 2 + i, hours === 0 ? null : hours, { border: true, align: "center", numFmt: "0.##", bold: true, fill: TOTAL_FILL });
  });
  setCell(r, data.dates.length + 2, data.grandTotal, { border: true, align: "center", numFmt: "0.00", bold: true, fill: TOTAL_FILL });
  r++;

  setCell(r, 1, "Overtime", { bold: true, border: true, color: OVERTIME_COLOR });
  data.dates.forEach((d, i) => {
    const hours = data.dailyOvertime[d] ?? 0;
    setCell(r, 2 + i, hours === 0 ? null : hours, { border: true, align: "center", numFmt: "0.##", color: OVERTIME_COLOR });
  });
  setCell(r, data.dates.length + 2, data.overtimeSummary, { border: true, align: "center", numFmt: "0.00", color: OVERTIME_COLOR, bold: true });
  r += 2;
  ws.getRow(gridHeaderRow).height = 18;

  // ---- Project Summary ----
  setCell(r, 1, "Project Summary", { bold: true, fill: SECTION_FILL });
  r++;
  const psHeaderRow = r;
  setCell(r, 1, "Project", { bold: true, fill: HEADER_FILL, border: true });
  setCell(r, 2, "Client", { bold: true, fill: HEADER_FILL, border: true });
  setCell(r, 3, "Status", { bold: true, fill: HEADER_FILL, border: true });
  setCell(r, 4, "Hours", { bold: true, fill: HEADER_FILL, border: true, align: "right" });
  r++;
  for (const p of data.projectSummary) {
    const name = p.projectNumber ? `#${p.projectNumber} — ${p.name}` : p.name;
    setCell(r, 1, name, { border: true });
    setCell(r, 2, p.client, { border: true });
    setCell(r, 3, p.status, { border: true });
    setCell(r, 4, p.hours, { border: true, numFmt: "0.00", align: "right" });
    r++;
  }
  if (data.projectSummary.length === 0) {
    setCell(r, 1, "No project hours recorded for this month.", { italic: true });
    r++;
  }
  ws.getRow(psHeaderRow).height = 18;

  return workbook;
}
