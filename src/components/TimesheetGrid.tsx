"use client";

import { useMemo, useState, useCallback, useRef } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  FaChevronLeft,
  FaChevronRight,
  FaChevronDown,
  FaCalendarDay,
  FaCheck,
  FaTrash,
  FaUserAlt,
  FaUmbrella,
  FaPlane,
  FaExclamationTriangle,
} from "react-icons/fa";
import type { Project, ProjectScope } from "@/lib/types";
import { buildProjectDisplayName } from "@/lib/projectNaming";
import type { DateInfo } from "@/lib/dateUtils";
import { canSubmitDay, computeDailyOvertime, computeDailyRegular, hasRequiredComment, hasCommentMismatch, isWeekUnlocked } from "@/lib/timesheetMath";
import { isWeekend } from "@/lib/dateUtils";
import { FaLock } from "react-icons/fa";
import {
  updateTimesheetCellAction,
  submitDayAction,
  addProjectRowAction,
  deleteOwnProjectEntriesAction,
  updateRowCommentAction,
  type CellTarget,
} from "@/app/(actions)/timesheetActions";
import { MONTH_NAMES } from "@/lib/dateUtils";
import { toast, confirmToast } from "@/lib/toast";
import SearchableProjectSelect from "@/components/SearchableProjectSelect";
import CommentModal, { type CommentRow } from "@/components/CommentModal";
import { categoryDisplayLabel, PTO_SINGLE_DAY_CAP, SPECIAL_VACATION_BANKING_CATEGORY, SYSTEM_MANAGED_CATEGORIES } from "@/lib/constants";
import { FaCommentAlt } from "react-icons/fa";

export interface GridEntryValue {
  hours: number;
  comment: string;
  // v3 (supabase_patch_27) — set when an approved leave request auto-filled
  // this cell (see syncTimesheetForApprovedLeave in leaveActions.ts).
  // Locks just this one category cell on this one date — independent of
  // the whole-day submitted_days lock below — so project-hour rows on the
  // same date stay editable.
  lockedByLeaveRequestId?: string | null;
}

interface RowDef {
  key: string; // 'p:<id>' or 'c:<category>'
  label: string;
  target: CellTarget;
}

interface HoveredComment {
  anchorRect: DOMRect;
  label: string;
  date: string;
  text: string;
}

/**
 * A project-row comment is stored as a JSON array of {hours, category,
 * detail?} breakdowns (written by CommentModal's structured form); a
 * category-row comment is plain free text. Render either as one readable
 * line for a tooltip/caption instead of showing raw JSON.
 */
function summarizeCommentForTooltip(comment: string | undefined): string {
  if (!comment) return "";
  const trimmed = comment.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .map((row: { hours?: number; category?: string; detail?: string }) => {
            const parts = [row.category, row.hours != null ? `${row.hours}h` : null, row.detail].filter(
              Boolean
            );
            return parts.join(" — ");
          })
          .join("; ");
      }
    } catch {
      // not valid JSON — fall through to showing it as plain text below
    }
  }
  return trimmed;
}

function CommentHoverCard({
  comment,
  onMouseEnter,
  onMouseLeave,
}: {
  comment: HoveredComment;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const width = Math.min(320, window.innerWidth - 16);
  const left = Math.min(
    Math.max(8, comment.anchorRect.left + comment.anchorRect.width / 2 - width / 2),
    window.innerWidth - width - 8
  );
  const top = comment.anchorRect.bottom + 8 + 180 < window.innerHeight
    ? comment.anchorRect.bottom + 8
    : Math.max(8, comment.anchorRect.top - 188);

  return createPortal(
    <div
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ position: "fixed", top, left, width, maxHeight: "min(280px, calc(100dvh - 16px))" }}
      className="z-[110] overflow-hidden rounded-lg glass-strong text-left"
    >
      <div className="border-b border-[color:var(--glass-border)] glass-inset px-3 py-2">
        <p className="truncate text-xs font-semibold text-foreground">{comment.label}</p>
        <p className="text-[11px] text-muted">{comment.date}</p>
      </div>
      <div className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-xs leading-relaxed text-foreground">
        {comment.text}
      </div>
    </div>,
    document.body
  );
}

export default function TimesheetGrid({
  projects,
  selectableProjects,
  categories,
  dateInfo,
  entriesByDate,
  submittedDates,
  year,
  month,
  readOnly,
  employeeLabel,
  specialVacationHoursYear,
  specialVacationBankedYear,
  onMonthChange,
  projectTaskMap,
  projectScopeNames,
  scopes,
  isConsultant,
  weekGateOpenThrough,
}: {
  projects: Project[];
  // v3.0 (supabase_patch_12): the subset of `projects` this viewer may add
  // as a NEW row (see lib/projectVisibility.ts). Optional — every caller
  // that doesn't pass it (read-only Reports/admin views, which hide the
  // picker entirely anyway) keeps showing the full `projects` list, same
  // as before this field existed.
  selectableProjects?: Project[];
  categories: string[];
  dateInfo: DateInfo[];
  entriesByDate: Record<string, Record<string, GridEntryValue>>;
  submittedDates: string[];
  year: number;
  month: number;
  readOnly: boolean;
  employeeLabel?: string;
  // Mirrors v1's /timesheet route: "Special Vacation" hours on this card
  // are a YEAR-TO-DATE total (Jan 1 - Dec 31 of the viewed year), queried
  // server-side independent of the month being viewed — NOT derived from
  // entriesByDate, which only covers the current month. Optional because
  // the read-only grid embedded in Reports/admin views doesn't fetch this.
  specialVacationHoursYear?: number;
  specialVacationBankedYear?: number;
  // Lets the embedding page own month/year navigation instead of the grid
  // building its own URL from window.location — required wherever the page
  // has other state in the query string (e.g. Reports' ?employee=...) that
  // a bare `?month=&year=` URL would otherwise silently drop.
  onMonthChange?: (month: number, year: number) => void;
  // v3.0: project_id -> its scope-filtered task names (see lib/taxonomy.ts
  // buildProjectTaskMap), computed once server-side. Optional — every
  // existing caller that doesn't pass it keeps CommentModal's original
  // flat COMMENT_CATEGORIES behavior (see CommentModal's own fallback).
  projectTaskMap?: Record<string, string[]>;
  // v3.0 (supabase_patch_9/13): project_id -> scope name(s), for the
  // "Project Selection" picker's category filter (see lib/taxonomy.ts
  // buildProjectScopeNameMap) — replaces filtering by the old flat
  // project_type. Both optional; omitting either keeps
  // SearchableProjectSelect's original project_type-based filter.
  projectScopeNames?: Record<string, string[]>;
  scopes?: ProjectScope[];
  // Abeer, 2026-12-02: "completely open... no 7.75 rule, no overtime...
  // no comment should be there... remove that week lock logic as well" —
  // a Consultant's timesheet is hours + project + submit only. categories
  // is already passed as [] for a consultant (see timesheet/page.tsx), so
  // this flag only needs to strip the remaining weekday-employee-specific
  // rules (7.75 floor, overtime, week lock, mandatory comment) that don't
  // depend on categories existing.
  isConsultant?: boolean;
  // Abeer, 2026-12-02: "open the november as well completely and till
  // december this week then it will be normal from them as well" — when
  // set (Super Admin only, see timesheet/page.tsx), every date on or
  // before this "yyyy-MM-dd" bypasses the week-gate entirely, genuinely
  // open/editable rather than locked behind a fake submission. Undefined
  // for anyone else, so the normal gate applies unchanged.
  weekGateOpenThrough?: string;
}) {
  const router = useRouter();
  const [localData, setLocalData] = useState(entriesByDate);
  // Bumped per-cell only when a comment-modal save overwrites that cell's
  // hours (not on every direct keystroke) — forces the uncontrolled hours
  // <input> below to remount and pick up the new defaultValue, since React
  // won't otherwise refresh defaultValue on an already-mounted input.
  const [commentSyncVersion, setCommentSyncVersion] = useState<Record<string, number>>({});
  const [locked, setLocked] = useState(new Set(submittedDates));
  const [pendingCell, setPendingCell] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // 2026-12-07: "when i submit shows me error but i simply submit that day"
  // — a cell's 600ms debounced save could still be in flight when Submit
  // is clicked right after typing; it would then land AFTER submitDayAction
  // already locked the day, get rejected as "locked and cannot be edited",
  // and pop an error toast right alongside the submit success toast. Keeps
  // the latest not-yet-saved args per cell so handleSubmitDay can flush
  // them for real (awaited) before submitting, instead of letting the
  // debounce fire on its own after the lock exists.
  const pendingCellArgs = useRef<
    Record<string, { target: CellTarget; date: string; hours: number; comment: string }>
  >({});
  const [addingProject, setAddingProject] = useState(false);
  const [categoryRowsExpanded, setCategoryRowsExpanded] = useState(false);
  const [commentTarget, setCommentTarget] = useState<{
    rowKey: string;
    target: CellTarget;
    date: string;
  } | null>(null);
  const [hoveredComment, setHoveredComment] = useState<HoveredComment | null>(null);
  const commentHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showCommentHover(event: ReactMouseEvent<HTMLButtonElement>, label: string, date: string, text: string) {
    if (commentHoverTimer.current) clearTimeout(commentHoverTimer.current);
    setHoveredComment({ anchorRect: event.currentTarget.getBoundingClientRect(), label, date, text });
  }

  function dismissCommentHoverSoon() {
    if (commentHoverTimer.current) clearTimeout(commentHoverTimer.current);
    commentHoverTimer.current = setTimeout(() => setHoveredComment(null), 180);
  }

  function keepCommentHover() {
    if (commentHoverTimer.current) clearTimeout(commentHoverTimer.current);
  }

  function openComment(rowKey: string, target: CellTarget, date: string) {
    if (commentHoverTimer.current) clearTimeout(commentHoverTimer.current);
    setHoveredComment(null);
    setCommentTarget({ rowKey, target, date });
  }
  const projectsById = useMemo(() => {
    const map: Record<string, Project> = {};
    for (const p of projects) map[p.id] = p;
    return map;
  }, [projects]);

  const [addedProjectIds, setAddedProjectIds] = useState<Set<string>>(() => {
    const ids = new Set<string>();
    for (const dayEntries of Object.values(entriesByDate)) {
      for (const key of Object.keys(dayEntries)) {
        if (key.startsWith("p:")) ids.add(key.slice(2));
      }
    }
    return ids;
  });

  const rows: RowDef[] = useMemo(() => {
    const projectRows: RowDef[] = [...addedProjectIds]
      .map((id) => projectsById[id])
      .filter((p): p is Project => !!p)
      .map((p) => ({
        key: `p:${p.id}`,
        label: buildProjectDisplayName(p),
        target: { projectId: p.id, category: null },
      }));
    const categoryRows: RowDef[] = categories
      .filter((_, index) => categoryRowsExpanded || index === 0)
      .map((c) => ({
      key: `c:${c}`,
      label: categoryDisplayLabel(c),
      target: { projectId: null, category: c },
    }));
    return [...projectRows, ...categoryRows];
  }, [addedProjectIds, projectsById, categories, categoryRowsExpanded]);

  async function handleAddProject(projectId: string) {
    if (!projectId || addedProjectIds.has(projectId)) return;
    setAddingProject(true);
    setAddedProjectIds((prev) => new Set(prev).add(projectId));
    const firstDateOfMonth = dateInfo[0]?.date;
    if (firstDateOfMonth) {
      const result = await addProjectRowAction(projectId, firstDateOfMonth);
      if (!result.success) {
        toast.error(result.error ?? "Could not add project row.");
      } else {
        setLocalData((prev) => ({
          ...prev,
          [firstDateOfMonth]: {
            ...prev[firstDateOfMonth],
            [`p:${projectId}`]: prev[firstDateOfMonth]?.[`p:${projectId}`] ?? { hours: 0, comment: "" },
          },
        }));
      }
    }
    setAddingProject(false);
  }

  async function handleRemoveProject(projectId: string) {
    const confirmed = await confirmToast(
      "Are you sure you want to remove this project and all its hours for this month from your timesheet?",
      { confirmLabel: "Remove" }
    );
    if (!confirmed) return;
    await deleteOwnProjectEntriesAction({ projectId, category: null });
    toast.success("Project row removed.");
    setAddedProjectIds((prev) => {
      const next = new Set(prev);
      next.delete(projectId);
      return next;
    });
    setLocalData((prev) => {
      const next: typeof prev = {};
      const removedKey = `p:${projectId}`;
      for (const [date, dayEntries] of Object.entries(prev)) {
        const rest = Object.fromEntries(
          Object.entries(dayEntries).filter(([key]) => key !== removedKey)
        );
        next[date] = rest;
      }
      return next;
    });
  }

  const rowCommentTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  /**
   * Row-level "Add a comment for this project" input, matching v1's plain
   * text box at the end of each project row (separate from the per-day
   * "C" comment button). Unlike v1's version, this never touches an
   * entry's hours — it only ever updates the comment column server-side
   * (see updateRowCommentAction).
   */
  function handleRowCommentChange(projectId: string, comment: string) {
    if (rowCommentTimers.current[projectId]) {
      clearTimeout(rowCommentTimers.current[projectId]);
    }
    rowCommentTimers.current[projectId] = setTimeout(async () => {
      const firstDateOfMonth = dateInfo[0]?.date;
      if (!firstDateOfMonth) return;
      const result = await updateRowCommentAction(projectId, firstDateOfMonth, comment);
      if (!result.success) {
        toast.error(result.error ?? "Failed to save comment.");
      }
    }, 600);
  }

  // Abeer, 2026-12-02: Special Vacation Banking's own cell keeps its real
  // -4/-7.75 value (see localData), but it's excluded from this sum —
  // every overtime/regular/submit-gate calculation below reads from here,
  // and netting the banking offset in would cancel out genuine project
  // hours logged the same day. See SPECIAL_VACATION_BANKING_CATEGORY's own
  // comment in lib/constants.ts.
  const dailyTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    const bankingRowKey = `c:${SPECIAL_VACATION_BANKING_CATEGORY}`;
    for (const d of dateInfo) {
      const dayEntries = localData[d.date] ?? {};
      let sum = 0;
      for (const [key, v] of Object.entries(dayEntries)) {
        if (key === bankingRowKey) continue;
        sum += v.hours || 0;
      }
      totals[d.date] = sum;
    }
    return totals;
  }, [localData, dateInfo]);

  // v1's "Daily Total" row (and everything summed from it — Month Total,
  // Week Total, Avg Daily) displays the REGULAR-hours-only value
  // (min(total, 7.75) on weekdays, 0 on weekends) — not the raw sum.
  // Overtime is tracked entirely separately (see overtimeTotal below), so
  // summing the raw total here would double it into both figures and show
  // a different "Daily Total" number than v1 whenever someone logs
  // overtime. dailyTotals (raw) is still used for the submit-button gate
  // and row-level math below, which v1 computes from the raw total too.
  const dailyRegularTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const d of dateInfo) {
      totals[d.date] = computeDailyRegular(d.date, dailyTotals[d.date] ?? 0);
    }
    return totals;
  }, [dailyTotals, dateInfo]);

  // v1 genuinely shows TWO different "total" numbers on this page, and
  // they are not the same figure:
  //  - The grid's own "Daily Totals" row footer cell (#grand-total) is the
  //    RAW, uncapped sum of every hour logged all month (literally
  //    `project_totals.values()|sum` server-side, recomputed client-side
  //    from the raw .project-total row cells — never capped at 7.75).
  //  - The separate "Summary" card's "Month Total" (#month-total) IS
  //    capped — computed from the .daily-total cells, which cap each
  //    weekday at 7.75 and zero out weekends.
  // Conflating these into one number is what made the grid's total look
  // "wrong" compared to v1.
  const grandTotal = useMemo(
    () => Object.values(dailyTotals).reduce((s, v) => s + v, 0),
    [dailyTotals]
  );

  const monthlyTotal = useMemo(
    () => Object.values(isConsultant ? dailyTotals : dailyRegularTotals).reduce((s, v) => s + v, 0),
    [dailyRegularTotals, dailyTotals, isConsultant]
  );

  const overtimeTotal = useMemo(() => {
    return dateInfo.reduce(
      (s, d) => s + computeDailyOvertime(d.date, dailyTotals[d.date] ?? 0),
      0
    );
  }, [dateInfo, dailyTotals]);

  // Category breakdown for Photo Metric Cards
  const categoryHours = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const dayEntries of Object.values(localData)) {
      for (const [key, val] of Object.entries(dayEntries)) {
        if (key.startsWith("c:")) {
          const cat = key.slice(2);
          totals[cat] = (totals[cat] ?? 0) + (val.hours || 0);
        }
      }
    }
    return totals;
  }, [localData]);

  // Abeer, 2026-12-02: "if its a sick day leave show that as red colour,
  // statutory holiday orange, normal submit day green, annual/earned
  // leave blue, unpaid leave red ... see if its annual earned leave the
  // complete column of that date should be marked with that colour and
  // make those colours very dark ... normal days make the white colour
  // only and weekend as light red so that sick days are dark red
  // appearing properly" — one shared map/helper so the SAME class string
  // colors both the date header AND every data-row cell for that date
  // (the whole column, not just the header), identically across every
  // surface this grid renders on (Timesheet, Reports, Admin view). Only
  // meaningful once the day is actually locked; priority order (when more
  // than one of these happens to land on the same date) is company-wide
  // holiday first, then the two red categories, then annual.
  const LEAVE_COLUMN_COLORS: Record<string, string> = {
    "Statutory holiday": "text-orange-900 bg-orange-200 dark:text-orange-100 dark:bg-orange-900/60",
    "Sick Leave": "text-red-900 bg-red-200 dark:text-red-100 dark:bg-red-900/60",
    "Unpaid Leave": "text-red-900 bg-red-200 dark:text-red-100 dark:bg-red-900/60",
    "Annual/Earned Leave": "text-blue-900 bg-blue-200 dark:text-blue-100 dark:bg-blue-900/60",
  };
  const NORMAL_SUBMITTED_COLUMN_COLOR = "text-emerald-800 bg-emerald-100 dark:text-emerald-100 dark:bg-emerald-900/40";
  function leaveColumnColorForDate(date: string): string | null {
    const dayEntries = localData[date] ?? {};
    for (const category of ["Statutory holiday", "Sick Leave", "Unpaid Leave", "Annual/Earned Leave"]) {
      if ((dayEntries[`c:${category}`]?.hours ?? 0) !== 0) return LEAVE_COLUMN_COLORS[category];
    }
    return null;
  }

  const ptoHours = categoryHours["PTO"] ?? 0;
  const ptoBankedHours = categoryHours["PTO BANKING"] ?? 0;
  const ptoSum = ptoHours + ptoBankedHours;

  const vacationHours = categoryHours["Annual/Earned Leave"] ?? 0;

  // Prefer the server-supplied year-to-date totals (matches v1 exactly);
  // fall back to the month-scoped figure only when the caller didn't pass
  // them (the read-only grid embedded in Reports/admin views).
  const specialVacationHours = specialVacationHoursYear ?? categoryHours["Special Vacation"] ?? 0;
  const specialVacationBankedHours =
    specialVacationBankedYear ?? categoryHours["Special Vacation Banking"] ?? 0;
  const specialVacationTotal = specialVacationHours + specialVacationBankedHours;

  // Mirrors v1's updateSummary() exactly: "Week Total" is simply the sum
  // of the LAST 7 days in the currently-viewed month's grid (dailyTotals
  // .slice(-7)) — not a lookup of "this calendar week" by today's date.
  const currentWeekTotal = useMemo(() => {
    const dates = dateInfo.map((d) => d.date);
    const lastWeekDates = dates.slice(-7);
    // Abeer, 2026-12-02: "no 7.75 rule, no overtime" — a Consultant's
    // totals are the raw hours logged, never capped at 7.75/day.
    const totals = isConsultant ? dailyTotals : dailyRegularTotals;
    return lastWeekDates.reduce((s, d) => s + (totals[d] ?? 0), 0);
  }, [dateInfo, dailyRegularTotals, dailyTotals, isConsultant]);

  // Mirrors v1 exactly: avgDaily = monthTotal / (total number of days in
  // the month, i.e. every day column) — not divided by only the days
  // that actually have hours logged.
  const avgDailyHours = useMemo(() => {
    return dateInfo.length > 0 ? monthlyTotal / dateInfo.length : 0;
  }, [monthlyTotal, dateInfo]);

  // "Finish last week before starting a new one": a weekday is editable
  // only once every weekday of the immediately preceding Mon-Fri week has
  // been submitted. submittedDates (the full set passed in, including the
  // page's lookback window before the visible month) is what makes this
  // correct even for the first week of a month, whose preceding week can
  // fall in the previous month.
  // Shared by weekUnlockedByDate below and shouldShowSubmitButton further
  // down, so the two bypasses (Consultant; Super Admin's dated exemption)
  // can never drift apart from the real week-gate check.
  const isWeekGateOpen = useCallback(
    (date: string): boolean => {
      // Abeer, 2026-12-02: "remove that week lock logic as well" —
      // Consultants never need to finish last week before starting a new
      // one.
      if (isConsultant) return true;
      // Abeer, 2026-12-02: "open the november as well completely and till
      // december this week then it will be normal from them as well" —
      // Super Admin only, see weekGateOpenThrough's own doc comment above.
      if (weekGateOpenThrough && date <= weekGateOpenThrough) return true;
      return isWeekUnlocked(date, locked);
    },
    [isConsultant, weekGateOpenThrough, locked]
  );

  const weekUnlockedByDate = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const d of dateInfo) {
      map[d.date] = isWeekGateOpen(d.date);
    }
    return map;
  }, [dateInfo, isWeekGateOpen]);

  const rowTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const row of rows) {
      let sum = 0;
      for (const dayEntries of Object.values(localData)) {
        sum += dayEntries[row.key]?.hours ?? 0;
      }
      totals[row.key] = sum;
    }
    return totals;
  }, [rows, localData]);

  const handleCellChange = useCallback(
    (rowKey: string, target: CellTarget, date: string, hours: number, comment: string) => {
      setLocalData((prev) => ({
        ...prev,
        [date]: { ...prev[date], [rowKey]: { hours, comment } },
      }));

      const debounceKey = `${rowKey}|${date}`;
      pendingCellArgs.current[debounceKey] = { target, date, hours, comment };
      if (debounceTimers.current[debounceKey]) {
        clearTimeout(debounceTimers.current[debounceKey]);
      }
      debounceTimers.current[debounceKey] = setTimeout(async () => {
        delete debounceTimers.current[debounceKey];
        delete pendingCellArgs.current[debounceKey];
        setPendingCell(debounceKey);
        const result = await updateTimesheetCellAction(target, date, hours, comment);
        setPendingCell(null);
        if (!result.success) {
          toast.error(result.error ?? "Failed to save cell.");
        }
      }, 600);
    },
    []
  );

  // Awaits every still-pending debounced cell save for this date so Submit
  // never races ahead of a save already queued up — the save genuinely
  // lands before the day gets locked, instead of landing after and being
  // rejected with a stray "locked" error toast.
  async function flushPendingCellSaves(date: string) {
    const suffix = `|${date}`;
    const keys = Object.keys(pendingCellArgs.current).filter((k) => k.endsWith(suffix));
    if (keys.length === 0) return;
    await Promise.all(
      keys.map(async (key) => {
        clearTimeout(debounceTimers.current[key]);
        delete debounceTimers.current[key];
        const args = pendingCellArgs.current[key];
        delete pendingCellArgs.current[key];
        if (!args) return;
        const result = await updateTimesheetCellAction(args.target, args.date, args.hours, args.comment);
        if (!result.success) {
          toast.error(result.error ?? "Failed to save cell.");
        }
      })
    );
  }

  /**
   * Validates a raw hours input exactly like v1's updateTimesheet() before
   * any save happens:
   *  1. PTO / PTO BANKING cells are hard-capped at 4.00h — over that, the
   *     value is rejected (never saved) and the caller should restore the
   *     previous value.
   *  2. Every cell must be a multiple of 0.25 — anything else is rejected
   *     and the caller should clear the cell.
   * Returns null if the value is valid, otherwise a reason string the
   * caller uses to show the right toast.
   */
  function validateHoursInput(
    target: CellTarget,
    hours: number
  ): "pto-cap" | "quarter-hour" | "pto-sign" | "pto-banking-sign" | null {
    if (!Number.isFinite(hours)) return "quarter-hour";
    const categoryKey = (target.category ?? "").trim().toUpperCase();
    if ((categoryKey === "PTO" || categoryKey === "PTO BANKING") && Math.abs(hours) > PTO_SINGLE_DAY_CAP) {
      return "pto-cap";
    }
    // 2026-12-07: "User can only input positive hours in PTO and negative
    // hours (banked) in PTO banking. This will prevent accidental
    // incorrect inputs." 0 is still allowed through either check — that's
    // just clearing the cell, not a wrong-sign entry.
    if (categoryKey === "PTO" && hours < 0) {
      return "pto-sign";
    }
    if (categoryKey === "PTO BANKING" && hours > 0) {
      return "pto-banking-sign";
    }
    // Guard against floating-point error the same way v1 does (0.001 tolerance).
    if (Math.abs(hours % 0.25) > 0.001 && Math.abs((hours % 0.25) - 0.25) > 0.001) {
      return "quarter-hour";
    }
    return null;
  }

  /**
   * True when any project row on this date has hours that no longer match
   * the sum of its own saved comment breakdown (see hasCommentMismatch) —
   * e.g. the cell was edited directly after a structured comment was
   * already saved for it. Both numbers must agree before the day submits.
   */
  function dayHasCommentMismatch(date: string): boolean {
    const dayEntries = localData[date] ?? {};
    for (const row of rows) {
      if (!row.target.projectId) continue; // categories use plain-text comments, no breakdown to compare
      const entry = dayEntries[row.key];
      if (!entry) continue;
      if (hasCommentMismatch(entry.hours, entry.comment)) return true;
    }
    return false;
  }

  /**
   * Mirrors v1's updateSubmitButtons() exactly, plus one rule v1 never had
   * to handle (structured comments didn't exist as a separate editable
   * number back then): the Submit button is only shown (not just enabled)
   * when the day genuinely qualifies —
   *  - Weekend: any hours logged at all (i.e. computed overtime > 0).
   *  - Weekday: daily total >= 7.75 hours AND every project row with
   *    hours > 0 that day has a saved, non-empty comment.
   *  - Either case: no project row's hours may disagree with its own
   *    saved comment breakdown's total.
   * Already-submitted (locked) days never show the button.
   */
  function shouldShowSubmitButton(date: string): boolean {
    if (locked.has(date)) return false;
    // Abeer, 2026-12-02: "no 7.75 rule, no overtime... only they'll put
    // the hours and they will submit it... submit logic should be there"
    // — a Consultant's day only needs any hours logged at all, no week
    // lock, no comment requirement.
    if (isConsultant) return (dailyTotals[date] ?? 0) > 0;
    if (!isWeekGateOpen(date)) return false;
    if (dayHasCommentMismatch(date)) return false;
    const dailyTotal = dailyTotals[date] ?? 0;
    // Abeer, 2026-12-02: "fix this for weekends ... only if in special
    // vacation cases" — a locked Special Vacation Banking entry sets the
    // real floor for the day (the banked amount itself), on both weekdays
    // AND weekends, same rule canSubmitDay enforces server-side.
    const bankingHours = Math.abs(localData[date]?.[`c:${SPECIAL_VACATION_BANKING_CATEGORY}`]?.hours ?? 0);

    if (bankingHours === 0 && isWeekend(date)) {
      return computeDailyOvertime(date, dailyTotal) > 0;
    }

    if (!canSubmitDay(date, dailyTotal, bankingHours).ok) return false;

    if (isWeekend(date)) return true; // banking floor already satisfied above; no comment requirement on weekends

    const dayEntries = localData[date] ?? {};
    for (const row of rows) {
      if (!row.target.projectId) continue; // categories never require a comment
      // 2026-12-07: "For Super admin projects, dont make comments
      // mandatory to be able to submit" — same exemption as categories.
      if (isFreeTextCommentProject(row.target.projectId)) continue;
      const entry = dayEntries[row.key];
      if (!entry || entry.hours <= 0) continue;
      if (!hasRequiredComment(entry.comment)) return false;
    }
    return true;
  }

  // 2026-12-03: "comments would be only input box rather any fixed set of
  // comments" — a Super Admin-category project (identified by its linked
  // "Super Admin" scope, via projectScopeNames — see projectCategories.ts)
  // gets the plain free-text comment box instead of the structured
  // hours/category breakdown every other project row uses.
  function isFreeTextCommentProject(projectId: string | undefined): boolean {
    if (!projectId) return false;
    return !!projectScopeNames?.[projectId]?.includes("Super Admin");
  }

  /**
   * Structured comment save for a REAL PROJECT row — mirrors v1's
   * saveCommentFromModal(): the grid cell's hours are REPLACED with the
   * sum of the modal's rows (not merged, not added), and the breakdown is
   * stored as a JSON string in the comment column.
   */
  async function handleSaveStructuredComment(rows: CommentRow[], totalHours: number) {
    if (!commentTarget) return;
    const { rowKey, target, date } = commentTarget;
    const commentJSON = JSON.stringify(rows);
    setLocalData((prev) => ({
      ...prev,
      [date]: { ...prev[date], [rowKey]: { hours: totalHours, comment: commentJSON } },
    }));
    const syncKey = `${rowKey}|${date}`;
    setCommentSyncVersion((prev) => ({ ...prev, [syncKey]: (prev[syncKey] ?? 0) + 1 }));
    const result = await updateTimesheetCellAction(target, date, totalHours, commentJSON);
    if (!result.success) {
      toast.error(result.error ?? "Failed to save comment.");
    } else {
      toast.success("Comment saved.");
    }
    setCommentTarget(null);
  }

  /**
   * Plain free-text comment save for a SPECIAL CATEGORY row — mirrors
   * v1's saveSimpleCommentFromModal(): only the comment text changes,
   * the cell's hours value is left exactly as it was.
   */
  async function handleSaveSimpleComment(text: string) {
    if (!commentTarget) return;
    const { rowKey, target, date } = commentTarget;
    const existingHours = localData[date]?.[rowKey]?.hours ?? 0;
    setLocalData((prev) => ({
      ...prev,
      [date]: { ...prev[date], [rowKey]: { hours: existingHours, comment: text } },
    }));
    const result = await updateTimesheetCellAction(target, date, existingHours, text);
    if (!result.success) {
      toast.error(result.error ?? "Failed to save comment.");
    } else {
      toast.success("Comment saved.");
    }
    setCommentTarget(null);
  }

  async function handleSubmitDay(date: string) {
    setSubmitting(date);
    await flushPendingCellSaves(date);
    const result = await submitDayAction(date);
    setSubmitting(null);
    if (result.success) {
      setLocked((prev) => new Set(prev).add(date));
      toast.success(`${date} submitted and locked.`);
    } else {
      toast.error(result.error ?? "Could not submit day.");
    }
  }

  function navigateMonth(delta: number) {
    let newMonth = month + delta;
    let newYear = year;
    if (newMonth > 12) {
      newMonth = 1;
      newYear++;
    } else if (newMonth < 1) {
      newMonth = 12;
      newYear--;
    }
    if (onMonthChange) {
      onMonthChange(newMonth, newYear);
      return;
    }
    // { scroll: false } + router.refresh(): same fix as Reports' month
    // navigation — without refresh(), Next's client router cache can serve
    // a stale RSC response for a month already visited this session (the
    // grid would show old/no data until a hard refresh); without
    // scroll:false, the page jumps back to the top on every click.
    router.push(`/timesheet?month=${newMonth}&year=${newYear}`, { scroll: false });
    router.refresh();
  }

  return (
    <div className="max-w-full space-y-6">
      {/* 1. Header Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            {employeeLabel ? `${employeeLabel}'s Timesheet` : "Timesheet"}
          </h1>
          <p className="text-muted text-sm">
            {MONTH_NAMES[month - 1]} {year}
            {readOnly && " · read-only"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"
            onClick={() => navigateMonth(-1)}
          >
            <FaChevronLeft className="h-3 w-3" /> Previous
          </button>
          <span className="glass px-4 py-1.5 text-sm font-medium">{MONTH_NAMES[month - 1]} {year}</span>
          <button
            className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"
            onClick={() => navigateMonth(1)}
          >
            Next <FaChevronRight className="h-3 w-3" />
          </button>
          {!readOnly && (
            <button
              className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"
              onClick={() => {
                const now = new Date();
                const nowMonth = now.getMonth() + 1;
                const nowYear = now.getFullYear();
                if (onMonthChange) {
                  onMonthChange(nowMonth, nowYear);
                  return;
                }
                router.push(`/timesheet?month=${nowMonth}&year=${nowYear}`, { scroll: false });
                router.refresh();
              }}
            >
              <FaCalendarDay className="h-3 w-3" /> Today
            </button>
          )}
        </div>
      </div>

      {/* 2. Timesheet Rules Box — Abeer, 2026-12-01: "make it static" (was
          collapsible on hover/click); always expanded now, content
          replaced with the updated rules wording. */}
      {!readOnly && isConsultant && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/90 px-4 py-3 text-sky-900 shadow-xs dark:border-sky-800/50 dark:bg-sky-950/40 dark:text-sky-100">
          <div className="flex items-center gap-2">
            <span className="text-base">💡</span>
            <h6 className="font-semibold text-sm">Timesheet Rules</h6>
          </div>
          <ul className="text-xs space-y-1.5 list-disc pl-4 mt-2.5 pt-2.5 border-t border-sky-200/60 dark:border-sky-800/40 text-sky-950 dark:text-sky-100">
            <li>Log your hours against a project and submit — no fixed daily minimum, no overtime.</li>
            <li>
              Enter time in <strong>15-minute steps</strong> (0.25, 0.5, 0.75).
            </li>
            <li>No comment is required. <strong>Submit daily</strong> — a submitted day is locked.</li>
          </ul>
        </div>
      )}
      {!readOnly && !isConsultant && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/90 px-4 py-3 text-sky-900 shadow-xs dark:border-sky-800/50 dark:bg-sky-950/40 dark:text-sky-100">
          <div className="flex items-center gap-2">
            <span className="text-base">💡</span>
            <h6 className="font-semibold text-sm">Timesheet Rules</h6>
          </div>

          <ul className="text-xs space-y-1.5 list-disc pl-4 mt-2.5 pt-2.5 border-t border-sky-200/60 dark:border-sky-800/40 text-sky-950 dark:text-sky-100">
            <li>
              Log <strong>7.75 hours</strong> every weekday, not counting the 45-minute lunch. You can&apos;t submit a
              day until it reaches 7.75.
            </li>
            <li>
              Enter time in <strong>15-minute steps</strong> (0.25, 0.5, 0.75).
            </li>
            <li>
              <strong>Late arrival or personal time off:</strong> log those hours as <strong>PTO</strong> for that
              day.
            </li>
            <li>
              <strong>Making up PTO later:</strong> on the day you make it up, log the extra hours on your project
              as usual, and enter the same hours as a <strong>negative</strong> under <strong>PTO Banking</strong>.
            </li>
            <li>
              <strong>Overtime:</strong> log the full day on the project (for example 7.75 + 2 = 9.75). Any hours on
              a Saturday or Sunday count as overtime.
            </li>
            <li>
              <strong>Leave:</strong> use the matching category (Earned Leave, Sick Leave or Statutory Holiday), and
              apply for it on the Leave page as well.
            </li>
            <li>
              <strong>Overhead</strong> is only for office-wide interruptions like a power cut or a celebration. Use{" "}
              <strong>Training / Research</strong> for learning time.
            </li>
            <li>
              <strong>Comments are mandatory</strong> on every project row. Say what you worked on, and keep the
              breakdown matching the hours.
            </li>
            <li>
              <strong>Submit daily.</strong> A submitted day is locked, so check it before you submit. If you need a
              correction, ask Anup.
            </li>
          </ul>

          {/* Abeer, 2026-12-02: "make sure to add that in the timesheet
              rule these colour coding" — once a day is submitted, its
              date header is colored by what's filled that day; shown the
              same way in Reports and Admin's read-only view too, since
              they render through this same grid. */}
          <div className="mt-2.5 pt-2.5 border-t border-sky-200/60 dark:border-sky-800/40 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 h-2.5 w-2.5 rounded-full bg-emerald-500" /> Submitted (normal day)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 h-2.5 w-2.5 rounded-full bg-orange-500" /> Statutory Holiday
            </span>
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 h-2.5 w-2.5 rounded-full bg-red-500" /> Sick / Unpaid Leave
            </span>
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 h-2.5 w-2.5 rounded-full bg-blue-500" /> Annual/Earned Leave
            </span>
          </div>
        </div>
      )}

      {/* 3. Single Row Metric Cards Panel (Shifted to Top) — Abeer,
          2026-12-02: "remove this from the timesheet of consultant as
          well" (Summary: Month Total/Week Total/Avg Daily) — none of
          these 4 cards apply to a Consultant (no categories, no 7.75 cap
          to summarize against), so the whole panel is skipped for them. */}
      {!isConsultant && (
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* 1. PTO Summary */}
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center gap-2 text-accent font-semibold text-sm pb-2.5 mb-2.5 border-b border-[color:var(--glass-border)]">
            <FaUserAlt className="h-4 w-4" />
            <span>PTO Summary</span>
          </div>
          <div className="grid grid-cols-3 text-center">
            <div>
              <p className="text-lg font-bold text-amber-500">{ptoHours.toFixed(2)}h</p>
              <p className="text-[11px] text-muted mt-1">PTO</p>
            </div>
            <div>
              <p className="text-lg font-bold text-amber-500">{ptoBankedHours.toFixed(2)}h</p>
              <p className="text-[11px] text-muted mt-1">PTO Banked</p>
            </div>
            <div>
              <p className="text-lg font-bold text-amber-500">{ptoSum.toFixed(2)}h</p>
              <p className="text-[11px] text-muted mt-1">Total</p>
            </div>
          </div>
        </div>

        {/* 2. Vacation Summary */}
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center gap-2 text-accent font-semibold text-sm pb-2.5 mb-2.5 border-b border-[color:var(--glass-border)]">
            <FaUmbrella className="h-4 w-4" />
            <span>Vacation Summary</span>
          </div>
          <div className="text-center py-1">
            <p className="text-2xl font-bold text-cyan-500">{vacationHours.toFixed(2)}h</p>
            <p className="text-[11px] text-muted mt-1">Total Annual/Earned Leave Used</p>
          </div>
        </div>

        {/* 3. Special Vacation */}
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center gap-2 text-accent font-semibold text-sm pb-2.5 mb-2.5 border-b border-[color:var(--glass-border)]">
            <FaPlane className="h-4 w-4" />
            <span>Special Vacation</span>
          </div>
          <div className="grid grid-cols-3 text-center gap-1">
            <div>
              <p className="text-base font-bold text-amber-500">{specialVacationHours.toFixed(2)}h</p>
              <p className="text-[10px] text-muted mt-1 leading-tight">Leave Day (Year)</p>
            </div>
            <div>
              <p className="text-base font-bold text-amber-500">{specialVacationBankedHours.toFixed(2)}h</p>
              <p className="text-[10px] text-muted mt-1 leading-tight">Work Day (Year)</p>
            </div>
            <div>
              <p className="text-base font-bold text-amber-500">{specialVacationTotal.toFixed(2)}h</p>
              <p className="text-[10px] text-muted mt-1 leading-tight">Total (Year)</p>
            </div>
          </div>
        </div>

        {/* 4. Summary */}
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-accent font-semibold text-sm pb-2.5 mb-2.5 border-b border-[color:var(--glass-border)]">
            <span>Summary</span>
          </div>
          <div className="grid grid-cols-3 text-center">
            <div>
              <p className="text-lg font-bold text-accent">{monthlyTotal.toFixed(2)}</p>
              <p className="text-[11px] text-muted mt-1">Month Total</p>
            </div>
            <div>
              <p className="text-lg font-bold text-emerald-600">{currentWeekTotal.toFixed(2)}</p>
              <p className="text-[11px] text-muted mt-1">Week Total</p>
            </div>
            <div>
              <p className="text-lg font-bold text-cyan-500">{avgDailyHours.toFixed(2)}</p>
              <p className="text-[11px] text-muted mt-1">Avg Daily</p>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* 4. Project Selection Dropdown */}
      {!readOnly && (
        <div className="glass !p-0 overflow-visible rounded-xl">
          <div className="px-5 py-3 border-b border-[color:var(--glass-border)] flex items-center justify-between">
            <h6 className="font-semibold text-accent text-sm">Project Selection</h6>
            <span className="text-xs text-muted">
              Search by name, number, client, or category to add project row
            </span>
          </div>
          <div className="p-4">
            <SearchableProjectSelect
              projects={selectableProjects ?? projects}
              onSelectProject={handleAddProject}
              disabled={addingProject}
              addedProjectIds={addedProjectIds}
              scopes={scopes}
              projectScopeNames={projectScopeNames}
            />
          </div>
        </div>
      )}

      {/* 5. Main Timesheet Grid Table */}
      <div className="glass overflow-x-auto overflow-y-auto scrollbar-x-thin scrollbar-y-thin rounded-xl max-h-[70vh]">
        <table className="text-xs border-collapse min-w-max">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 bg-[#212529] text-white px-3 py-2 text-left min-w-[220px] border-b border-[color:var(--glass-border)]">
                Project / Category
              </th>
              {dateInfo.map((d) => {
                const weekend = d.weekday >= 5;
                const isLocked = locked.has(d.date);
                const weekGated = !readOnly && !isLocked && !weekUnlockedByDate[d.date];
                const mismatchGated = !readOnly && !isLocked && !weekGated && dayHasCommentMismatch(d.date);
                const showButton = !readOnly && shouldShowSubmitButton(d.date);
                const leaveColor = isLocked ? leaveColumnColorForDate(d.date) : null;
                // Abeer, 2026-12-02: "normal days make the white colour
                // only and weekend as light red ... make those [leave]
                // colours very dark" — exactly 4 states now: a specific
                // dark leave color, plain green once submitted with no
                // leave category, light red for an unsubmitted weekend,
                // or plain white. No "nearly full day" preview tint.
                const dateColumnColor = leaveColor
                  ? leaveColor
                  : isLocked
                  ? NORMAL_SUBMITTED_COLUMN_COLOR
                  : weekend
                  ? "text-red-700 bg-red-50 dark:text-red-300 dark:bg-red-950/30"
                  : "text-muted bg-white dark:bg-transparent";
                return (
                  <th
                    key={d.date}
                    className={`sticky top-0 z-20 px-2 py-2 text-center border-b border-[color:var(--glass-border)] min-w-[64px] ${dateColumnColor}`}
                  >
                    <div>{d.dayName}</div>
                    <div className="font-semibold text-foreground">{d.dayNumber}</div>
                    {/* Mirrors v1 exactly: the Submit button (or a "Locked"
                        badge once submitted) lives right under each day's
                        own date header — not in a separate row at the
                        bottom of the grid, which made it easy to miss on a
                        wide, horizontally-scrolling table. */}
                    {!readOnly && isLocked && (
                      <span className="mt-1 inline-block text-[9px] text-emerald-700 border border-emerald-200 rounded-full px-1.5 py-0.5 bg-emerald-50 dark:text-emerald-300 dark:border-emerald-800/50 dark:bg-emerald-950/40">
                        Locked
                      </span>
                    )}
                    {weekGated && (
                      <span
                        title="Submit every weekday of the previous week first to unlock this week."
                        className="mt-1 inline-flex items-center gap-1 text-[9px] text-amber-700 border border-amber-200 rounded-full px-1.5 py-0.5 bg-amber-50 dark:text-amber-300 dark:border-amber-800/50 dark:bg-amber-950/40"
                      >
                        <FaLock className="h-2 w-2" /> Week locked
                      </span>
                    )}
                    {mismatchGated && (
                      <span
                        title="A project's hours don't match its saved comment breakdown. Fix the highlighted cell (either edit the comment to match, or re-save it) before submitting."
                        className="mt-1 inline-flex items-center gap-1 text-[9px] text-red-700 border border-red-200 rounded-full px-1.5 py-0.5 bg-red-50 dark:text-red-300 dark:border-red-800/50 dark:bg-red-950/40"
                      >
                        <FaExclamationTriangle className="h-2 w-2" /> Mismatch
                      </span>
                    )}
                    {showButton && (
                      <motion.button
                        whileTap={{ scale: 0.9 }}
                        disabled={submitting === d.date}
                        onClick={() => handleSubmitDay(d.date)}
                        className="mt-1 text-[9px] btn-primary inline-flex items-center gap-1 px-1.5 py-0.5"
                      >
                        {submitting === d.date ? "…" : (<><FaCheck className="h-2 w-2" /> Submit</>)}
                      </motion.button>
                    )}
                  </th>
                );
              })}
              <th className="sticky top-0 z-20 px-2 py-2 border-b border-[color:var(--glass-border)] bg-sky-50 dark:bg-sky-950/30 min-w-[70px]">Total</th>
              {!readOnly && (
                <>
                  <th className="sticky top-0 z-20 px-2 py-2 border-b border-[color:var(--glass-border)] bg-background min-w-[60px]"></th>
                  <th className="sticky top-0 z-20 px-2 py-2 border-b border-[color:var(--glass-border)] bg-background min-w-[180px] text-left">
                    Comment
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <motion.tr
                key={row.key}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: Math.min(ri * 0.01, 0.3) }}
                className="border-b border-[color:var(--glass-border)] hover:bg-accent/5"
              >
                <td
                  title={row.label}
                  className="sticky left-0 z-10 bg-[var(--background)] px-3 py-2 min-w-[220px] max-w-[280px] overflow-hidden border-r border-[color:var(--glass-border)]"
                >
                  {row.target.projectId ? (
                    <div className="space-y-0.5 leading-tight">
                      {projectsById[row.target.projectId]?.project_number && (
                        <p className="text-[10px] font-semibold text-accent truncate">
                          #{projectsById[row.target.projectId].project_number}
                        </p>
                      )}
                      {/* Abeer, 2026-11-27: "second row as client name
                          client space project number" — client's own
                          project number appended after the client name,
                          when the project actually has one. */}
                      <p className="text-xs font-medium text-muted truncate">
                        {projectsById[row.target.projectId]?.client_name}
                        {projectsById[row.target.projectId]?.client_project_number
                          ? ` ${projectsById[row.target.projectId]!.client_project_number}`
                          : ""}
                      </p>
                      {/* "make sure project name is a little big in size
                          its very small" — was the smallest/mutedest line
                          of the three; it's the primary identifier, so now
                          the largest and darkest. */}
                      <p className="text-sm font-semibold text-foreground truncate">
                        {projectsById[row.target.projectId]?.name}
                      </p>
                    </div>
                  ) : row.target.category === categories[0] ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">{row.label}</span>
                      {categories.length > 1 && (
                        <button
                          type="button"
                          aria-expanded={categoryRowsExpanded}
                          aria-label={categoryRowsExpanded ? "Collapse category rows" : "Expand category rows"}
                          title={categoryRowsExpanded ? "Collapse category rows" : "Expand category rows"}
                          onClick={() => setCategoryRowsExpanded((expanded) => !expanded)}
                          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10px] font-medium text-accent hover:bg-sky-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                        >
                          {categoryRowsExpanded ? <FaChevronDown className="h-2.5 w-2.5" /> : <FaChevronRight className="h-2.5 w-2.5" />}
                          {categoryRowsExpanded ? "Hide" : `+${categories.length - 1}`}
                        </button>
                      )}
                    </div>
                  ) : row.label}
                </td>
                {dateInfo.map((d) => {
                  const cellVal = localData[d.date]?.[row.key];
                  const leaveLocked = !!cellVal?.lockedByLeaveRequestId;
                  // Abeer, 2026-11-29: "users cant add hours themselves
                  // there from there grid" — Annual/Earned Leave, Sick
                  // Leave, Special Vacation, and Special Vacation Banking
                  // are now ALWAYS non-editable by the employee, every
                  // date, whether or not an approved leave request
                  // already covers that specific date — not just the one
                  // cell leaveLocked covers. The only way a value ever
                  // lands here is an approved leave request's auto-fill.
                  const systemManaged =
                    !!row.target.category &&
                    (SYSTEM_MANAGED_CATEGORIES as readonly string[]).includes(row.target.category);
                  const isLocked =
                    locked.has(d.date) || readOnly || !weekUnlockedByDate[d.date] || leaveLocked || systemManaged;
                  const debounceKey = `${row.key}|${d.date}`;
                  const commentPresent = hasRequiredComment(cellVal?.comment);
                  const weekend = d.weekday >= 5;
                  // Structured (JSON-breakdown) comments aren't readable as
                  // a raw tooltip string — summarize them instead, matching
                  // the same shape CommentModal writes for project rows.
                  const commentTooltip = summarizeCommentForTooltip(cellVal?.comment);
                  const cellMismatch = !!row.target.projectId && hasCommentMismatch(cellVal?.hours ?? 0, cellVal?.comment);
                  // Abeer, 2026-12-02: "see if its a annual earned leave
                  // the complete column of that date should be marked
                  // with that colour" — the SAME date-column color as the
                  // header (dark leave color / green / light-red weekend /
                  // white), on every row's cell, overriding the older
                  // per-row indigo/gray look once the date is actually
                  // submitted. Those two stay as fallbacks for a date
                  // that ISN'T submitted yet (e.g. a system-managed row's
                  // muted look on an ordinary day).
                  const isSubmitted = locked.has(d.date);
                  const dateLeaveColor = isSubmitted ? leaveColumnColorForDate(d.date) : null;
                  const cellColor = dateLeaveColor
                    ? dateLeaveColor
                    : isSubmitted
                    ? NORMAL_SUBMITTED_COLUMN_COLOR
                    : leaveLocked
                    ? "bg-indigo-50 dark:bg-indigo-950/30"
                    : systemManaged
                    ? "bg-gray-50 dark:bg-white/5"
                    : weekend
                    ? "bg-red-50 dark:bg-red-950/20"
                    : "bg-white dark:bg-transparent";
                  return (
                    <td key={d.date} className={`px-1 py-1 text-center ${cellColor}`}>
                      <div className="flex flex-col items-center gap-0.5">
                        <div className="flex items-center justify-center gap-0.5">
                        <input
                          key={`${debounceKey}|${commentSyncVersion[debounceKey] ?? 0}`}
                          type="number"
                          step="0.25"
                          min={0}
                          disabled={isLocked}
                          defaultValue={cellVal?.hours ? cellVal.hours : ""}
                          title={
                            leaveLocked
                              ? `Locked — set automatically from an approved leave request.${cellVal?.comment ? ` ${cellVal.comment}` : ""}`
                              : systemManaged
                              ? `${row.label} is filled automatically when a leave request is approved — submit a leave request instead of entering hours here.`
                              : cellMismatch
                              ? `Grid hours (${(cellVal?.hours ?? 0).toFixed(2)}) don't match the saved comment breakdown. Open the comment to fix it.`
                              : commentTooltip
                          }
                          onChange={(e) => {
                            const input = e.target;
                            const rawValue = input.value.trim();
                            const hours = rawValue === "" ? 0 : Number(rawValue);
                            const problem = validateHoursInput(row.target, hours);
                            if (problem) return;
                            handleCellChange(row.key, row.target, d.date, hours, cellVal?.comment ?? "");
                          }}
                          onBlur={(e) => {
                            const input = e.target;
                            const rawValue = input.value.trim();
                            const hours = rawValue === "" ? 0 : Number(rawValue);
                            const problem = validateHoursInput(row.target, hours);
                            if (problem === "pto-cap") {
                              toast.error(
                                `You cannot enter more than ${PTO_SINGLE_DAY_CAP.toFixed(2)} hours for PTO or PTO BANKING. Please break the remainder into Sick Leave or Annual/Earned Leave.`
                              );
                              input.value = cellVal?.hours ? String(cellVal.hours) : "";
                              return;
                            }
                            if (problem === "quarter-hour") {
                              toast.error(
                                "Invalid entry. Please enter hours in multiples of 0.25 (e.g., 1.25, 1.5, 1.75)."
                              );
                              input.value = cellVal?.hours ? String(cellVal.hours) : "";
                              return;
                            }
                            if (problem === "pto-sign") {
                              toast.error("PTO only accepts positive hours. Use PTO Banking for making up PTO (negative hours).");
                              input.value = cellVal?.hours ? String(cellVal.hours) : "";
                              return;
                            }
                            if (problem === "pto-banking-sign") {
                              toast.error("PTO Banking only accepts negative hours (hours you're making up). Use PTO for positive hours taken.");
                              input.value = cellVal?.hours ? String(cellVal.hours) : "";
                              return;
                            }
                            handleCellChange(row.key, row.target, d.date, hours, cellVal?.comment ?? "");
                          }}
                          className={`w-12 text-center rounded-md px-1 py-1 text-xs no-spinner border bg-white/80 dark:bg-white/10 transition-colors focus:outline-none ${
                            isLocked
                              ? "opacity-50 cursor-not-allowed border-gray-200 dark:border-white/10"
                              : "border-gray-300 dark:border-white/25 hover:border-accent/50 focus:border-accent focus:ring-1 focus:ring-accent/40"
                          } ${
                            cellMismatch
                              ? "ring-2 ring-red-500 border-red-500"
                              : pendingCell === debounceKey
                              ? "ring-1 ring-accent"
                              : ""
                          }`}
                        />
                        {!readOnly && !isConsultant && (
                          <button
                            type="button"
                            disabled={isLocked && !commentPresent}
                            aria-label={isLocked ? "View comment" : commentPresent ? "Edit comment" : "Add comment"}
                            onClick={() => openComment(row.key, row.target, d.date)}
                            onMouseEnter={(event) => commentPresent && showCommentHover(event, row.label, d.date, commentTooltip)}
                            onMouseLeave={dismissCommentHoverSoon}
                            className={`shrink-0 h-5 w-5 rounded flex items-center justify-center text-[9px] ${
                              cellMismatch
                                ? "bg-red-500 text-white animate-pulse"
                                : commentPresent
                                ? "bg-sky-500 text-white"
                                : "bg-gray-200 text-gray-600 hover:bg-gray-300 dark:bg-white/10 dark:text-muted dark:hover:bg-white/20"
                            } ${isLocked ? "opacity-50 cursor-not-allowed" : ""}`}
                          >
                            <FaCommentAlt className="h-2 w-2" />
                          </button>
                        )}
                        {readOnly && commentPresent && (
                          <button
                            type="button"
                            aria-label={`View comment for ${row.label} on ${d.date}`}
                            onClick={() => openComment(row.key, row.target, d.date)}
                            onMouseEnter={(event) => showCommentHover(event, row.label, d.date, commentTooltip)}
                            onMouseLeave={dismissCommentHoverSoon}
                            className="h-5 w-5 rounded flex items-center justify-center text-[9px] bg-sky-100 text-sky-700 hover:bg-sky-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-600 shrink-0 dark:bg-sky-900/50 dark:text-sky-300 dark:hover:bg-sky-900/70"
                          >
                            <FaCommentAlt className="h-2 w-2" />
                          </button>
                        )}
                      </div>
                      {/* Abeer, 2026-11-29: "show the comments as well the
                          ones which superadmins fills such as for
                          statutory holidays as well as unpaid leaves so
                          that it appears in the users timesheets" — these
                          rows are locked/read-only anyway, so there's no
                          editing UI competing for the space; showing the
                          comment as plain visible text (not just behind
                          the small icon's hover/click) is strictly better
                          here. */}
                      {systemManaged && commentPresent && (
                        <p
                          title={commentTooltip}
                          className="w-14 truncate text-center text-[9px] leading-tight text-muted"
                        >
                          {commentTooltip}
                        </p>
                      )}
                      </div>
                    </td>
                  );
                })}
                <td className="px-2 py-1 text-center font-medium">
                  {rowTotals[row.key] ? rowTotals[row.key].toFixed(2) : "—"}
                </td>
                {!readOnly && (
                  <>
                    <td className="px-2 py-1 text-center">
                      {row.target.projectId && (
                        <button
                          type="button"
                          title="Remove Project Row"
                          onClick={() => handleRemoveProject(row.target.projectId as string)}
                          className="text-danger hover:text-danger p-1.5 rounded-md hover:bg-danger/10 transition-colors"
                        >
                          <FaTrash className="h-3 w-3" />
                        </button>
                      )}
                    </td>
                    <td className="px-1 py-1">
                      {row.target.projectId && (
                        <input
                          type="text"
                          placeholder="Add a comment for this project"
                          defaultValue=""
                          onChange={(e) =>
                            handleRowCommentChange(row.target.projectId as string, e.target.value)
                          }
                          className="glass-input w-full px-2 py-1 text-xs"
                        />
                      )}
                    </td>
                  </>
                )}
              </motion.tr>
            ))}

            <tr className="bg-amber-50 dark:bg-amber-950/30 font-semibold">
              <td className="sticky left-0 z-10 bg-amber-50 dark:bg-amber-950/60 px-3 py-1.5 border-r border-amber-100 dark:border-amber-800/40">Daily Total</td>
              {dateInfo.map((d) => (
                <td key={d.date} className="px-2 py-1.5 text-center">
                  {/* Consultants have no 7.75 cap — show the real hours logged. */}
                  {((isConsultant ? dailyTotals[d.date] : dailyRegularTotals[d.date]) ?? 0).toFixed(2)}
                </td>
              ))}
              {/* Matches v1 exactly: this footer cell (#grand-total) is the
                  RAW grand total of every hour logged, NOT the sum of the
                  capped per-day cells to its left — v1's own grid has this
                  same inconsistency between the row and its own total. */}
              <td className="px-2 py-1.5 text-center" title="Raw total of all hours logged this month (matches v1's grid footer)">
                {grandTotal.toFixed(2)}
              </td>
              {!readOnly && (
                <>
                  <td className="bg-amber-50 dark:bg-amber-950/30" />
                  <td className="bg-amber-50 dark:bg-amber-950/30" />
                </>
              )}
            </tr>
            {/* Abeer, 2026-12-02: "no 7.75 rule, no overtime" — a
                Consultant has no overtime concept at all. */}
            {!isConsultant && (
            <tr className="bg-red-50 dark:bg-red-950/30 font-semibold">
              <td className="sticky left-0 z-10 bg-red-50 dark:bg-red-950/60 px-3 py-1.5 border-r border-red-100 dark:border-red-800/40 text-red-700 dark:text-red-300">Overtime</td>
              {dateInfo.map((d) => (
                <td key={d.date} className="px-2 py-1.5 text-center">
                  {computeDailyOvertime(d.date, dailyTotals[d.date] ?? 0).toFixed(2)}
                </td>
              ))}
              <td className="px-2 py-1.5 text-center">{overtimeTotal.toFixed(2)}</td>
              {!readOnly && (
                <>
                  <td className="bg-red-50 dark:bg-red-950/30" />
                  <td className="bg-red-50 dark:bg-red-950/30" />
                </>
              )}
            </tr>
            )}
          </tbody>
        </table>
      </div>

      <CommentModal
        open={!!commentTarget}
        onClose={() => setCommentTarget(null)}
        isProject={
          !!commentTarget?.target.projectId &&
          !isFreeTextCommentProject(commentTarget.target.projectId)
        }
        readOnly={
          readOnly ||
          (!!commentTarget &&
            (locked.has(commentTarget.date) ||
              !weekUnlockedByDate[commentTarget.date] ||
              !!localData[commentTarget.date]?.[commentTarget.rowKey]?.lockedByLeaveRequestId ||
              (!!commentTarget.target.category &&
                (SYSTEM_MANAGED_CATEGORIES as readonly string[]).includes(commentTarget.target.category))))
        }
        initialHours={
          commentTarget
            ? localData[commentTarget.date]?.[commentTarget.rowKey]?.hours ?? 0
            : 0
        }
        displayComment={
          commentTarget
            ? summarizeCommentForTooltip(localData[commentTarget.date]?.[commentTarget.rowKey]?.comment)
            : ""
        }
        initialComment={
          commentTarget
            ? localData[commentTarget.date]?.[commentTarget.rowKey]?.comment ?? ""
            : ""
        }
        categoryOptions={
          commentTarget?.target.projectId
            ? projectTaskMap?.[commentTarget.target.projectId]
            : undefined
        }
        onSaveStructured={handleSaveStructuredComment}
        onSaveSimple={handleSaveSimpleComment}
      />

      {hoveredComment && (
        <CommentHoverCard
          comment={hoveredComment}
          onMouseEnter={keepCommentHover}
          onMouseLeave={dismissCommentHoverSoon}
        />
      )}

    </div>
  );
}
