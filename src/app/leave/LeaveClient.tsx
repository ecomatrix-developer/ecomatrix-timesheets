"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { useActionState } from "react";
import {
  FaCalendarAlt,
  FaCalendarCheck,
  FaPaperPlane,
  FaCheck,
  FaTimes,
  FaClock,
  FaUserCircle,
  FaHistory,
  FaChevronDown,
  FaCommentDots,
  FaUmbrellaBeach,
  FaThermometerHalf,
  FaMoneyBillWave,
  FaEdit,
  FaUserShield,
  FaPlus,
  FaTrash,
  FaExclamationTriangle,
  FaFileMedical,
  FaUpload,
  FaExchangeAlt,
  FaSearch,
} from "react-icons/fa";
import Select from "@/components/Select";
import DatePicker from "@/components/DatePicker";
import Modal from "@/components/Modal";
import LeaveBalanceModal from "@/components/LeaveBalanceModal";
import LeaveCalendar from "@/components/LeaveCalendar";
import MultiSelect from "@/components/MultiSelect";
import Pagination from "@/components/Pagination";
import { toast, confirmToast } from "@/lib/toast";
import {
  createLeaveRequestAction,
  decideLeaveRequestAction,
  addLeaveRequestMessageAction,
  addLeaveForEmployeeAction,
  addStatutoryHolidayForEmployeesAction,
  deleteLeaveRequestAction,
  type LeaveRequestState,
} from "@/app/(actions)/leaveActions";
import { uploadMedicalCertificateAction, type UploadDocumentState } from "@/app/(actions)/documentActions";
import { ALLOW_BACKFILLED_LEAVE_REQUEST_DATES } from "@/lib/constants";
import {
  enumerateDateRange,
  isWhollyHalfDayRow,
  calendarYearForDate,
  calendarYearLabelForPeriod,
  quarterRangeForDate,
  sickDaysRequestedInRange,
  countRecentApprovedRequests,
  MEDICAL_CERT_SICK_DAY_THRESHOLD,
  FREQUENT_LEAVE_REQUEST_COUNT,
  FREQUENT_LEAVE_WINDOW_DAYS,
} from "@/lib/leavePolicy";
import { isWeekend } from "@/lib/dateUtils";
import type {
  LeaveRequest,
  LeaveRequestMessage,
  LeaveType,
  LeaveSummary,
  PublicUser,
  LeaveBalance,
} from "@/lib/types";
import type { CompOffSummaryRow } from "@/lib/data";

// Abeer, 2026-11-26: "remove the casual from the dropdown", then
// 2026-11-27: "remove the other option from the dropdown" — casual and
// other both stay valid historical/db leave_types (existing rows,
// LeaveCalendar colors) but neither is offered on the New Request form
// anymore. Abeer, 2026-11-29: "this first request will be for [banking a
// worked holiday/Saturday]... similarly another req would be like
// special vacation leave [using a banked day]" — two more types added to
// the picker; like every other type here, can be full or half day via
// the same toggle.
// Abeer, 2026-12-01: "fix that naming in the leave request form as well
// ... map it according in the timesheets" — same rename and order as the
// Timesheet grid's two rows (categoryDisplayLabel in lib/constants.ts):
// Special Vacation (Leave day) before Special Vacation Banking (Work Day).
// The underlying LeaveType values stay unchanged — only the label/order.
const LEAVE_TYPE_OPTIONS: { value: LeaveType; label: string }[] = [
  { value: "annual", label: "Annual" },
  { value: "sick", label: "Sick" },
  { value: "unpaid", label: "Unpaid" },
  { value: "special_vacation", label: "Special Vacation Leave day" },
  { value: "special_vacation_banking", label: "Special Vacation Work Day" },
];
// Covers every LeaveType, not just the ones offered on the form, so old
// historical "casual"/"other" rows still render a real word instead of
// whatever raw string happens to be in the New Request picker's own map.
const LEAVE_TYPE_LABEL: Record<string, string> = {
  annual: "Annual",
  sick: "Sick",
  unpaid: "Unpaid",
  casual: "Casual",
  other: "Other",
  special_vacation: "Special Vacation Leave day",
  special_vacation_banking: "Special Vacation Work Day",
  statutory_holiday: "Statutory Holiday",
};

/** Local (not UTC) yyyy-MM-dd — used to stop the date pickers at "today"
 * in the user's own timezone, not wherever the server/UTC clock sits. */
function toLocalIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function MetricCard({
  icon,
  label,
  used,
  total,
  accent,
}: {
  icon: ReactNode;
  label: string;
  used: number;
  total?: number;
  accent: string;
}) {
  const remaining = total !== undefined ? Math.max(total - used, 0) : null;
  return (
    <div className="glass p-4 relative overflow-hidden">
      <div className={`absolute left-0 top-0 h-full w-1 ${accent}`} />
      <div className="flex items-center gap-2 mb-1.5">
        <span className={`text-sm ${accent.replace("bg-", "text-")}`}>{icon}</span>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      </div>
      {remaining !== null ? (
        <p className="text-2xl font-bold leading-none">{remaining}</p>
      ) : (
        <>
          <p className="text-2xl font-bold leading-none">{used}</p>
          <p className="text-xs text-muted mt-1">days taken this year</p>
        </>
      )}
    </div>
  );
}

function MedicalCertUploadButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs shrink-0"
    >
      <FaUpload className="h-3 w-3" /> {pending ? "Uploading…" : "Upload"}
    </button>
  );
}

// Abeer, 2026-11-27: "they need to upload the medical certificate from
// that time onwards" — a small self-contained upload form, shown inline
// in the banner below once an employee crosses the quarterly sick-day
// threshold. Lands in their own "Medical Certificates" folder
// (uploadMedicalCertificateAction auto-creates it) — Super Admin sees it
// through the existing /manage_documents/[userId] folder browser.
function MedicalCertUploadForm({ onUploaded }: { onUploaded: () => void }) {
  const initialState: UploadDocumentState = {};
  const [state, formAction] = useActionState(uploadMedicalCertificateAction, initialState);
  const formRef = useRef<HTMLFormElement>(null);
  const lastState = useRef<UploadDocumentState>(initialState);

  useEffect(() => {
    if (state === lastState.current) return;
    lastState.current = state;
    if (state?.error) toast.error(state.error);
    else if (state?.success) {
      toast.success("Medical certificate uploaded.");
      formRef.current?.reset();
      onUploaded();
    }
  }, [state, onUploaded]);

  return (
    <form ref={formRef} action={formAction} className="flex flex-wrap items-center gap-2 mt-2">
      <input name="file" type="file" required className="glass-input min-w-0 flex-1 px-3 py-1.5 text-xs" />
      <MedicalCertUploadButton />
    </form>
  );
}

// Fixed "en-US" locale, not the runtime's default (undefined) — the
// server and the browser can have different default locales (e.g. the
// server runs en-GB-formatted dates, the browser is en-US), which
// produces a hydration mismatch since this is a Client Component whose
// initial render is still server-rendered HTML.
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

// timeZone pinned to IST — without it this falls back to whatever
// timezone the rendering device's own clock is set to, which doesn't
// always match where the company actually is (and differs from the
// server's clock during the brief pre-hydration render too).
function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
}

// Abeer, 2026-11-27: "on calender its not showing proper half day and
// full day" — the same fix as LeaveCalendar.tsx: day_type is always
// "full" now (half/full is decided per date instead, see buildSegments in
// leaveActions.ts), so these lists need to infer half-day from
// days_count, not day_type, same as the calendar does.
function isHalfDay(r: LeaveRequest): boolean {
  return isWhollyHalfDayRow(r.start_date, r.end_date, r.days_count);
}

// Abeer, 2026-11-22: "the reply of super admin in the leave cant be
// visible properly in the users view" — the approve/reject decision note
// used to render as one easy-to-miss italic caption line. Now it's a
// proper, clearly-labeled card in the same visual language as the thread
// messages below it, so it actually reads as "the Super Admin's reply."
//
// "make it proper readable format for superadmin as well so that looks
// real chat" (2026-11-22) — it now also flips side/perspective like every
// other message: when the viewer IS the Super Admin who made this exact
// decision, it sits on the right labeled "You", same as their own thread
// messages; viewed by anyone else (the employee, or a different Super
// Admin) it sits on the left labeled "Super Admin". The
// approved/rejected color coding stays either way — that's status, not
// perspective.
function DecisionNoteCard({ r, viewerId }: { r: LeaveRequest; viewerId: string }) {
  if (!r.decision_note) return null;
  const approved = r.status === "approved";
  const isMe = r.decided_by === viewerId;
  return (
    <div
      className={`rounded-lg px-3 py-2 max-w-[90%] border ${isMe ? "ml-auto" : ""} ${
        approved
          ? "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-800/50"
          : "bg-red-50 border-red-200 dark:bg-red-950/40 dark:border-red-800/50"
      }`}
    >
      <p className={`text-[10px] font-semibold uppercase tracking-wide mb-0.5 ${approved ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>
        {isMe ? "You" : "Super Admin"} {approved ? "approved" : "rejected"} this{r.decided_at ? ` · ${formatDateTime(r.decided_at)}` : ""}
      </p>
      <p className="text-sm text-foreground whitespace-pre-wrap break-words">{r.decision_note}</p>
    </div>
  );
}

function statusBadge(status: LeaveRequest["status"]) {
  const styles =
    status === "approved"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
      : status === "rejected"
      ? "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300"
      : "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300";
  return (
    <span className={`shrink-0 text-xs font-medium px-2.5 py-1 rounded-full capitalize ${styles}`}>{status}</span>
  );
}

// Abeer, 2026-11-29: "it will show proper data for this special vacation
// and banking like emp name | ... dates" — one row per employee, dates
// rendered as wrapping chips rather than a literal dynamic-column grid,
// so any number of dates per employee renders cleanly in a plain table.
function DateChipList({ dates }: { dates: { date: string; status: LeaveRequest["status"] }[] }) {
  if (dates.length === 0) return <span className="text-muted text-xs">—</span>;
  return (
    <div className="flex flex-wrap gap-1 max-w-xs">
      {dates.map((d, i) => (
        <span
          key={`${d.date}-${i}`}
          title={d.status === "pending" ? "Pending approval" : "Approved"}
          className={`text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${
            d.status === "approved"
              ? "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50"
              : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50"
          }`}
        >
          {formatDate(d.date)}
        </span>
      ))}
    </div>
  );
}

// Abeer, 2026-11-27: "hard code a half day or full day leave for any
// employee for the ones formal request is not received" — these entries
// are pre-approved at creation, so the plain "approved" badge alone would
// look exactly like a normal employee-submitted, Super-Admin-decided
// request. This extra badge is what makes the difference visible
// everywhere a request shows up.
function requestBadges(r: LeaveRequest) {
  return (
    <div className="flex flex-col items-end gap-1 shrink-0">
      {statusBadge(r.status)}
      {r.added_by_admin && (
        <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">
          <FaUserShield className="h-2.5 w-2.5" /> Added by Admin
        </span>
      )}
    </div>
  );
}

// Abeer, 2026-11-29: "it should not allow to submit for request as well
// make it like it should grey out submit button first they need to
// upload the medical certificate then only the submit button appears
// there" — blocked is true whenever the viewer has crossed the quarterly
// sick-day threshold with no (fresh) certificate on file; the button
// greys out and explains why, for ANY new request (not just a sick one),
// until a certificate is uploaded.
function SubmitButton({ blocked, blockedLabel }: { blocked: boolean; blockedLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || blocked}
      title={blocked ? blockedLabel : undefined}
      className="btn-primary inline-flex items-center justify-center gap-2 py-2.5"
    >
      <FaPaperPlane className="h-3.5 w-3.5" />
      {pending ? "Submitting…" : blocked ? (blockedLabel ?? "Submit Request") : "Submit Request"}
    </button>
  );
}

interface DecisionTarget {
  id: string;
  decision: "approved" | "rejected";
  employeeName: string;
}

export default function LeaveClient({
  myRequests,
  allRequests,
  canDecide,
  threads,
  viewerId,
  mySummary,
  myPeriods,
  allUsers,
  leaveBalances,
  leaveBalancesByEmployee,
  medicalCertStatusByEmployee,
  myCertOnFile,
  canViewCompOffs,
  compOffSummary,
}: {
  myRequests: LeaveRequest[];
  allRequests: LeaveRequest[];
  canDecide: boolean;
  threads: Record<string, LeaveRequestMessage[]>;
  viewerId: string;
  mySummary: LeaveSummary | null;
  // Abeer, 2026-12-02: "show all the previous leaves counter metric card
  // for emp so that they can see the ranges which period they have how
  // many leaves... so that older period also appears there and new also
  // and upcoming as well" — every period ever assigned to the viewer,
  // regardless of whether it covers today.
  myPeriods: LeaveBalance[];
  allUsers: PublicUser[];
  leaveBalances: Record<string, LeaveBalance>;
  // Abeer, 2026-12-02: "show their period as well like if abeer has 3
  // period then show that" — every period ever assigned to every
  // employee, so the admin table can list each one as its own row
  // instead of collapsing down to just whichever covers today.
  leaveBalancesByEmployee: Record<string, LeaveBalance[]>;
  medicalCertStatusByEmployee: Record<string, boolean>;
  myCertOnFile: boolean;
  // Abeer, 2026-11-29: "inside the leave portal for superadmins and
  // accountant there will be a new table for this comp offs" — this one
  // table's visibility extends to Accountant too, unlike every other
  // org-wide section here which stays canDecide (Super-Admin-only).
  canViewCompOffs: boolean;
  compOffSummary: CompOffSummaryRow[];
}) {
  const router = useRouter();
  const initialState: LeaveRequestState = {};
  const [state, formAction] = useActionState(createLeaveRequestAction, initialState);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  // Abeer, 2026-11-27: "when we choose the date range... it should ask us
  // the options for each range like half day or full day" (2026-11-27),
  // then "along with the type add that sick annual unpaid so that they can
  // select on which day they need to take which leave" — each date in the
  // picked range gets its own leave type AND its own half/full toggle,
  // keyed by "yyyy-MM-dd".
  const [dayPlans, setDayPlans] = useState<Record<string, { leaveType: LeaveType; half: boolean }>>({});
  const todayIso = toLocalIsoDate(new Date());
  const [balanceTarget, setBalanceTarget] = useState<PublicUser | null>(null);
  // Abeer, 2026-12-02: "give an option for select all emp and multiselect
  // as well" — assigns the same period+totals to several employees at
  // once, via LeaveBalanceModal's bulk mode.
  const [bulkBalanceOpen, setBulkBalanceOpen] = useState(false);
  // "in the leaves history make sure to show the name filter, date filter
  // ... and proper search bar as well" — All Requests/Full History panel.
  const [historySearch, setHistorySearch] = useState("");
  const [historyEmployeeIds, setHistoryEmployeeIds] = useState<string[]>([]);
  const [historyDateFrom, setHistoryDateFrom] = useState("");
  const [historyDateTo, setHistoryDateTo] = useState("");
  // Abeer, 2026-12-01: "add pagination to the history of leaves... along
  // with my requests" — both lists used to render their entire array
  // every time (org-wide history grows unbounded). Page size picked so a
  // page still roughly fills the existing max-h scroll area.
  const HISTORY_PAGE_SIZE = 15;
  const MY_REQUESTS_PAGE_SIZE = 8;
  const [historyPage, setHistoryPage] = useState(1);
  const [myRequestsPage, setMyRequestsPage] = useState(1);
  const formRef = useRef<HTMLFormElement>(null);
  const lastState = useRef<LeaveRequestState>(initialState);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [decisionTarget, setDecisionTarget] = useState<DecisionTarget | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [localThreads, setLocalThreads] = useState(threads);
  const [draftByRequest, setDraftByRequest] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);
  // Abeer, 2026-11-22: "make it by default show all requests... not like
  // open up chat every time" — every request's full conversation used to
  // render expanded at once. Now each one starts collapsed (just a
  // one-line preview of the latest message/decision) and only opens into
  // the full thread when you click it.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [, startTransition] = useTransition();

  // Abeer, 2026-11-27: "figure out a way to hard code a half day or full
  // day leave for any employee for the ones formal request is not
  // received. Ex - late coming for 3 days in a month" — Super-Admin-only
  // modal: pick an employee, add however many individual dates (each with
  // its own leave type + half/full), submit. Each date is independent, on
  // purpose — "3 days in a month" are rarely consecutive.
  interface AdminLeaveEntry {
    date: string;
    leaveType: LeaveType;
    half: boolean;
  }
  const [addLeaveOpen, setAddLeaveOpen] = useState(false);
  // Abeer, 2026-12-02: "give that option for multiselect employee here in
  // the add leave for employee ... when we select multiple employee then
  // below that show the list ... we can select different dates and types
  // and days for that employee and in a single version we can assign
  // each of them" — one employee's old `addLeaveEntries` becomes a
  // per-employee map, keyed by employee id, so each selected employee
  // gets their own independent list of date/type/half rows.
  const [addLeaveEmployeeIds, setAddLeaveEmployeeIds] = useState<string[]>([]);
  const [addLeaveEntriesByEmployee, setAddLeaveEntriesByEmployee] = useState<Record<string, AdminLeaveEntry[]>>({});
  const [addLeaveReason, setAddLeaveReason] = useState("");
  const [addLeavePending, startAddLeaveTransition] = useTransition();

  function openAddLeaveModal() {
    setAddLeaveEmployeeIds([]);
    setAddLeaveEntriesByEmployee({});
    setAddLeaveReason("");
    setAddLeaveOpen(true);
  }
  function handleAddLeaveEmployeesChange(ids: string[]) {
    setAddLeaveEmployeeIds(ids);
    setAddLeaveEntriesByEmployee((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        if (!next[id]) next[id] = [{ date: "", leaveType: "annual", half: false }];
      }
      return next;
    });
  }
  function addEntryRow(employeeId: string) {
    setAddLeaveEntriesByEmployee((prev) => ({
      ...prev,
      [employeeId]: [...(prev[employeeId] ?? []), { date: "", leaveType: "annual", half: false }],
    }));
  }
  function updateEntryRow(employeeId: string, index: number, patch: Partial<AdminLeaveEntry>) {
    // Abeer, 2026-12-02: "make those work day and leave day logic along
    // with weekends and weekday logic and half day removal inside the
    // superadmin add leave for employee as its working properly in the
    // users view" — same no-half-day rule as the employee's own New
    // Request form, applied the moment either Special Vacation type is
    // chosen here too.
    if (patch.leaveType === "special_vacation" || patch.leaveType === "special_vacation_banking") {
      patch = { ...patch, half: false };
    }
    setAddLeaveEntriesByEmployee((prev) => ({
      ...prev,
      [employeeId]: (prev[employeeId] ?? []).map((e, i) => (i === index ? { ...e, ...patch } : e)),
    }));
  }
  function removeEntryRow(employeeId: string, index: number) {
    setAddLeaveEntriesByEmployee((prev) => {
      const rows = prev[employeeId] ?? [];
      if (rows.length <= 1) return prev;
      return { ...prev, [employeeId]: rows.filter((_, i) => i !== index) };
    });
  }
  function submitAddLeave() {
    if (addLeaveEmployeeIds.length === 0) {
      toast.error("Pick at least one employee.");
      return;
    }
    const perEmployee = addLeaveEmployeeIds.map((id) => ({
      id,
      name: allUsers.find((u) => u.id === id)?.name ?? id,
      validEntries: (addLeaveEntriesByEmployee[id] ?? []).filter((e) => e.date),
    }));
    const missing = perEmployee.filter((p) => p.validEntries.length === 0);
    if (missing.length > 0) {
      toast.error(`Add at least one date for ${missing.map((m) => m.name).join(", ")}.`);
      return;
    }
    // Abeer, 2026-12-02: "work day and leave day logic along with weekends
    // and weekday logic ... inside the superadmin add leave for employee"
    // — same server-side rule buildSegments enforces for the employee's
    // own request, checked here too so the Super Admin gets an immediate,
    // specific error instead of a generic one from the server.
    for (const { name, validEntries } of perEmployee) {
      for (const e of validEntries) {
        if (e.leaveType === "special_vacation_banking" && !isWeekend(e.date)) {
          toast.error(`${name}: Special Vacation Work Day (${e.date}) can only be a weekend date.`);
          return;
        }
        if (e.leaveType === "special_vacation" && isWeekend(e.date)) {
          toast.error(`${name}: Special Vacation Leave day (${e.date}) can only be a weekday.`);
          return;
        }
      }
    }
    startAddLeaveTransition(async () => {
      const results = await Promise.all(
        perEmployee.map(({ id, validEntries }) => {
          const formData = new FormData();
          formData.set("reason", addLeaveReason.trim());
          formData.set(
            "entries",
            JSON.stringify(validEntries.map((e) => ({ date: e.date, leave_type: e.leaveType, half: e.half })))
          );
          return addLeaveForEmployeeAction(id, {}, formData);
        })
      );
      const failed = results.find((r) => !r.success);
      if (!failed) {
        toast.success(perEmployee.length > 1 ? `Leave added for ${perEmployee.length} employees.` : "Leave added.");
        const warning = results.find((r) => r.warning)?.warning;
        if (warning) toast.error(warning);
        setAddLeaveOpen(false);
        router.refresh();
      } else {
        toast.error(failed.error ?? "Could not add leave for one or more employees.");
      }
    });
  }

  // Abeer, 2026-11-29: "add an option for leaves like if they select 26
  // january and then option to select the emp from the list give an
  // option for select all at the top so that when selected all of them
  // employee will get that particular dates statutory holiday marked as
  // 7.75" — one date, any number of employees at once (the inverse of
  // "Add Leave for Employee" above, which is one employee/many dates).
  const [statHolidayOpen, setStatHolidayOpen] = useState(false);
  const [statHolidayDate, setStatHolidayDate] = useState("");
  const [statHolidayHalf, setStatHolidayHalf] = useState(false);
  const [statHolidayComment, setStatHolidayComment] = useState("");
  const [statHolidaySelectedIds, setStatHolidaySelectedIds] = useState<Set<string>>(new Set());
  const [statHolidayPending, startStatHolidayTransition] = useTransition();

  function openStatHolidayModal() {
    setStatHolidayDate("");
    setStatHolidayHalf(false);
    setStatHolidayComment("");
    setStatHolidaySelectedIds(new Set());
    setStatHolidayOpen(true);
  }
  function toggleStatHolidayEmployee(id: string) {
    setStatHolidaySelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleStatHolidaySelectAll() {
    setStatHolidaySelectedIds((prev) =>
      prev.size === allUsers.length ? new Set() : new Set(allUsers.map((u) => u.id))
    );
  }
  function submitStatHoliday() {
    if (!statHolidayDate) {
      toast.error("Pick a date.");
      return;
    }
    if (statHolidaySelectedIds.size === 0) {
      toast.error("Select at least one employee.");
      return;
    }
    startStatHolidayTransition(async () => {
      const result = await addStatutoryHolidayForEmployeesAction(
        [...statHolidaySelectedIds],
        statHolidayDate,
        statHolidayHalf,
        statHolidayComment
      );
      if (result.success) {
        toast.success(result.message);
        setStatHolidayOpen(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  }

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const pendingRequests = allRequests.filter((r) => r.status === "pending");

  // Abeer, 2026-11-27: two warning signals, computed client-side from
  // allRequests (no extra round trip):
  //  - "medical certificate after 3 single sick days in a quarter"
  //  - "warning for too many too frequent leaves"
  const employeeWarnings = useMemo(() => {
    const quarter = quarterRangeForDate();
    const result: Record<
      string,
      { sickDaysThisQuarter: number; needsMedicalCert: boolean; recentRequestCount: number; isFrequent: boolean }
    > = {};
    for (const u of allUsers) {
      const sickDaysThisQuarter = sickDaysRequestedInRange(allRequests, u.id, quarter.start, quarter.end);
      const recentRequestCount = countRecentApprovedRequests(allRequests, u.id);
      result[u.id] = {
        sickDaysThisQuarter,
        needsMedicalCert: sickDaysThisQuarter >= MEDICAL_CERT_SICK_DAY_THRESHOLD,
        recentRequestCount,
        isFrequent: recentRequestCount >= FREQUENT_LEAVE_REQUEST_COUNT,
      };
    }
    return result;
  }, [allUsers, allRequests]);

  // "in the leaves history make sure to show the name filter, date filter
  // ... with the date ranges to select as well and proper search bar" —
  // All Requests/Full History is org-wide with no date scoping server-
  // side, so every filter here is a plain client-side narrowing of the
  // same allRequests array already in hand.
  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return allRequests.filter((r) => {
      if (historyEmployeeIds.length > 0 && !historyEmployeeIds.includes(r.employee_id)) return false;
      if (historyDateFrom && r.end_date < historyDateFrom) return false;
      if (historyDateTo && r.start_date > historyDateTo) return false;
      if (q) {
        const haystack = `${r.employee_name ?? ""} ${LEAVE_TYPE_LABEL[r.leave_type] ?? r.leave_type} ${r.reason ?? ""}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allRequests, historySearch, historyEmployeeIds, historyDateFrom, historyDateTo]);

  // Changing any filter (or the underlying data) can leave historyPage
  // pointing past the end of the now-shorter result — reset to page 1
  // whenever the filters themselves change, and clamp if the data shrinks
  // (e.g. after a delete) while staying on the same page otherwise.
  useEffect(() => {
    setHistoryPage(1);
  }, [historySearch, historyEmployeeIds, historyDateFrom, historyDateTo]);
  const historyTotalPages = Math.max(1, Math.ceil(filteredHistory.length / HISTORY_PAGE_SIZE));
  useEffect(() => {
    if (historyPage > historyTotalPages) setHistoryPage(historyTotalPages);
  }, [historyPage, historyTotalPages]);
  const pagedHistory = filteredHistory.slice(
    (historyPage - 1) * HISTORY_PAGE_SIZE,
    historyPage * HISTORY_PAGE_SIZE
  );

  const myRequestsTotalPages = Math.max(1, Math.ceil(myRequests.length / MY_REQUESTS_PAGE_SIZE));
  useEffect(() => {
    if (myRequestsPage > myRequestsTotalPages) setMyRequestsPage(myRequestsTotalPages);
  }, [myRequestsPage, myRequestsTotalPages]);
  const pagedMyRequests = myRequests.slice(
    (myRequestsPage - 1) * MY_REQUESTS_PAGE_SIZE,
    myRequestsPage * MY_REQUESTS_PAGE_SIZE
  );

  // employeeWarnings above only ever has entries when canDecide (allUsers/
  // leaveBalances are both empty arrays for a regular employee — see
  // page.tsx) — this is the same three signals, computed from data every
  // viewer always has regardless of role (their OWN mySummary/myRequests),
  // so the banners below work for everyone, not just what Super Admin sees
  // in the Employee Leave Balances table.
  const myWarnings = useMemo(() => {
    if (!mySummary) return null;
    const quarter = quarterRangeForDate();
    const sickDaysThisQuarter = sickDaysRequestedInRange(myRequests, viewerId, quarter.start, quarter.end);
    const recentRequestCount = countRecentApprovedRequests(myRequests, viewerId);
    return {
      sickDaysThisQuarter,
      needsMedicalCert: sickDaysThisQuarter >= MEDICAL_CERT_SICK_DAY_THRESHOLD,
      isFrequent: recentRequestCount >= FREQUENT_LEAVE_REQUEST_COUNT,
    };
  }, [mySummary, myRequests, viewerId]);

  // Abeer, 2026-11-27: "remove this day type because anyways we are
  // selecting them from below" — the separate Full/Half Day dropdown is
  // gone; every request (single date or a range) is submitted as "full"
  // day_type, and the per-day Day-by-Day list below (shown even for a
  // single-date range, i.e. start === end) is the only place half vs full
  // — and now leave type too — gets picked, for every date including a
  // lone one.
  const rangeDates = startDate && endDate && endDate >= startDate ? enumerateDateRange(startDate, endDate) : [];
  // Abeer, 2026-12-15: "if in a continuous vacation like where weekend is
  // falling in between then exclude them ... fri sat sun mon leave then
  // fri and mon it should ask for the type not for sat sun because they
  // are already leaves" — a weekend date strictly INSIDE the picked range
  // is already a non-working day and shouldn't need its own leave-type
  // row or count toward the request. A weekend at the very start/end of
  // the picked range is still a deliberate pick (e.g. a Special Vacation
  // Work Day/Leave day request, always dated exactly on a weekend/
  // weekday), so it's left in. Mirrors the same rule in buildSegments
  // (leaveActions.ts).
  const workingDates = rangeDates.filter((d) => !(isWeekend(d) && d !== startDate && d !== endDate));

  // Keeps dayPlans in sync with the (possibly just-changed) range: drops
  // any entry no longer in range, and seeds a default ("annual", full day)
  // for any new date — instead of silently carrying stale selections the
  // user can no longer see or un-toggle, or rendering a blank row.
  useEffect(() => {
    if (workingDates.length === 0) {
      if (Object.keys(dayPlans).length > 0) setDayPlans({});
      return;
    }
    setDayPlans((prev) => {
      let changed = Object.keys(prev).length !== workingDates.length;
      const next: typeof prev = {};
      for (const d of workingDates) {
        if (prev[d]) {
          next[d] = prev[d];
        } else {
          next[d] = { leaveType: "annual", half: false };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate]);

  function setDayLeaveType(date: string, lt: LeaveType) {
    const isSpecialVacationType = lt === "special_vacation" || lt === "special_vacation_banking";
    setDayPlans((prev) => ({
      ...prev,
      [date]: { leaveType: lt, half: isSpecialVacationType ? false : prev[date]?.half ?? false },
    }));
  }

  function toggleDayHalf(date: string) {
    setDayPlans((prev) => ({
      ...prev,
      [date]: { leaveType: prev[date]?.leaveType ?? "annual", half: !(prev[date]?.half ?? false) },
    }));
  }

  // Per-leave-type day totals across the whole range — replaces the old
  // single "this counts as N days" line, since different dates can now
  // count against different balances (Annual vs Sick vs Unpaid) in the
  // same submission.
  const typeSummary: Partial<Record<LeaveType, number>> = {};
  for (const d of rangeDates) {
    const plan = dayPlans[d];
    if (!plan) continue;
    const amount = plan.half ? 0.5 : 1;
    typeSummary[plan.leaveType] = (typeSummary[plan.leaveType] ?? 0) + amount;
  }

  // Abeer, 2026-12-01: "if you dont have leaves and you added them in
  // cart then show a warning there itself and dont allow them to submit"
  // — previously a request for more annual/sick days than remained was
  // accepted and silently fell back to Unpaid for the overflow days only
  // AFTER submit (createLeaveRequestAction's buildSegments). Catch it live
  // instead, from the same day-by-day picker, before the request ever
  // reaches the server.
  // Abeer, 2026-12-15: "i am asking for next period and its calculating
  // for this period" — mySummary is always the CURRENT (covering today)
  // period, but a request can be dated into a different assigned period
  // (e.g. next year's allotment). Resolve the period that actually covers
  // the picked start date from myPeriods, recompute used-so-far from
  // myRequests against THAT period's range, and only fall back to
  // mySummary when no assigned period covers the picked date at all.
  const selectedPeriod = startDate
    ? myPeriods.find((p) => p.period_start <= startDate && startDate <= p.period_end)
    : undefined;
  let annualRemaining = 0;
  let sickRemaining = 0;
  if (selectedPeriod) {
    let annualUsedInPeriod = 0;
    let sickUsedInPeriod = 0;
    for (const r of myRequests) {
      if (r.status !== "approved") continue;
      if (r.start_date < selectedPeriod.period_start || r.start_date > selectedPeriod.period_end) continue;
      if (r.leave_type === "annual") annualUsedInPeriod += r.days_count;
      else if (r.leave_type === "sick") sickUsedInPeriod += r.days_count;
    }
    annualRemaining = Math.max(selectedPeriod.annual_total - annualUsedInPeriod, 0);
    sickRemaining = Math.max(selectedPeriod.sick_total - sickUsedInPeriod, 0);
  } else if (mySummary) {
    annualRemaining = Math.max(mySummary.annual_total - mySummary.annual_used, 0);
    sickRemaining = Math.max(mySummary.sick_total - mySummary.sick_used, 0);
  }
  const annualRequested = typeSummary.annual ?? 0;
  const sickRequested = typeSummary.sick ?? 0;
  const annualOverflow = Math.max(annualRequested - annualRemaining, 0);
  const sickOverflow = Math.max(sickRequested - sickRemaining, 0);

  // Abeer, 2026-12-02: "special vacation leave day" can only be requested
  // up to however many approved "special vacation work day" requests are
  // still unspent — same overflow pattern as annual/sick above, just
  // against the banked balance instead of an assigned total.
  const specialVacationAvailable = mySummary
    ? Math.max(mySummary.special_vacation_banked - mySummary.special_vacation_used, 0)
    : 0;
  const specialVacationLeaveDaysRequested = typeSummary.special_vacation ?? 0;
  const specialVacationOverflow = Math.max(specialVacationLeaveDaysRequested - specialVacationAvailable, 0);

  // Abeer, 2026-12-02: "only they can ask for special vacation workday on
  // weekend... only leave day is allowed and only when there is a
  // workday" — mirrors the server-side check in buildSegments
  // (leaveActions.ts) so an invalid combination is caught before submit
  // instead of only after a round trip.
  const specialVacationWeekdayViolation = rangeDates.some((d) => {
    const plan = dayPlans[d];
    if (!plan) return false;
    if (plan.leaveType === "special_vacation_banking" && !isWeekend(d)) return true;
    if (plan.leaveType === "special_vacation" && isWeekend(d)) return true;
    return false;
  });

  const insufficientBalanceBlocksSubmit =
    annualOverflow > 0 || sickOverflow > 0 || specialVacationOverflow > 0 || specialVacationWeekdayViolation;

  // Only offer "Special Vacation Leave day" once an approved, unspent
  // "Special Vacation Work Day" exists — "so then only their special
  // vacation leave day they'll be opening to see."
  const leaveTypeOptionsForNewRequest =
    specialVacationAvailable > 0
      ? LEAVE_TYPE_OPTIONS
      : LEAVE_TYPE_OPTIONS.filter((o) => o.value !== "special_vacation");

  // Abeer, 2026-11-29: "again i requested 8 sick leaves together, the
  // submit button was still there... as soon as its greater 3 then ask
  // for the upload feature" — myWarnings.sickDaysThisQuarter only ever
  // counts already-APPROVED sick days, so a brand-new, first-ever batch
  // of 8 sick days in the form being filled right now didn't trip it yet.
  // This adds in whatever the day-by-day picker currently has selected as
  // "sick," live, before the request is even submitted.
  const projectedSickDaysThisQuarter = (myWarnings?.sickDaysThisQuarter ?? 0) + (typeSummary.sick ?? 0);
  const certGateBlocksSubmit = projectedSickDaysThisQuarter >= MEDICAL_CERT_SICK_DAY_THRESHOLD && !myCertOnFile;

  useEffect(() => {
    if (state === lastState.current) return;
    lastState.current = state;
    if (state?.error) toast.error(state.error);
    else if (state?.success) {
      toast.success("Leave request submitted.");
      // Abeer, 2026-11-29: "it will show one warning that leaves are over
      // somewhat" — shown alongside the success toast, not instead of it.
      if (state.warning) toast.error(state.warning);
      formRef.current?.reset();
      setStartDate("");
      setEndDate("");
      setDayPlans({});
      router.refresh();
    }
  }, [state, router]);

  const [deletingRequestId, setDeletingRequestId] = useState<string | null>(null);
  // Abeer, 2026-11-29: "give an option to delete that leave data as well
  // from the superadmin view... its still showing the leave there as
  // 7.75 hours... i want it to be clear... so that its clean when
  // needed" — deleteLeaveRequestAction also clears whatever hours this
  // request filled in and reopens the day if it had been auto-submitted,
  // so this is a real cleanup, not just hiding the request.
  async function deleteRequest(r: LeaveRequest) {
    const range = r.start_date === r.end_date ? formatDate(r.start_date) : `${formatDate(r.start_date)} – ${formatDate(r.end_date)}`;
    const confirmed = await confirmToast(
      `Delete this ${LEAVE_TYPE_LABEL[r.leave_type] ?? r.leave_type} request (${range}) for ${r.employee_name ?? "this employee"}? This also clears any hours it filled in on the timesheet and reopens that day if it was auto-submitted.`,
      { confirmLabel: "Delete" }
    );
    if (!confirmed) return;
    setDeletingRequestId(r.id);
    startTransition(async () => {
      const result = await deleteLeaveRequestAction(r.id);
      setDeletingRequestId(null);
      if (result.success) toast.success(result.message);
      else toast.error(result.message);
      router.refresh();
    });
  }

  function openDecision(r: LeaveRequest, decision: "approved" | "rejected") {
    setDecisionNote("");
    setDecisionTarget({ id: r.id, decision, employeeName: r.employee_name ?? "this employee" });
  }

  function confirmDecision() {
    if (!decisionTarget) return;
    const { id, decision } = decisionTarget;
    setDeciding(id);
    setDecisionTarget(null);
    startTransition(async () => {
      const result = await decideLeaveRequestAction(id, decision, decisionNote.trim() || undefined);
      setDeciding(null);
      if (result.success) toast.success(result.message);
      else toast.error(result.message);
      router.refresh();
    });
  }

  function sendMessage(r: LeaveRequest) {
    const text = (draftByRequest[r.id] ?? "").trim();
    if (!text) {
      toast.error("Write a message first.");
      return;
    }
    setSendingId(r.id);
    startTransition(async () => {
      const result = await addLeaveRequestMessageAction(r.id, text);
      setSendingId(null);
      if (result.success) {
        setLocalThreads((prev) => ({
          ...prev,
          [r.id]: [
            ...(prev[r.id] ?? []),
            {
              id: `local-${Date.now()}`,
              request_id: r.id,
              sender_id: viewerId,
              sender_name: "You",
              message: text,
              created_at: new Date().toISOString(),
            },
          ],
        }));
        setDraftByRequest((prev) => ({ ...prev, [r.id]: "" }));
      } else {
        toast.error(result.message);
      }
    });
  }

  // Abeer, 2026-11-22: "its not proper ordering, fix that for the
  // replies, mis match" — the decision note was always rendered ABOVE the
  // thread regardless of when it actually happened, so an earlier
  // approval could appear after a later message (or vice versa). Now the
  // decision and every thread message are merged into one list and sorted
  // by actual timestamp, so the conversation always reads in the real
  // order it happened.
  function getTimelineItems(r: LeaveRequest) {
    const thread = localThreads[r.id] ?? [];
    return [
      ...(r.decision_note && r.decided_at
        ? [{ type: "decision" as const, at: r.decided_at }]
        : []),
      ...thread.map((m) => ({ type: "message" as const, at: m.created_at, m })),
    ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  }

  // One-line summary of the latest activity, shown while a request is
  // collapsed — a real "preview" instead of either nothing or the full
  // conversation every time.
  function renderPreviewLine(r: LeaveRequest) {
    const timeline = getTimelineItems(r);
    if (timeline.length === 0) {
      return <span className="italic">No messages yet — click to start a conversation.</span>;
    }
    const last = timeline[timeline.length - 1];
    const who =
      last.type === "decision"
        ? r.decided_by === viewerId
          ? "You"
          : "Super Admin"
        : last.m.sender_id === viewerId
        ? "You"
        : last.m.sender_name;
    const text = last.type === "decision" ? r.decision_note : last.m.message;
    return (
      <>
        <span className="font-medium text-foreground">{who}:</span> {text}
      </>
    );
  }

  function renderTimeline(r: LeaveRequest) {
    const timeline = getTimelineItems(r);

    return (
      <>
        {timeline.length > 0 && (
          <div className="mt-2 flex flex-col gap-2">
            {timeline.map((item, i) =>
              item.type === "decision" ? (
                <DecisionNoteCard key={`decision-${r.id}`} r={r} viewerId={viewerId} />
              ) : (
                (() => {
                  const m = item.m;
                  const isMe = m.sender_id === viewerId;
                  return (
                    <div
                      key={m.id ?? i}
                      className={`rounded-lg px-3 py-2 max-w-[90%] ${
                        isMe
                          ? "bg-accent/10 border border-accent/20 ml-auto"
                          : "glass-inset border border-[color:var(--glass-border)]"
                      }`}
                    >
                      <p
                        className={`text-[10px] font-semibold uppercase tracking-wide mb-0.5 ${
                          isMe ? "text-accent" : "text-muted"
                        }`}
                      >
                        {isMe ? "You" : m.sender_name} · {formatDateTime(m.created_at)}
                      </p>
                      <p className="text-sm text-foreground whitespace-pre-wrap break-words">{m.message}</p>
                    </div>
                  );
                })()
              )
            )}
          </div>
        )}
        <div className="mt-2 flex flex-col gap-2">
          <textarea
            value={draftByRequest[r.id] ?? ""}
            onChange={(e) => setDraftByRequest((prev) => ({ ...prev, [r.id]: e.target.value }))}
            rows={2}
            placeholder="Write a message…"
            className="glass-input w-full px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={sendingId === r.id}
            onClick={() => sendMessage(r)}
            className="btn-primary self-start inline-flex items-center gap-2 px-3 py-1.5 text-xs"
          >
            <FaPaperPlane className="h-3 w-3" /> {sendingId === r.id ? "Sending…" : "Send"}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="w-full">
      <h1 className="text-xl font-semibold mb-1 flex items-center gap-2">
        <FaCalendarAlt className="text-accent" /> Leave
      </h1>
      <p className="text-sm text-muted mb-4">
        Submit a leave request below.{" "}
        {canDecide && "Pending requests from everyone are waiting below for your decision, with the complete history underneath."}
      </p>

      {mySummary && (
        <div className="mb-6">
          {/* Abeer, 2026-11-27: "remove that metric card option... of
              casual and others because its showing there" — Other/Casual
              dropped since neither is offered on the form anymore (see
              LEAVE_TYPE_OPTIONS above); mySummary.other_used can still be
              nonzero from old historical rows, it just isn't surfaced
              here. */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <MetricCard
              icon={<FaUmbrellaBeach />}
              label="Annual / Earned"
              used={mySummary.annual_used}
              total={mySummary.annual_total}
              accent="bg-blue-500"
            />
            <MetricCard
              icon={<FaThermometerHalf />}
              label="Sick"
              used={mySummary.sick_used}
              total={mySummary.sick_total}
              accent="bg-rose-500"
            />
            <MetricCard icon={<FaMoneyBillWave />} label="Unpaid" used={mySummary.unpaid_used} accent="bg-gray-500" />
            <MetricCard
              icon={<FaExchangeAlt />}
              label="Special Vacation Work Day"
              used={mySummary.special_vacation_banked}
              accent="bg-amber-500"
            />
            <MetricCard
              icon={<FaExchangeAlt />}
              label="Special Vacation Leave day"
              used={mySummary.special_vacation_used}
              accent="bg-indigo-500"
            />
          </div>
          {/* Abeer, 2026-12-02 (round 1): "remove this comment from
              everywhere" — the old wordy default-allocation caveat and
              the carry-forward lapsing note were dropped per request.
              Round 2: "i changed the leaves for abeer but in the abeers
              leave view again showing the default leaves" — turned out
              to be the assigned period (Jan 1 – Nov 30) simply not
              covering today (Dec 1) at all, which is the system working
              exactly as designed ("employee will only be allowed to
              take leaves as per they are assigned ... in the particular
              period").
              Round 3: "if that period is ended their leaves should not be
              carry forwarded ... it should show 0 then and a warning
              that please ask for leaves" — no more falling back to the
              13/8 default as if it were a real entitlement; shows 0/0
              with this warning once no period covers today. */}
          <p className="text-xs text-muted mt-2">
            {calendarYearLabelForPeriod(mySummary.period_start, mySummary.period_end) ??
              `${mySummary.period_start} – ${mySummary.period_end}`}
          </p>
          {mySummary.isDefaultBalance && (
            <p className="text-xs text-red-700 dark:text-red-400 mt-1 flex items-center gap-1.5">
              <FaExclamationTriangle className="h-3 w-3 shrink-0" />
              No leave period is currently assigned to you — you have 0 annual and 0 sick leave available. Please
              ask your Super Admin to assign a period before requesting leave.
            </p>
          )}
          {myPeriods.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-medium text-muted mb-1.5">All your assigned periods — past, current, and upcoming</p>
              <div className="flex gap-2 overflow-x-auto scrollbar-thin pb-1">
                {myPeriods.map((p) => {
                  const status =
                    todayIso < p.period_start ? "Upcoming" : todayIso > p.period_end ? "Past" : "Current";
                  const statusClass =
                    status === "Current"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950/30 dark:text-emerald-300"
                      : status === "Upcoming"
                      ? "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-700/60 dark:bg-sky-950/30 dark:text-sky-300"
                      : "border-[color:var(--glass-border)] text-muted";
                  // Abeer, 2026-12-02: "this should also show how many
                  // taken how many left" — same used/remaining math as
                  // getLeaveSummaryForEmployee, just per-period instead of
                  // only ever the current one.
                  let annualUsed = 0;
                  let sickUsed = 0;
                  for (const r of myRequests) {
                    if (r.status !== "approved") continue;
                    if (r.start_date < p.period_start || r.start_date > p.period_end) continue;
                    if (r.leave_type === "annual") annualUsed += r.days_count;
                    else if (r.leave_type === "sick") sickUsed += r.days_count;
                  }
                  const annualLeft = Math.max(p.annual_total - annualUsed, 0);
                  const sickLeft = Math.max(p.sick_total - sickUsed, 0);
                  return (
                    <div
                      key={p.id}
                      className={`shrink-0 rounded-lg border px-3 py-2 text-xs min-w-[200px] ${statusClass}`}
                    >
                      <span className="font-semibold">{status}</span>
                      <p className="mt-0.5">
                        {p.period_start} – {p.period_end}
                      </p>
                      <p className="mt-0.5 text-[11px]">
                        Annual: {annualLeft} left · {annualUsed}/{p.annual_total} used
                      </p>
                      <p className="text-[11px]">
                        Sick: {sickLeft} left · {sickUsed}/{p.sick_total} used
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {/* Abeer, 2026-11-29: "its not showing there instead showing we
              have on file... not like we have on file everytime this rule
              comes there" — myCertOnFile is no longer just "was ANY
              certificate ever uploaded this quarter" (which stayed true
              forever after one upload, even once a later, uncovered batch
              of sick leave pushed the employee over the threshold again) —
              see latestSickRequestCreatedAt/
              medicalCertSatisfiesCurrentSickLeave in leavePolicy.ts: it now
              has to postdate the most recent sick request (pending or
              approved), so a
              fresh batch of sick days always needs its own fresh upload. */}
          {/* Abeer, 2026-11-29: "again i requested 8 sick leaves
              together, the submit button was still there... as soon as
              its greater 3 then ask for the upload feature" — this now
              shows (and the Submit button below blocks) based on
              projectedSickDaysThisQuarter, which includes whatever the
              day-by-day picker currently has selected as sick, not just
              already-approved history — so a first-ever large sick batch
              trips it immediately while still being filled in, before
              it's even submitted. */}
          {(myWarnings?.needsMedicalCert || projectedSickDaysThisQuarter >= MEDICAL_CERT_SICK_DAY_THRESHOLD) && (
            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 dark:border-amber-800/50 dark:bg-amber-950/30">
              <p className="text-xs text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                <FaFileMedical className="h-3 w-3 shrink-0" />
                You&apos;ve taken {projectedSickDaysThisQuarter} sick day
                {projectedSickDaysThisQuarter === 1 ? "" : "s"} this quarter.
                {myCertOnFile ? " Medical certificate attached." : " Please upload a medical certificate."}
              </p>
              {!myCertOnFile && (
                <>
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                    New leave requests are blocked until a certificate covering this is uploaded.
                  </p>
                  <MedicalCertUploadForm onUploaded={() => router.refresh()} />
                </>
              )}
            </div>
          )}
        </div>
      )}

      {canDecide && (
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={openStatHolidayModal}
            className="btn-ghost inline-flex items-center gap-2 px-4 py-2 text-sm"
          >
            <FaCalendarAlt className="h-3.5 w-3.5" /> Add Statutory Holiday
          </button>
          <button
            type="button"
            onClick={openAddLeaveModal}
            className="btn-ghost inline-flex items-center gap-2 px-4 py-2 text-sm"
          >
            <FaUserShield className="h-3.5 w-3.5" /> Add Leave for Employee
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[22rem_1fr] gap-6 items-start">
        <form ref={formRef} action={formAction} className="glass-strong p-6 flex flex-col gap-4">
          <h2 className="text-lg font-semibold">New Request</h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-muted mb-1 block">Start Date</label>
              <DatePicker
                value={startDate}
                onChange={setStartDate}
                name="start_date"
                required
                placeholder="Start date"
                minDate={ALLOW_BACKFILLED_LEAVE_REQUEST_DATES ? undefined : todayIso}
              />
            </div>
            <div>
              <label className="text-sm text-muted mb-1 block">End Date</label>
              <DatePicker
                value={endDate}
                onChange={setEndDate}
                name="end_date"
                required
                placeholder="End date"
                minDate={startDate || (ALLOW_BACKFILLED_LEAVE_REQUEST_DATES ? undefined : todayIso)}
              />
            </div>
          </div>
          {/* Abeer, 2026-11-27: "along with the type add that sick annual
              unpaid so that they can select on which day they need to take
              which leave... remove that from below and add it there
              itself so now redesign that box properly" — the single
              whole-request Leave Type dropdown is gone; every date gets
              its own leave type AND its own half/full toggle. A range that
              mixes types (e.g. 2 annual days then 1 sick day) becomes one
              request per contiguous same-type run — see
              createLeaveRequestAction. */}
          {workingDates.length > 0 && (
            <div>
              <label className="text-sm text-muted mb-1 block">
                Day-by-Day <span className="text-muted">(leave type + half/full, per date)</span>
              </label>
              <div className="rounded-lg border border-[color:var(--glass-border)] divide-y divide-[color:var(--glass-border)] max-h-72 overflow-y-auto scrollbar-y-thin">
                {workingDates.map((d) => {
                  const plan = dayPlans[d] ?? { leaveType: "annual" as LeaveType, half: false };
                  // Abeer, 2026-12-02: "remove the half day logic from
                  // there... we'll only give full days for special workday
                  // and the leave for that" — no half/full toggle for
                  // either Special Vacation type, always a full day.
                  const isSpecialVacationType =
                    plan.leaveType === "special_vacation" || plan.leaveType === "special_vacation_banking";
                  const weekendViolation =
                    (plan.leaveType === "special_vacation_banking" && !isWeekend(d)) ||
                    (plan.leaveType === "special_vacation" && isWeekend(d));
                  return (
                    <div key={d} className="flex flex-col gap-1.5 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted">{formatDate(d)}</span>
                        {!isSpecialVacationType && (
                          <button
                            type="button"
                            onClick={() => toggleDayHalf(d)}
                            className={`shrink-0 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                              plan.half
                                ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300"
                                : "border-[color:var(--glass-border)] text-muted hover:bg-accent/10"
                            }`}
                          >
                            {plan.half ? "½ day" : "Full day"}
                          </button>
                        )}
                      </div>
                      {/* Abeer, 2026-11-29: "show the full name there" — a
                          full-width row gives this enough room to show
                          "Special Vacation Banking" etc. without
                          truncating it, instead of squeezing it in next to
                          the date label and toggle on one line. */}
                      <Select
                        value={plan.leaveType}
                        onChange={(v) => setDayLeaveType(d, v as LeaveType)}
                        options={leaveTypeOptionsForNewRequest}
                        className="w-full"
                      />
                      {weekendViolation && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          {plan.leaveType === "special_vacation_banking"
                            ? "Special Vacation Work Day can only be a weekend date."
                            : "Special Vacation Leave day can only be a weekday."}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
              <input
                type="hidden"
                name="day_plans"
                value={JSON.stringify(
                  workingDates.map((d) => ({
                    date: d,
                    leave_type: dayPlans[d]?.leaveType ?? "annual",
                    half: !!dayPlans[d]?.half,
                  }))
                )}
              />
            </div>
          )}
          <div>
            <label className="text-sm text-muted mb-1 block">Reason</label>
            <textarea name="reason" rows={3} className="glass-input w-full px-3 py-2.5 text-sm" placeholder="Optional" />
          </div>
          {Object.keys(typeSummary).length > 0 && (
            <p className="text-xs text-accent font-medium -mt-1">
              {Object.entries(typeSummary)
                .map(([t, n]) => `${LEAVE_TYPE_LABEL[t] ?? t}: ${n} day${n === 1 ? "" : "s"}`)
                .join(" · ")}
            </p>
          )}
          {insufficientBalanceBlocksSubmit && (
            <p className="text-xs text-red-600 dark:text-red-400 font-medium -mt-1">
              {annualOverflow > 0 &&
                `Only ${annualRemaining} annual day${annualRemaining === 1 ? "" : "s"} left — you've selected ${annualRequested}. `}
              {sickOverflow > 0 &&
                `Only ${sickRemaining} sick day${sickRemaining === 1 ? "" : "s"} left — you've selected ${sickRequested}. `}
              {specialVacationOverflow > 0 &&
                `Only ${specialVacationAvailable} Special Vacation Work Day${specialVacationAvailable === 1 ? "" : "s"} banked — you've selected ${specialVacationLeaveDaysRequested} Leave day${specialVacationLeaveDaysRequested === 1 ? "" : "s"}. `}
              {specialVacationWeekdayViolation &&
                "Special Vacation Work Day must be a weekend date, and Special Vacation Leave day must be a weekday. "}
              Reduce the days above or change the leave type before submitting.
            </p>
          )}
          <SubmitButton
            blocked={certGateBlocksSubmit || insufficientBalanceBlocksSubmit}
            blockedLabel={
              certGateBlocksSubmit
                ? "Upload medical certificate first"
                : insufficientBalanceBlocksSubmit
                  ? "Insufficient leave balance"
                  : undefined
            }
          />
        </form>

        {/* Abeer, 2026-11-27: "taking the complete page for the leave msg
            ... make it normal screen so that we can see the data properly
            in a single screen not to scroll horizontally" — the real bug:
            this is a CSS Grid column (the "1fr" track above), which
            defaults to a content-based minimum width, not 0. A long
            one-line reason/history string has a huge "don't-wrap" min
            width, so the grid track (and the whole page) was stretching to
            fit it instead of the text ever actually truncating. min-w-0
            here overrides that default and lets every truncate/min-w-0
            child below finally do its job. */}
        <div className="min-w-0 flex flex-col gap-6">
          {canDecide && (
            <div className="glass !p-0 overflow-hidden flex flex-col">
              <div className="px-5 py-4 border-b border-[color:var(--glass-border)]">
                <h2 className="font-semibold flex items-center gap-2">
                  <FaClock className="text-accent h-4 w-4" /> Pending Approvals ({pendingRequests.length})
                </h2>
              </div>
              <div className="divide-y divide-[color:var(--glass-border)] max-h-[20rem] overflow-y-auto scrollbar-thin">
                {pendingRequests.length === 0 ? (
                  <p className="text-sm text-muted text-center py-8">No pending requests.</p>
                ) : (
                  pendingRequests.map((r) => (
                    <div key={r.id} className="flex items-center gap-3 px-5 py-3.5">
                      <div className="h-9 w-9 shrink-0 rounded-full bg-accent/10 text-accent flex items-center justify-center">
                        <FaUserCircle className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-sm truncate">{r.employee_name}</p>
                        <p className="text-xs text-muted truncate">
                          {formatDate(r.start_date)} – {formatDate(r.end_date)} · {LEAVE_TYPE_LABEL[r.leave_type] ?? r.leave_type}
                          {isHalfDay(r) ? " (half day)" : ""}
                          {r.reason ? ` · ${r.reason}` : ""}
                        </p>
                      </div>
                      <button
                        onClick={() => openDecision(r, "approved")}
                        disabled={deciding === r.id}
                        title="Approve"
                        className="shrink-0 p-2 rounded-lg text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400 transition-colors"
                      >
                        <FaCheck className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => openDecision(r, "rejected")}
                        disabled={deciding === r.id}
                        title="Reject"
                        className="shrink-0 p-2 rounded-lg text-red-600 hover:bg-red-500/10 dark:text-red-400 transition-colors"
                      >
                        <FaTimes className="h-3.5 w-3.5" />
                      </button>
                      {/* Abeer, 2026-12-01: "add one button of delete leave
                          as well so that if someone by mistakenly did
                          something wrong then they can delete that request
                          as well rather than rejecting" — a mistaken
                          request shouldn't need an Approve/Reject decision
                          (and the note that comes with it) just to go away;
                          same deleteRequest used by Full History below. */}
                      <button
                        onClick={() => deleteRequest(r)}
                        disabled={deletingRequestId === r.id}
                        title="Delete this request"
                        className="shrink-0 p-2 rounded-lg text-muted hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors disabled:opacity-50"
                      >
                        <FaTrash className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {canDecide && (
            <div className="glass !p-0 overflow-hidden flex flex-col">
              <div className="px-5 py-4 border-b border-[color:var(--glass-border)]">
                <h2 className="font-semibold flex items-center gap-2">
                  <FaHistory className="text-accent h-4 w-4" /> All Requests — Full History ({filteredHistory.length}
                  {filteredHistory.length !== allRequests.length ? ` of ${allRequests.length}` : ""})
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Every leave request ever submitted, org-wide — not limited by date. Reply below any request — it&apos;s a
                  real thread, and the employee can write back from their own Leave page.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2 px-3 pt-3">
                <div className="relative flex-1 min-w-[180px]">
                  <input
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search by employee, leave type, or reason…"
                    className="glass-input w-full pl-8 pr-3 py-2 text-sm"
                  />
                  <FaSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
                </div>
                <div className="w-full sm:w-56">
                  <MultiSelect
                    selected={historyEmployeeIds}
                    onChange={setHistoryEmployeeIds}
                    placeholder="All Employees"
                    searchPlaceholder="Search employees…"
                    options={allUsers.map((u) => ({ value: u.id, label: u.name }))}
                  />
                </div>
                <div className="w-36">
                  <DatePicker value={historyDateFrom} onChange={setHistoryDateFrom} placeholder="From date" />
                </div>
                <div className="w-36">
                  <DatePicker value={historyDateTo} onChange={setHistoryDateTo} placeholder="To date" minDate={historyDateFrom || undefined} />
                </div>
                {(historySearch || historyEmployeeIds.length > 0 || historyDateFrom || historyDateTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistorySearch("");
                      setHistoryEmployeeIds([]);
                      setHistoryDateFrom("");
                      setHistoryDateTo("");
                    }}
                    className="shrink-0 px-3 py-2 text-xs text-danger hover:bg-danger/10 rounded-lg border border-danger/30"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-3 p-3 max-h-[32rem] overflow-y-auto scrollbar-thin">
                {filteredHistory.length === 0 ? (
                  <p className="text-sm text-muted text-center py-8">
                    {allRequests.length === 0 ? "No leave requests yet." : "No requests match these filters."}
                  </p>
                ) : (
                  pagedHistory.map((r) => {
                    const expanded = expandedIds.has(r.id);
                    return (
                      <div key={r.id} className="flex items-start gap-3 rounded-xl glass-inset p-4">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-sm truncate">{r.employee_name}</p>
                          <p className="text-xs text-muted truncate">
                            {formatDate(r.start_date)} – {formatDate(r.end_date)} · {LEAVE_TYPE_LABEL[r.leave_type] ?? r.leave_type}
                            {isHalfDay(r) ? " (half day)" : ""}
                            {r.reason ? ` · ${r.reason}` : ""}
                            {r.auto_converted_to_unpaid && (
                              <span
                                title="Automatically converted to Unpaid — the employee's balance for this period was exhausted."
                                className="ml-1 inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                              >
                                <FaExchangeAlt className="h-2 w-2" /> auto → unpaid
                              </span>
                            )}
                          </p>
                          <button
                            type="button"
                            onClick={() => toggleExpand(r.id)}
                            className="w-full min-w-0 flex items-center gap-2 mt-1 text-left"
                          >
                            <FaCommentDots className="h-3 w-3 shrink-0 text-accent" />
                            {/* A plain <span> can't be truncated by CSS
                                (overflow doesn't apply to inline boxes) —
                                needs to be a block-level, width-constrained
                                flex child. */}
                            <div className="min-w-0 flex-1 truncate text-xs text-muted">
                              {renderPreviewLine(r)}
                            </div>
                            <FaChevronDown className={`h-3 w-3 shrink-0 text-muted transition-transform ${expanded ? "rotate-180" : ""}`} />
                          </button>
                          {expanded && renderTimeline(r)}
                        </div>
                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          {requestBadges(r)}
                          <button
                            type="button"
                            onClick={() => deleteRequest(r)}
                            disabled={deletingRequestId === r.id}
                            title="Delete this leave request and clear any hours it filled in"
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
                          >
                            <FaTrash className="h-2.5 w-2.5" />
                            {deletingRequestId === r.id ? "Deleting…" : "Delete"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <Pagination
                page={historyPage}
                totalPages={historyTotalPages}
                onPageChange={setHistoryPage}
                totalItems={filteredHistory.length}
                pageSize={HISTORY_PAGE_SIZE}
              />
            </div>
          )}

          <div className="glass !p-0 overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-[color:var(--glass-border)]">
              <h2 className="font-semibold">My Requests</h2>
            </div>
            <div className="flex flex-col gap-3 p-3 max-h-[28rem] overflow-y-auto scrollbar-thin">
              {myRequests.length === 0 ? (
                <p className="text-sm text-muted text-center py-10">No leave requests yet.</p>
              ) : (
                pagedMyRequests.map((r) => {
                  const expanded = expandedIds.has(r.id);
                  return (
                  <div key={r.id} className="flex items-start gap-3 rounded-xl glass-inset p-4">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-sm truncate">
                        {formatDate(r.start_date)} – {formatDate(r.end_date)}
                      </p>
                      <p className="text-xs text-muted truncate">
                        {LEAVE_TYPE_LABEL[r.leave_type] ?? r.leave_type}
                        {isHalfDay(r) ? " (half day)" : ""}
                        {r.reason ? ` · ${r.reason}` : ""}
                        {r.auto_converted_to_unpaid && (
                          <span
                            title="Your balance for this period was exhausted — applied as Unpaid instead."
                            className="ml-1 inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                          >
                            <FaExchangeAlt className="h-2 w-2" /> auto → unpaid
                          </span>
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={() => toggleExpand(r.id)}
                        className="w-full flex items-center justify-between gap-2 mt-1 text-left"
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <FaCommentDots className="h-3 w-3 shrink-0 text-accent" />
                          <span className="min-w-0">{renderPreviewLine(r)}</span>
                        </span>
                        <FaChevronDown className={`h-3 w-3 shrink-0 text-muted transition-transform ${expanded ? "rotate-180" : ""}`} />
                      </button>
                      {expanded && renderTimeline(r)}
                    </div>
                    {requestBadges(r)}
                  </div>
                  );
                })
              )}
            </div>
            <Pagination
              page={myRequestsPage}
              totalPages={myRequestsTotalPages}
              onPageChange={setMyRequestsPage}
              totalItems={myRequests.length}
              pageSize={MY_REQUESTS_PAGE_SIZE}
            />
          </div>
        </div>
      </div>

      {/* Abeer, 2026-11-27: "make it below only at top there will be that
          form like how it was earlier then calender then insights so the
          format would be earlier one" — back to the original order (form
          + approval queues first, calendar + balances insight below). The
          real fix for "where is the calendar" was the min-w-0 bug above,
          not the ordering. */}
      {canDecide && (
        <div className="mt-6 flex flex-col gap-6">
          <LeaveCalendar requests={allRequests} />

          <div className="glass !p-0 overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-[color:var(--glass-border)] flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold flex items-center gap-2">
                  <FaCalendarAlt className="text-accent h-4 w-4" /> Employee Leave Balances
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Assign each employee&apos;s annual/earned and sick totals for a period — defaults to
                  the calendar year unless you&apos;ve allotted a custom one. An employee can hold
                  several distinct periods (e.g. Jan–Jul, then Aug–Dec with a different total) — open
                  Edit on any row to see and add to that employee&apos;s periods. Same thing as the
                  leave icon on Employees &amp; Roles.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkBalanceOpen(true)}
                className="btn-primary shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <FaCalendarCheck className="h-3 w-3" /> Assign to Multiple
              </button>
            </div>
            <div className="overflow-x-auto scrollbar-x-thin">
              <table className="w-full text-sm">
                <thead className="bg-black/5 dark:bg-white/5 text-left text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-4 py-2.5">Employee</th>
                    <th className="px-4 py-2.5">Period</th>
                    <th className="px-4 py-2.5">Annual / Earned (used/total)</th>
                    <th className="px-4 py-2.5">Sick (used/total)</th>
                    <th className="px-4 py-2.5">Unpaid (taken)</th>
                    <th className="px-4 py-2.5">Flags</th>
                    <th className="px-4 py-2.5"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[color:var(--glass-border)]">
                  {allUsers.flatMap((u) => {
                    // Abeer, 2026-12-02: "show their period as well like if
                    // abeer has 3 period then show that" — one row PER
                    // PERIOD now, not one row per employee collapsed down
                    // to whichever covers today.
                    const periods = leaveBalancesByEmployee[u.id] ?? [];
                    const warn = employeeWarnings[u.id];
                    const hasCert = medicalCertStatusByEmployee[u.id] ?? false;
                    const flags = (
                      <div className="flex flex-wrap gap-1">
                        {warn?.needsMedicalCert && (
                          <span
                            title={`${warn.sickDaysThisQuarter} sick days this quarter`}
                            className={`inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full ${
                              hasCert
                                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                                : "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300"
                            }`}
                          >
                            <FaFileMedical className="h-2.5 w-2.5" /> {hasCert ? "Cert on file" : "Cert needed"}
                          </span>
                        )}
                        {warn?.isFrequent && (
                          <span
                            title={`${warn.recentRequestCount} approved requests in the last ${FREQUENT_LEAVE_WINDOW_DAYS} days`}
                            className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                          >
                            <FaExclamationTriangle className="h-2.5 w-2.5" /> Frequent
                          </span>
                        )}
                      </div>
                    );
                    const editButton = (
                      <button
                        onClick={() => setBalanceTarget(u)}
                        title="Edit leave balance"
                        className="p-1.5 rounded-lg text-accent hover:bg-accent/10 transition-colors"
                      >
                        <FaEdit className="h-3.5 w-3.5" />
                      </button>
                    );

                    if (periods.length === 0) {
                      // No period assigned at all — one placeholder row,
                      // 0/0, same "No active period" flag as before.
                      return (
                        <tr key={u.id}>
                          <td className="px-4 py-2.5 font-medium">{u.name}</td>
                          <td className="px-4 py-2.5 text-muted whitespace-nowrap">
                            {calendarYearForDate().label}
                            <span
                              title="No assigned period covers today — this employee has 0 annual/sick available until one is assigned."
                              className="ml-1.5 inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300"
                            >
                              <FaExclamationTriangle className="h-2 w-2" /> No active period
                            </span>
                          </td>
                          <td className="px-4 py-2.5">0<span className="text-muted">/0</span></td>
                          <td className="px-4 py-2.5">0<span className="text-muted">/0</span></td>
                          <td className="px-4 py-2.5">0</td>
                          <td className="px-4 py-2.5">{flags}</td>
                          <td className="px-4 py-2.5 text-right">{editButton}</td>
                        </tr>
                      );
                    }

                    return periods.map((p, i) => {
                      const periodLabel = calendarYearLabelForPeriod(p.period_start, p.period_end) ?? `${p.period_start} – ${p.period_end}`;
                      const isCurrent = todayIso >= p.period_start && todayIso <= p.period_end;
                      let annualUsed = 0;
                      let sickUsed = 0;
                      // Abeer, 2026-12-02: "instead of 1/0 ... make sure to
                      // show the unpaid as well there" — a Sick/Annual
                      // request approved past its 0 (or otherwise
                      // exhausted) total reads as a bare, unexplained
                      // "1/0" in red; surfacing how many Unpaid days were
                      // actually taken in the same period — including any
                      // auto-converted-to-unpaid overflow — fills in the
                      // rest of the picture instead of leaving it looking
                      // broken.
                      let unpaidUsed = 0;
                      for (const r of allRequests) {
                        if (r.employee_id !== u.id || r.status !== "approved") continue;
                        if (r.start_date < p.period_start || r.start_date > p.period_end) continue;
                        if (r.leave_type === "annual") annualUsed += r.days_count;
                        else if (r.leave_type === "sick") sickUsed += r.days_count;
                        else if (r.leave_type === "unpaid") unpaidUsed += r.days_count;
                      }
                      return (
                        <tr key={p.id}>
                          <td className="px-4 py-2.5 font-medium">{i === 0 ? u.name : ""}</td>
                          <td className="px-4 py-2.5 text-muted whitespace-nowrap">
                            {periodLabel}
                            {isCurrent && (
                              <span className="ml-1.5 inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                                Current
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={annualUsed > p.annual_total ? "font-semibold text-red-600 dark:text-red-400" : ""}>
                              {annualUsed}
                            </span>
                            <span className="text-muted">/{p.annual_total}</span>
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={sickUsed > p.sick_total ? "font-semibold text-red-600 dark:text-red-400" : ""}>
                              {sickUsed}
                            </span>
                            <span className="text-muted">/{p.sick_total}</span>
                          </td>
                          <td className="px-4 py-2.5">{unpaidUsed}</td>
                          <td className="px-4 py-2.5">{i === 0 ? flags : null}</td>
                          <td className="px-4 py-2.5 text-right">{i === 0 ? editButton : null}</td>
                        </tr>
                      );
                    });
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Abeer, 2026-11-29: "inside the leave portal for superadmins and
          accountant there will be a new table for this comp offs" — this
          is the one section visible to Accountant too, not just Super
          Admin (canViewCompOffs vs. canDecide everywhere else). */}
      {canViewCompOffs && (
        <div className="mt-6 glass !p-0 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[color:var(--glass-border)]">
            <h2 className="font-semibold flex items-center gap-2">
              <FaExchangeAlt className="text-accent h-4 w-4" /> Comp-Offs (Special Vacation)
            </h2>
            <p className="text-xs text-muted mt-0.5">
              Who&apos;s banked a worked holiday/Saturday, and who&apos;s used one as leave.{" "}
              <span className="text-amber-700 dark:text-amber-400">Amber</span> = pending, <span className="text-emerald-700 dark:text-emerald-400">green</span> = approved.
            </p>
          </div>
          <div className="overflow-x-auto scrollbar-x-thin">
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5 text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Special Vacation Work Day Dates</th>
                  <th className="px-4 py-2.5">Special Vacation Leave day Dates</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:var(--glass-border)]">
                {compOffSummary.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-muted">
                      No comp-off activity yet.
                    </td>
                  </tr>
                ) : (
                  compOffSummary.map((row) => (
                    <tr key={row.employeeId}>
                      <td className="px-4 py-2.5 font-medium whitespace-nowrap">{row.employeeName}</td>
                      <td className="px-4 py-2.5">
                        <DateChipList dates={row.bankedDates} />
                      </td>
                      <td className="px-4 py-2.5">
                        <DateChipList dates={row.usedDates} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={statHolidayOpen} onClose={() => setStatHolidayOpen(false)} title="Add Statutory Holiday">
        <div className="flex flex-col gap-4">
          <p className="text-xs text-muted -mt-1">
            Declares a company holiday for one date across every employee you pick — saved already approved and
            locked, labeled &quot;Added by Admin&quot;. Employees can&apos;t fill in Statutory Holiday hours
            themselves; this is the only way that row ever gets a value.
          </p>
          <div>
            <label className="text-sm text-muted mb-1 block">Date</label>
            <DatePicker value={statHolidayDate} onChange={setStatHolidayDate} placeholder="Date" />
          </div>
          <div>
            <label className="text-sm text-muted mb-1 block">Day Type</label>
            <button
              type="button"
              onClick={() => setStatHolidayHalf((h) => !h)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                statHolidayHalf
                  ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300"
                  : "border-[color:var(--glass-border)] text-muted hover:bg-accent/10"
              }`}
            >
              {statHolidayHalf ? "½ day" : "Full day"}
            </button>
            <p className="text-[11px] text-muted mt-1">
              {statHolidayHalf
                ? "Fills 4 hours, locked — the rest of the day stays open for each employee to log hours and submit themselves."
                : "Fills 7.75 hours and locks + auto-submits the whole day for everyone selected — nothing left to fill in."}
            </p>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-sm text-muted">
                Employees <span className="text-muted">({statHolidaySelectedIds.size} selected)</span>
              </label>
              <button type="button" onClick={toggleStatHolidaySelectAll} className="text-xs text-accent hover:underline">
                {statHolidaySelectedIds.size === allUsers.length ? "Deselect all" : "Select all"}
              </button>
            </div>
            <div className="rounded-lg border border-[color:var(--glass-border)] divide-y divide-[color:var(--glass-border)] max-h-56 overflow-y-auto scrollbar-y-thin">
              {allUsers.map((u) => (
                <label key={u.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-accent/10">
                  <input
                    type="checkbox"
                    checked={statHolidaySelectedIds.has(u.id)}
                    onChange={() => toggleStatHolidayEmployee(u.id)}
                  />
                  {u.name}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label className="text-sm text-muted mb-1 block">Comment</label>
            <textarea
              value={statHolidayComment}
              onChange={(e) => setStatHolidayComment(e.target.value)}
              rows={2}
              placeholder="e.g. Republic Day"
              className="glass-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setStatHolidayOpen(false)} className="btn-ghost px-4 py-2 text-sm">
              Cancel
            </button>
            <button
              type="button"
              onClick={submitStatHoliday}
              disabled={statHolidayPending}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
            >
              <FaCheck className="h-3.5 w-3.5" /> {statHolidayPending ? "Adding…" : "Add Statutory Holiday"}
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={addLeaveOpen} onClose={() => setAddLeaveOpen(false)} title="Add Leave for Employee">
        <div className="flex flex-col gap-4">
          <p className="text-xs text-muted -mt-1">
            For leave with no formal request on file (e.g. late coming) — saved already approved,
            labeled &quot;Added by Admin&quot; everywhere it shows up.
          </p>
          <div>
            <label className="text-sm text-muted mb-1 block">Employees</label>
            <MultiSelect
              selected={addLeaveEmployeeIds}
              onChange={handleAddLeaveEmployeesChange}
              placeholder="-- Select Employees --"
              searchPlaceholder="Search employees…"
              options={allUsers.map((u) => ({ value: u.id, label: u.name }))}
            />
          </div>
          {addLeaveEmployeeIds.length > 0 && (
            <div className="flex flex-col gap-3">
              <label className="text-sm text-muted -mb-1 block">
                Dates per employee <span className="text-muted">(independent — don&apos;t need to be consecutive, and each employee can have their own dates/types/days)</span>
              </label>
              {addLeaveEmployeeIds.map((empId) => {
                const empName = allUsers.find((u) => u.id === empId)?.name ?? empId;
                const rows = addLeaveEntriesByEmployee[empId] ?? [];
                return (
                  <div key={empId} className="rounded-lg border border-[color:var(--glass-border)] p-3">
                    <p className="text-sm font-medium mb-2">{empName}</p>
                    <div className="flex flex-col gap-2">
                      {rows.map((entry, i) => {
                        const isSpecialVacationType =
                          entry.leaveType === "special_vacation" || entry.leaveType === "special_vacation_banking";
                        const weekendViolation =
                          !!entry.date &&
                          ((entry.leaveType === "special_vacation_banking" && !isWeekend(entry.date)) ||
                            (entry.leaveType === "special_vacation" && isWeekend(entry.date)));
                        return (
                        <div key={i} className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="w-36">
                            <DatePicker value={entry.date} onChange={(v) => updateEntryRow(empId, i, { date: v })} placeholder="Date" />
                          </div>
                          {/* Abeer, 2026-12-02: "not readable fix this make
                              it show complete names" — w-28 + compact
                              truncated the now-longer "Special Vacation
                              Leave day"/"Special Vacation Work Day" labels
                              into unreadable ellipsis. */}
                          <Select
                            value={entry.leaveType}
                            onChange={(v) => updateEntryRow(empId, i, { leaveType: v as LeaveType })}
                            options={LEAVE_TYPE_OPTIONS}
                            className="w-56"
                          />
                          {/* Abeer, 2026-12-02: "half day removal" — no
                              half/full toggle for either Special Vacation
                              type here either, same as the employee's own
                              New Request form. */}
                          {!isSpecialVacationType && (
                            <button
                              type="button"
                              onClick={() => updateEntryRow(empId, i, { half: !entry.half })}
                              className={`shrink-0 px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors ${
                                entry.half ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300" : "border-[color:var(--glass-border)] text-muted hover:bg-accent/10"
                              }`}
                            >
                              {entry.half ? "½ day" : "Full day"}
                            </button>
                          )}
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeEntryRow(empId, i)}
                              className="shrink-0 p-2 rounded-lg text-red-600 hover:bg-red-500/10 dark:text-red-400 transition-colors"
                              title="Remove this date"
                            >
                              <FaTrash className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        {weekendViolation && (
                          <p className="text-[11px] text-red-600 dark:text-red-400">
                            {entry.leaveType === "special_vacation_banking"
                              ? "Special Vacation Work Day can only be a weekend date."
                              : "Special Vacation Leave day can only be a weekday."}
                          </p>
                        )}
                        </div>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={() => addEntryRow(empId)}
                      className="btn-ghost mt-2 inline-flex items-center gap-2 px-3 py-1.5 text-xs"
                    >
                      <FaPlus className="h-3 w-3" /> Add Date
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div>
            <label className="text-sm text-muted mb-1 block">Reason</label>
            <textarea
              value={addLeaveReason}
              onChange={(e) => setAddLeaveReason(e.target.value)}
              rows={2}
              placeholder="e.g. Late coming — 3 occurrences this month"
              className="glass-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAddLeaveOpen(false)} className="btn-ghost px-4 py-2 text-sm">
              Cancel
            </button>
            <button
              type="button"
              onClick={submitAddLeave}
              disabled={addLeavePending}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
            >
              <FaCheck className="h-3.5 w-3.5" /> {addLeavePending ? "Adding…" : "Add Leave"}
            </button>
          </div>
        </div>
      </Modal>

      <LeaveBalanceModal
        open={!!balanceTarget}
        onClose={() => setBalanceTarget(null)}
        employee={balanceTarget ? { id: balanceTarget.id, name: balanceTarget.name } : null}
        initialBalance={balanceTarget ? leaveBalances[balanceTarget.id] ?? null : null}
      />

      <LeaveBalanceModal
        open={bulkBalanceOpen}
        onClose={() => setBulkBalanceOpen(false)}
        employee={null}
        bulkEmployeeOptions={allUsers.map((u) => ({ id: u.id, name: u.name }))}
      />

      <Modal
        open={!!decisionTarget}
        onClose={() => setDecisionTarget(null)}
        title={decisionTarget?.decision === "approved" ? "Approve leave request" : "Reject leave request"}
      >
        {decisionTarget && (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted">
              {decisionTarget.decision === "approved" ? "Approving" : "Rejecting"} {decisionTarget.employeeName}&apos;s
              request. Add a reason below — it will be visible to them on their Leave page.
            </p>
            <div>
              <label className="text-sm text-muted mb-1 block">Reason (optional)</label>
              <textarea
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
                rows={3}
                className="glass-input w-full px-3 py-2.5 text-sm"
                placeholder="e.g. Approved, enjoy your time off / Rejected — short-staffed that week"
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDecisionTarget(null)} className="btn-ghost px-4 py-2 text-sm">
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDecision}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white transition-colors ${
                  decisionTarget.decision === "approved"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-red-600 hover:bg-red-700"
                }`}
              >
                {decisionTarget.decision === "approved" ? <FaCheck className="h-3.5 w-3.5" /> : <FaTimes className="h-3.5 w-3.5" />}
                Confirm {decisionTarget.decision === "approved" ? "Approve" : "Reject"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
