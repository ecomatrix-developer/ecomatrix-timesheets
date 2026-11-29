"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FaCalendarAlt, FaChevronLeft, FaChevronRight, FaArrowLeft, FaTrash, FaSyncAlt, FaPaperPlane } from "react-icons/fa";
import SearchableProjectSelect from "@/components/SearchableProjectSelect";
import { toast } from "@/lib/toast";
import {
  getProductionPlanWeekAction,
  pinProductionPlanProjectAction,
  unpinProductionPlanProjectAction,
  updateProductionPlanManualHoursAction,
  finalizeProductionPlanAction,
} from "@/app/(actions)/productionPlanActions";
import { getDateInfoForMonth, todayYearMonth } from "@/lib/dateUtils";
import { PRODUCTION_PLAN_WEEKLY_CAPACITY } from "@/lib/constants";
import type { ProductionPlanWeek, ProductionPlanRow } from "@/lib/data";
import type { Project, PublicUser } from "@/lib/types";

// Abeer, 2026-11-29 (round 2): "it should be like as soon as users fills
// hour in thier timesheets it should be visible there... real time
// connected... but only those which are not submitted only them which
// are added by users in their grid will be visible here" — this page no
// longer stores admin-typed numbers. Every cell is a live read of each
// employee's own unsubmitted timesheet hours for the clicked week,
// refetched fresh every time the week is opened or manually refreshed.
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
    await loadWeek(monday);
  }

  function backToCalendar() {
    setWeekStart(null);
    setWeek(null);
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

  // Abeer, 2026-11-29: "when that project is added, superadmins and
  // admins can add the hours as well to the emp so make that enable" —
  // optimistic local update first (so it doesn't feel laggy), then saved;
  // getProductionPlanWeek never lets this override a real live entry, so
  // there's no risk of an admin's number silently hiding an employee's own.
  const [, startSaveTransition] = useTransition();
  function handleManualHoursChange(projectId: string, employeeId: string, hours: number) {
    setWeek((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r.projectId === projectId ? { ...r, entries: { ...r.entries, [employeeId]: hours } } : r
        ),
      };
    });
    if (!weekStart) return;
    startSaveTransition(async () => {
      const result = await updateProductionPlanManualHoursAction(weekStart, projectId, employeeId, hours);
      if (!result.success) toast.error(result.error ?? "Could not save.");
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
    return r.label ?? "Row";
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
            <button
              onClick={() => loadWeek(weekStart)}
              disabled={loading}
              className="btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs sm:text-sm"
              title="Refresh — pulls each employee's latest unsubmitted timesheet hours"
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
              title="Email the complete current grid as a snapshot"
            >
              <FaPaperPlane className="h-3 w-3" /> {finalizing ? "Sending…" : "Finalize Planning"}
            </button>
          </div>
        </div>
        <p className="hidden sm:block text-xs text-muted mb-1.5">
          Live from everyone&apos;s own Timesheet grid — not-yet-submitted hours only; once a day is submitted, it
          drops off this view.
        </p>

        {loading || !week ? (
          <div className="glass p-10 text-center text-muted">Loading…</div>
        ) : (
          <>
            <div className="mb-1.5 max-w-md">
              <SearchableProjectSelect projects={projects} onSelectProject={handlePinProject} addedProjectIds={pinnedProjectIds} />
            </div>
            {/* Abeer, 2026-11-29 (round 3): "make this a complete width
                page and responsive across all screens and devices...
                right now its not showing properly" — the root cause was
                `border-collapse` combined with `sticky` cells, a known
                broken pairing (sticky cells lose/duplicate borders and
                don't fully cover what scrolls under them). Switched to
                the same plain divide-y + solid-background-sticky pattern
                already proven elsewhere in this app (e.g.
                LeaveOverviewClient's table) — no border-collapse, and
                `glass !p-0` + `overflow-x-auto` already makes this
                naturally full-width and horizontally scrollable on any
                screen size, same as every other data table in the app. */}
            {/* Abeer, 2026-11-29 (round 5): "the inside grid of that
                production planning page... no scrolling" — rows shrunk
                (py-2/py-2.5 -> py-1) so every always-shown category +
                project row fits in noticeably less height, and the panel
                now caps its own height and scrolls internally
                (overflow-y-auto + sticky header) instead of ever pushing
                the whole page past one screen — same pattern the
                Timesheet grid itself already uses for a tall grid. */}
            {/* Abeer, 2026-11-29 (round 6): "make the length fix
                completely so that not scrolling up and below" — every
                row shrunk again (py-1 -> py-0.5, uniform text-[11px]
                instead of scaling up on larger screens) and the panel's
                own height allowance widened (less height reserved for
                the now much shorter header above it) so the real content
                height comfortably clears it instead of just barely
                missing and still triggering the internal scrollbar. */}
            <div className="glass !p-0 overflow-hidden w-full">
              <div className="overflow-auto scrollbar-x-thin scrollbar-y-thin max-h-[calc(100vh-10rem)]">
                <table className="w-full text-[11px] sm:text-xs">
                  <thead className="bg-gray-50 text-left text-[10px] uppercase tracking-wide text-muted sticky top-0 z-20">
                    <tr>
                      <th className="px-2 py-1 sticky left-0 bg-gray-50 z-30 min-w-[150px] sm:min-w-[200px]">
                        Projects Tag
                      </th>
                      {employees.map((emp) => (
                        <th key={emp.id} className="px-1.5 py-1 text-center min-w-[52px] sm:min-w-[64px]">
                          {emp.name}
                        </th>
                      ))}
                      <th className="px-2 py-1 text-center">Total</th>
                      <th className="px-1 py-1"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {week.rows.length === 0 ? (
                      <tr>
                        <td colSpan={employees.length + 3} className="px-4 py-4 text-center text-muted">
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
                        return (
                          <tr key={r.key} className={isPinnedAwaitingHours ? "bg-amber-50/70" : undefined}>
                            <td
                              className={`px-2 py-0.5 font-medium whitespace-nowrap sticky left-0 z-10 ${
                                isPinnedAwaitingHours ? "bg-amber-50/70" : "bg-white"
                              }`}
                            >
                              {rowLabel(r)}
                              {isPinnedAwaitingHours && (
                                <span className="ml-1.5 text-[10px] font-normal text-amber-700">(awaiting hours)</span>
                              )}
                            </td>
                            {employees.map((emp) => {
                              const isLive = r.liveEmployeeIds.includes(emp.id);
                              // Abeer, 2026-11-29: "when that project is
                              // added, superadmins and admins can add the
                              // hours as well to the emp so make that
                              // enable" — editable for any project row's
                              // cell that isn't already live from the
                              // employee's own timesheet; category rows
                              // (Sick Leave, Annual/Earned Leave, etc.)
                              // stay read-only always, they're real
                              // approved-leave data, not a plan.
                              if (r.projectId && !isLive) {
                                return (
                                  <td key={emp.id} className="px-0.5 py-0.5 text-center">
                                    <input
                                      type="number"
                                      step="0.25"
                                      min={0}
                                      defaultValue={r.entries[emp.id] || ""}
                                      onBlur={(e) => {
                                        const hours = e.target.value.trim() === "" ? 0 : Number(e.target.value);
                                        handleManualHoursChange(r.projectId as string, emp.id, hours);
                                      }}
                                      className="w-11 text-center rounded px-1 py-0.5 text-[11px] glass-input no-spinner"
                                    />
                                  </td>
                                );
                              }
                              return (
                                <td key={emp.id} className="px-1.5 py-0.5 text-center" title={isLive ? "From this employee's own timesheet" : undefined}>
                                  {r.entries[emp.id] ? r.entries[emp.id] : <span className="text-gray-300">—</span>}
                                </td>
                              );
                            })}
                            <td className="px-2 py-0.5 text-center font-semibold">{total || "—"}</td>
                            <td className="px-1 py-0.5 text-center">
                              {isPinnedAwaitingHours && (
                                <button
                                  onClick={() => handleUnpinProject(r.projectId as string)}
                                  title="Remove this pinned (empty) row"
                                  className="text-red-600 hover:text-red-700"
                                >
                                  <FaTrash className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                    <tr className="bg-amber-50 font-semibold">
                      <td className="px-2 py-0.5 sticky left-0 bg-amber-50 z-10">Total</td>
                      {employees.map((emp) => (
                        <td key={emp.id} className="px-1.5 py-0.5 text-center">
                          {employeeTotals[emp.id] || 0}
                        </td>
                      ))}
                      <td></td>
                      <td></td>
                    </tr>
                    <tr className="bg-gray-100 font-semibold">
                      <td className="px-2 py-0.5 sticky left-0 bg-gray-100 z-10">Availability</td>
                      {employees.map((emp) => {
                        const avail = PRODUCTION_PLAN_WEEKLY_CAPACITY - (employeeTotals[emp.id] || 0);
                        return (
                          <td key={emp.id} className={`px-1.5 py-0.5 text-center ${avail < 0 ? "text-red-600" : ""}`}>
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

      {/* Abeer, 2026-11-29 (round 4): "make that calender fit in a
          single screen so that not to scroll" — aspect-square cells
          scaled with the full-width container (previous round's
          "complete width page" fix), which made each cell huge and
          pushed the whole calendar past one screen's height. Fixed,
          compact cell height instead (doesn't grow with container
          width) while the card itself still stays full-width. */}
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
