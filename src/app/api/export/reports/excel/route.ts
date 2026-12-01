import { NextRequest, NextResponse } from "next/server";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { getAllUsers } from "@/lib/data";
import { buildEmployeeReportExportData } from "@/lib/reportsExportData";
import { buildEmployeeReportWorkbook } from "@/lib/excel/employeeReportWorkbook";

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
  const workbook = buildEmployeeReportWorkbook(data);
  const buffer = await workbook.xlsx.writeBuffer();

  const filename = `Report_${employee.name.replace(/[^a-zA-Z0-9]+/g, "_")}_${data.monthLabel.replace(/\s+/g, "_")}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
