"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { format, parseISO } from "date-fns";
import { FaCalendarAlt, FaChevronLeft, FaChevronRight, FaArrowLeft, FaTrash, FaSyncAlt, FaPaperPlane, FaPen } from "react-icons/fa";
import SearchableProjectSelect from "@/components/SearchableProjectSelect";
import DatePicker from "@/components/DatePicker";
import { toast } from "@/lib/toast";
import {
  getProductionPlanWeekAction,
  pinProductionPlanProjectAction,
  unpinProductionPlanProjectAction,
  updateProductionPlanOverlayAction,
  updateProductionPlanProjectEtaAction,
  finalizeProductionPlanAction,
} from "@/app/(actions)/productionPlanActions";
import { getDateInfoForMonth, todayYearMonth } from "@/lib/dateUtils";
import { categoryDisplayLabel, PRODUCTION_PLAN_WEEKLY_CAPACITY, SYSTEM_MANAGED_CATEGORIES } from "@/lib/constants";
import type { ProductionPlanWeek, ProductionPlanRow } from "@/lib/data";
import type { Project, PublicUser } from "@/lib/types";

function isSystemManagedCategory(label: string | null): boolean {
  return (SYSTEM_MANAGED_CATEGORIES as readonly string[]).includes(label ?? "");
}

// Abeer, 2026-11-29 (round 2): "it should be like as soon as users fills
// hour in thier timesheets it should be visible there... real time
// connected... but only those which are not submitted only them which
// are added by users in their grid will be visible here" — every cell is
// a live read of each employee's own timesheet hours for the clicked
// week, refetched fresh every time the week is opened or manually
// refreshed.
// Abeer, 2026-11-30: "make all the fields editable... admin can edit the
// existing hours of an employee... should not reflect back to the
// respective users" — added an explicit Edit mode toggle (off by
// default): while on, every project cell and every Training/Research,
// Overhead, PTO, PTO BANKING cell becomes editable, even ones that
// already show an employee's own live hours. This only ever writes to
// the separate production_plan_manual_hours overlay table — the
// employee's own Timesheet grid is never touched.
export default function ProductionPlanningClient({
  projects,
  employees,
}: {
  projects: Project[];
  employees: PublicUser[];
}) {
  const router = useRouter();
  const { year: defYear, month: defMonth } = todayYearMonth();
  const [calYear, setCalYear] = useState(defYear);
  const [calMonth, setCalMonth] = useState(defMonth);
  const [weekStart, setWeekStart] = useState<string | null>(null);
  const [week, setWeek] = useState<ProductionPlanWeek | null>(null);
  const [loading, setLoading] = useState(false);
  const [editMode, setEditMode] = useState(false);

  const dateInfo = useMemo(() => getDateInfoForMonth(calYear, calMonth), [calYear, calMonth]);
  const leadingBlanks = dateInfo.length > 0 ? dateInfo[0].weekday : 0; // 0=Mon ... 6=Sun

  function changeMonth(delta: number) {
    let m = calMonth + delta;
    let y = calYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    if (m > 12) {
      m = 1;
      y += 1;
    }
    setCalMonth(m);
    setCalYear(y);
  }

  async function loadWeek(monday: string) {
    setLoading(true);
    const result = await getProductionPlanWeekAction(monday);
    setLoading(false);
    if (result.success && result.week) {
      setWeek(result.week);
    } else {
      toast.error(result.error ?? "Could not load that week.");
    }
  }

  async function openWeek(monday: string) {
    setWeekStart(monday);
    setEditMode(false);
    await loadWeek(monday);
  }

  function backToCalendar() {
    setWeekStart(null);
    setWeek(null);
    setEditMode(false);
    router.refresh();
  }

  async function handlePinProject(projectId: string) {
    if (!weekStart) return;
    const result = await pinProductionPlanProjectAction(weekStart, projectId);
    if (!result.success) {
      toast.error(result.error ?? "Could not add project.");
      return;
    }
    await loadWeek(weekStart);
  }

  async function handleUnpinProject(projectId: string) {
    if (!weekStart) return;
    const result = await unpinProductionPlanProjectAction(weekStart, projectId);
    if (!result.success) {
      toast.error(result.error ?? "Could not remove project.");
      return;
    }
    await loadWeek(weekStart);
  }

  // Abeer, 2026-11-30: optimistic local update first (so it doesn't feel
  // laggy), then saved to the overlay table — getProductionPlanWeek now
  // lets this win over a real live entry on purpose (Edit mode only), but
  // it can never reach the employee's own Timesheet grid, which reads
  // exclusively from timesheet_entries.
  const [, startSaveTransition] = useTransition();
  function handleOverlayHoursChange(row: ProductionPlanRow, employeeId: string, hours: number) {
    setWeek((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r.key === row.key
            ? {
                ...r,
                entries: { ...r.entries, [employeeId]: hours },
                overriddenEmployeeIds: r.overriddenEmployeeIds.includes(employeeId)
                  ? r.overriddenEmployeeIds
                  : [...r.overriddenEmployeeIds, employeeId],
              }
            : r
        ),
      };
    });
    if (!weekStart) return;
    const target = row.projectId ? { projectId: row.projectId } : { category: row.label as string };
    startSaveTransition(async () => {
      const result = await updateProductionPlanOverlayAction(weekStart, target, employeeId, hours);
      if (!result.success) toast.error(result.error ?? "Could not save.");
    });
  }

  // Abeer, 2026-11-30: "add one project ETA... for that particular
  // project so it will be for that week itself and nowhere else" —
  // per-week, per-project, same optimistic-then-save pattern as above.
  function handleEtaChange(projectId: string, etaDate: string) {
    setWeek((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) => (r.projectId === projectId ? { ...r, eta: etaDate || null } : r)),
      };
    });
    if (!weekStart) return;
    startSaveTransition(async () => {
      const result = await updateProductionPlanProjectEtaAction(weekStart, projectId, etaDate || null);
      if (!result.success) toast.error(result.error ?? "Could not save the ETA.");
    });
  }

  const [finalizing, setFinalizing] = useState(false);
  async function handleFinalize() {
    if (!weekStart) return;
    setFinalizing(true);
    const result = await finalizeProductionPlanAction(weekStart);
    setFinalizing(false);
    if (result.success) toast.success("Snapshot emailed.");
    else toast.error(result.error ?? "Could not send the snapshot email.");
  }

  const pinnedProjectIds = useMemo(
    () => new Set((week?.rows ?? []).filter((r) => r.projectId).map((r) => r.projectId as string)),
    [week]
  );

  const employeeTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const emp of employees) {
      totals[emp.id] = (week?.rows ?? []).reduce((sum, r) => sum + (r.entries[emp.id] ?? 0), 0);
    }
    return totals;
  }, [week, employees]);

  function rowLabel(r: ProductionPlanRow): string {
    if (r.project) {
      const tag = [r.project.eco_matrix_number, r.project.client_project_number].filter(Boolean).join(" | ");
      return `${tag ? `${tag} | ` : ""}${r.project.name}`;
    }
    return r.label ? categoryDisplayLabel(r.label) : "Row";
  }

  function rowTotal(r: ProductionPlanRow): number {
    return Object.values(r.entries).reduce((s, v) => s + (v || 0), 0);
  }

  if (weekStart) {
    const weekEnd = week?.weekEnd ?? weekStart;
    return (
      <div className="w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-2">
            <button onClick={backToCalendar} className="btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs sm:text-sm">
              <FaArrowLeft className="h-3 w-3" /> Calendar
            </button>
            <h1 className="text-base sm:text-xl font-semibold flex items-center gap-2">
              <FaCalendarAlt className="text-accent" /> Production Planning — {weekStart} to {weekEnd}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            {/* Abeer, 2026-11-30: "once the super admin or admin clicks on
                editing, then all the rows... will be editable" — a single
                gate for every editable cell in the grid below. */}
            <button
              onClick={() => setEditMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs sm:text-sm ${editMode ? "btn-primary" : "btn-ghost"}`}
              title="Edit this week's plan for planning purposes only — never changes an employee's own Timesheet"
            >
              <FaPen className="h-3 w-3" /> {editMode ? "Done Editing" : "Edit"}
            </button>
            <button
              onClick={() => loadWeek(weekStart)}
              disabled={loading}
              className="btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs sm:text-sm"
              title="Refresh — pulls each employee's latest timesheet hours"
            >
              <FaSyncAlt className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
            {/* Abeer, 2026-11-29: "no editing email give a button there
                finalise planing... send email of complete snapshot of
                the complete grid" — the only email this page ever sends;
                pinning/unpinning/typing an hour never emails anyone. */}
            <button
              onClick={handleFinalize}
              disabled={finalizing || !week}
              className="btn-primary inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs sm:text-sm"
              title="Email the complete current grid as a snapshot to every employee shown here"
            >
              <FaPaperPlane className="h-3 w-3" /> {finalizing ? "Sending…" : "Finalize Planning"}
            </button>
          </div>
        </div>
        <p className="hidden sm:block text-xs text-muted mb-1.5">
          Live from everyone&apos;s own Timesheet grid. Most categories drop off once a day is submitted — Annual/Earned
          Leave, Special Vacation Leave day, Sick Leave, Special Vacation Work Day and Unpaid Leave stay visible
          either way. Click Edit to override any cell for planning purposes only; it never changes an employee&apos;s
          own timesheet.
        </p>

        {loading || !week ? (
          <div className="glass p-10 text-center text-muted">Loading…</div>
        ) : (
          <>
            <div className="mb-1.5 max-w-md">
              <SearchableProjectSelect projects={projects} onSelectProject={handlePinProject} addedProjectIds={pinnedProjectIds} />
            </div>
            <div className="glass !p-0 overflow-hidden w-full">
              <div className="overflow-auto scrollbar-x-thin scrollbar-y-thin max-h-[calc(100vh-10rem)]">
                <table className="pp-grid-table w-full text-[11px] sm:text-xs border-collapse">
                  <thead className="bg-[var(--background)] text-left text-[10px] uppercase tracking-wide text-muted sticky top-0 z-20">
                    <tr>
                      <th className="px-2 py-1 sticky left-0 bg-[var(--background)] z-30 min-w-[150px] sm:min-w-[200px]">
                        Projects Tag
                      </th>
                      <th className="px-2 py-1 text-center min-w-[90px]">ETA</th>
                      {employees.map((emp) => (
                        <th key={emp.id} className="px-1.5 py-1 text-center min-w-[52px] sm:min-w-[64px]">
                          {emp.name}
                        </th>
                      ))}
                      <th className="px-2 py-1 text-center">Total</th>
                      <th className="px-1 py-1"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--glass-border)]">
                    {week.rows.length === 0 ? (
                      <tr>
                        <td colSpan={employees.length + 4} className="px-4 py-4 text-center text-muted">
                          No unsubmitted hours logged for this week yet.
                        </td>
                      </tr>
                    ) : (
                      week.rows.map((r) => {
                        const total = rowTotal(r);
                        // Abeer, 2026-11-29: "if superadmin or admins adds
                        // row, then highlight that row so that they can
                        // fill in hours" — a pinned project with no live
                        // hours yet is waiting on someone to type into
                        // their own Timesheet grid; flagged here so it's
                        // obvious at a glance which rows still need that.
                        const isPinnedAwaitingHours = !!r.projectId && total === 0;
                        // Abeer, 2026-11-30: project rows are always
                        // editable in Edit mode; category rows only if
                        // they're one of the 4 freely-editable ones
                        // (Training/Research, Overhead, PTO, PTO
                        // BANKING) — the 6 system-managed leave/holiday
                        // rows stay read-only always, they're real
                        // synced leave facts, not a plan.
                        const rowIsEditable = !!r.projectId || !isSystemManagedCategory(r.label);
                        const canEditThisRow = editMode && rowIsEditable;
                        return (
                          <tr key={r.key} className={isPinnedAwaitingHours ? "bg-amber-50/70 dark:bg-amber-950/30" : undefined}>
                            <td
                              className={`px-2 py-0.5 font-medium whitespace-nowrap sticky left-0 z-10 ${
                                isPinnedAwaitingHours ? "bg-amber-50/70 dark:bg-amber-950/60" : "bg-[var(--background)]"
                              }`}
                            >
                              {rowLabel(r)}
                              {isPinnedAwaitingHours && (
                                <span className="ml-1.5 text-[10px] font-normal text-amber-700 dark:text-amber-300">(awaiting hours)</span>
                              )}
                            </td>
                            <td className="px-1 py-0.5 text-center whitespace-nowrap">
                              {!r.projectId ? (
                                <span className="text-muted opacity-30">—</span>
                              ) : editMode ? (
                                <DatePicker
                                  value={r.eta ?? ""}
                                  onChange={(v) => handleEtaChange(r.projectId as string, v)}
                                  placeholder="Set ETA"
                                  className="min-w-[130px] text-[11px]"
                                />
                              ) : r.eta ? (
                                format(parseISO(r.eta), "LLL d, yyyy")
                              ) : (
                                <span className="text-muted opacity-50">—</span>
                              )}
                            </td>
                            {employees.map((emp) => {
                              const isLive = r.liveEmployeeIds.includes(emp.id);
                              const isOverridden = r.overriddenEmployeeIds.includes(emp.id);
                              if (canEditThisRow) {
                                return (
                                  <td key={emp.id} className="px-0.5 py-0.5 text-center">
                                    <input
                                      type="number"
                                      step="0.25"
                                      min={0}
                                      defaultValue={r.entries[emp.id] || ""}
                                      onBlur={(e) => {
                                        const hours = e.target.value.trim() === "" ? 0 : Number(e.target.value);
                                        handleOverlayHoursChange(r, emp.id, hours);
                                      }}
                                      className="w-11 text-center rounded px-1 py-0.5 text-[11px] glass-input no-spinner"
                                    />
                                  </td>
                                );
                              }
                              const title = isOverridden
                                ? "Admin override — for planning only, this employee's own timesheet is unchanged"
                                : isLive
                                ? "From this employee's own timesheet"
                                : undefined;
                              return (
                                <td key={emp.id} className="px-1.5 py-0.5 text-center" title={title}>
                                  {r.entries[emp.id] ? r.entries[emp.id] : <span className="text-muted opacity-50">—</span>}
                                </td>
                              );
                            })}
                            <td className="px-2 py-0.5 text-center font-semibold">{total || "—"}</td>
                            <td className="px-1 py-0.5 text-center">
                              {isPinnedAwaitingHours && (
                                <button
                                  onClick={() => handleUnpinProject(r.projectId as string)}
                                  title="Remove this pinned (empty) row"
                                  className="text-danger hover:opacity-80"
                                >
                                  <FaTrash className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                    <tr className="bg-amber-50 dark:bg-amber-950/30 font-semibold">
                      <td className="px-2 py-0.5 sticky left-0 bg-amber-50 dark:bg-amber-950/70 z-10">Total</td>
                      <td></td>
                      {employees.map((emp) => (
                        <td key={emp.id} className="px-1.5 py-0.5 text-center">
                          {employeeTotals[emp.id] || 0}
                        </td>
                      ))}
                      <td></td>
                      <td></td>
                    </tr>
                    <tr className="bg-gray-100 dark:bg-white/5 font-semibold">
                      <td className="px-2 py-0.5 sticky left-0 bg-gray-100 dark:bg-[#11162a] z-10">Availability</td>
                      <td></td>
                      {employees.map((emp) => {
                        const avail = PRODUCTION_PLAN_WEEKLY_CAPACITY - (employeeTotals[emp.id] || 0);
                        return (
                          <td key={emp.id} className={`px-1.5 py-0.5 text-center ${avail < 0 ? "text-danger" : ""}`}>
                            {avail}
                          </td>
                        );
                      })}
                      <td></td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="w-full">
      <h1 className="text-lg sm:text-xl font-semibold mb-0.5 flex items-center gap-2">
        <FaCalendarAlt className="text-accent" /> Production Planning
      </h1>
      <p className="text-xs sm:text-sm text-muted mb-2">
        Pick a Monday to see that week&apos;s live resource allocation.
      </p>

      <div className="glass p-3 w-full">
        <div className="flex items-center justify-between mb-2">
          <button onClick={() => changeMonth(-1)} className="btn-ghost p-1.5">
            <FaChevronLeft className="h-3 w-3" />
          </button>
          <h2 className="text-sm sm:text-base font-semibold">
            {new Date(Date.UTC(calYear, calMonth - 1, 1)).toLocaleDateString("en-US", {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </h2>
          <button onClick={() => changeMonth(1)} className="btn-ghost p-1.5">
            <FaChevronRight className="h-3 w-3" />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[10px] sm:text-xs font-semibold text-muted mb-1">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: leadingBlanks }).map((_, i) => (
            <div key={`b${i}`} />
          ))}
          {dateInfo.map((d) => {
            const isMonday = d.weekday === 0;
            return (
              <button
                key={d.date}
                disabled={!isMonday}
                onClick={() => isMonday && openWeek(d.date)}
                className={`h-7 sm:h-9 w-full rounded-lg text-[11px] sm:text-sm flex items-center justify-center transition-colors ${
                  isMonday
                    ? "bg-accent/10 text-accent font-medium hover:bg-accent/20"
                    : "text-gray-300 cursor-default"
                }`}
              >
                {d.dayNumber}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
