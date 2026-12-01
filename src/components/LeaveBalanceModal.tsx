"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Modal from "@/components/Modal";
import DatePicker from "@/components/DatePicker";
import MultiSelect from "@/components/MultiSelect";
import { toast, confirmToast } from "@/lib/toast";
import { upsertLeaveBalanceAction, listLeaveBalancePeriodsAction, deleteLeaveBalanceAction } from "@/app/(actions)/leaveBalanceActions";
import { DEFAULT_ANNUAL_LEAVE_DAYS, DEFAULT_SICK_LEAVE_DAYS, calendarYearForDate } from "@/lib/leavePolicy";
import type { LeaveBalance } from "@/lib/types";
import { FaCalendarCheck, FaTrash } from "react-icons/fa";

/**
 * Shared Super-Admin-only "assign leave balance" modal — Abeer,
 * 2026-11-26: "superadmin will add the leaves from the manage roles ...
 * in the superadmin panel i want the leave page so that they have the
 * functionality to change the leaves from there as well." Used from both
 * ManageRolesClient (per-row button) and LeaveClient's admin balance
 * panel — identical form, identical action, so the two surfaces can never
 * drift apart.
 *
 * Two modes:
 *  - Single (`employee` set): edits ONE employee's balance. Abeer,
 *    2026-12-02: "add multiple calendar so that a particular user can be
 *    assigned different set of leaves for different period" — shows
 *    every period already on file for them, and "+ Add New Period"
 *    starts a fresh one instead of always overwriting whichever period
 *    happens to be "current."
 *  - Bulk (`bulkEmployeeOptions` set, `employee` null): a MultiSelect
 *    with Select All picks one or more employees, and Save assigns the
 *    SAME period+totals to every one of them.
 */
export default function LeaveBalanceModal({
  open,
  onClose,
  employee,
  initialBalance,
  bulkEmployeeOptions,
}: {
  open: boolean;
  onClose: () => void;
  employee: { id: string; name: string } | null;
  initialBalance?: LeaveBalance | null;
  bulkEmployeeOptions?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const isBulk = !employee && !!bulkEmployeeOptions;
  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([]);
  const [periods, setPeriods] = useState<LeaveBalance[]>([]);
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [annualTotal, setAnnualTotal] = useState(String(DEFAULT_ANNUAL_LEAVE_DAYS));
  const [sickTotal, setSickTotal] = useState(String(DEFAULT_SICK_LEAVE_DAYS));
  const [pending, startTransition] = useTransition();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function startNewPeriod() {
    const cy = calendarYearForDate();
    setPeriodStart(cy.start);
    setPeriodEnd(cy.end);
    setAnnualTotal(String(DEFAULT_ANNUAL_LEAVE_DAYS));
    setSickTotal(String(DEFAULT_SICK_LEAVE_DAYS));
  }

  function loadPeriod(b: LeaveBalance) {
    setPeriodStart(b.period_start);
    setPeriodEnd(b.period_end);
    setAnnualTotal(String(b.annual_total));
    setSickTotal(String(b.sick_total));
  }

  useEffect(() => {
    if (!open) return;
    setBulkSelectedIds([]);
    if (employee) {
      if (initialBalance) loadPeriod(initialBalance);
      else startNewPeriod();
      listLeaveBalancePeriodsAction(employee.id)
        .then(setPeriods)
        .catch(() => setPeriods([]));
    } else {
      setPeriods([]);
      startNewPeriod();
    }
    // Abeer, 2026-12-02: "not able to change the date and counts ... its
    // stuck there" — `employee`/`initialBalance` are built as new object
    // literals on every render of the PARENT (LeaveClient.tsx), so
    // depending on the objects themselves re-ran this effect — and reset
    // every field right back to the saved values — on ANY unrelated
    // re-render of the page, not just when the modal actually opened for
    // a genuinely different employee/balance. Depending on stable
    // primitives instead means this only fires when the real underlying
    // target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee?.id, initialBalance?.id, initialBalance?.updated_at]);

  // Abeer, 2026-12-02: "give an option to delete that calendar and if
  // superadmin wants to add a new one then he can" — removes one period
  // outright instead of only ever being able to overwrite it.
  async function deletePeriod(p: LeaveBalance) {
    const confirmed = await confirmToast(`Delete the ${p.period_start} – ${p.period_end} period? This can't be undone.`, {
      confirmLabel: "Delete",
    });
    if (!confirmed) return;
    setDeletingId(p.id);
    const result = await deleteLeaveBalanceAction(p.id);
    setDeletingId(null);
    if (!result.success) {
      toast.error(result.message);
      return;
    }
    toast.success(result.message);
    setPeriods((prev) => prev.filter((x) => x.id !== p.id));
    if (p.period_start === periodStart && p.period_end === periodEnd) startNewPeriod();
    router.refresh();
  }

  function save() {
    const targetIds = employee ? [employee.id] : bulkSelectedIds;
    if (targetIds.length === 0) {
      toast.error(isBulk ? "Select at least one employee." : "No employee selected.");
      return;
    }
    const annual = parseFloat(annualTotal);
    const sick = parseFloat(sickTotal);
    if (!periodStart || !periodEnd) {
      toast.error("Pick both a period start and end date.");
      return;
    }
    if (Number.isNaN(annual) || Number.isNaN(sick)) {
      toast.error("Annual and sick totals must be numbers.");
      return;
    }
    startTransition(async () => {
      const results = await Promise.all(
        targetIds.map((id) => upsertLeaveBalanceAction(id, periodStart, periodEnd, annual, sick))
      );
      const failed = results.find((r) => !r.success);
      if (!failed) {
        toast.success(
          targetIds.length > 1 ? `Leave balance saved for ${targetIds.length} employees.` : results[0].message
        );
        onClose();
        router.refresh();
      } else {
        toast.error(failed.message);
      }
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isBulk ? "Leave balance — Multiple Employees" : `Leave balance — ${employee?.name ?? ""}`}
    >
      <div className="flex flex-col gap-4">
        {isBulk ? (
          <div>
            <label className="text-sm text-muted mb-1 block">Employees</label>
            <MultiSelect
              selected={bulkSelectedIds}
              onChange={setBulkSelectedIds}
              placeholder="Select employees…"
              searchPlaceholder="Search employees…"
              options={(bulkEmployeeOptions ?? []).map((u) => ({ value: u.id, label: u.name }))}
            />
          </div>
        ) : (
          // Abeer, 2026-12-02: "where is the option to add the calendar
          // to add the leaves for different range" — this box (and the
          // "+ Add New Period" button inside it) used to only render once
          // at least one period already existed, so on a brand-new
          // employee there was no visible sign the feature existed at
          // all. Always shown now, empty state included.
          <div>
            <label className="text-sm text-muted mb-1 block">Periods for {employee?.name}</label>
            {periods.length === 0 ? (
              <p className="text-xs text-muted rounded-lg border border-[color:var(--glass-border)] px-2.5 py-2">
                No periods assigned yet — fill in the dates and totals below and save to create the first one.
              </p>
            ) : (
              <div className="flex flex-col gap-1 max-h-32 overflow-y-auto scrollbar-thin rounded-lg border border-[color:var(--glass-border)] p-1.5">
                {periods.map((p) => {
                  const active = p.period_start === periodStart && p.period_end === periodEnd;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center gap-1 rounded-md transition-colors ${
                        active ? "bg-accent/10" : "hover:bg-accent/10"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => loadPeriod(p)}
                        className={`flex-1 min-w-0 text-left text-xs px-2.5 py-1.5 ${active ? "text-accent font-medium" : ""}`}
                      >
                        {p.period_start} – {p.period_end}
                        <span className="text-muted"> · {p.annual_total} annual / {p.sick_total} sick</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deletePeriod(p)}
                        disabled={deletingId === p.id}
                        title="Delete this period"
                        className="shrink-0 p-1.5 mr-1 rounded text-red-600 hover:bg-red-500/10 dark:text-red-400 disabled:opacity-50"
                      >
                        <FaTrash className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <button type="button" onClick={startNewPeriod} className="text-xs font-medium text-accent hover:underline mt-1.5">
              + Add New Period
            </button>
          </div>
        )}
        <p className="text-sm text-muted">
          Set the annual/earned and sick leave totals for one period (defaults to the calendar
          year — edit the dates below for a different one). Approved leave requests within this
          period are subtracted automatically.
          {!isBulk && " An employee can hold several distinct periods — pick a date range that isn't already covered to add another one, rather than overwriting an existing period."}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-sm text-muted mb-1 block">Period start</label>
            <DatePicker value={periodStart} onChange={setPeriodStart} required placeholder="Period start date" />
          </div>
          <div>
            <label className="text-sm text-muted mb-1 block">Period end</label>
            <DatePicker
              value={periodEnd}
              onChange={setPeriodEnd}
              required
              placeholder="Period end date"
              minDate={periodStart || undefined}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-sm text-muted mb-1 block">Annual / Earned total</label>
            <input
              type="number"
              min={0}
              step={0.5}
              value={annualTotal}
              onChange={(e) => setAnnualTotal(e.target.value)}
              className="glass-input w-full px-3 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="text-sm text-muted mb-1 block">Sick total</label>
            <input
              type="number"
              min={0}
              step={0.5}
              value={sickTotal}
              onChange={(e) => setSickTotal(e.target.value)}
              className="glass-input w-full px-3 py-2.5 text-sm"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-sm">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={pending}
            className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
          >
            <FaCalendarCheck className="h-3.5 w-3.5" /> {pending ? "Saving…" : "Save Balance"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
