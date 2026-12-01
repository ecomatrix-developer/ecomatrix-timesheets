"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { format, parseISO, isValid } from "date-fns";
import { DayPicker, type DropdownProps, type DropdownNavProps } from "react-day-picker";
import { FaCalendarAlt, FaChevronDown } from "react-icons/fa";
import Select from "@/components/Select";

// Abeer, 2026-11-28: "this calendar in the date of joining its also
// completely fucked dropdown use our proper react date picker" —
// react-day-picker's own captionLayout="dropdown" renders a bare native
// <select> (see its Dropdown.js), and this app never imports RDP's own
// stylesheet (only a few CSS vars for day-cell colors), so that native
// select had no positioning/box styling at all and rendered as a raw,
// fully-expanded option list instead of a closed dropdown. These two
// swap RDP's month/year controls for the app's own styled Select
// component — same one used everywhere else — while still driving RDP's
// built-in month/year navigation, since handleMonthChange/handleYearChange
// inside DayPicker only ever read `e.target.value`.
function RdpDropdown({ options, value, onChange, disabled, className }: DropdownProps) {
  const stringOptions = (options ?? []).map((o) => ({ value: String(o.value), label: o.label }));
  return (
    <Select
      value={value === undefined || value === null ? "" : String(value)}
      onChange={(v) => onChange?.({ target: { value: v } } as unknown as React.ChangeEvent<HTMLSelectElement>)}
      options={stringOptions}
      disabled={disabled}
      className={className}
    />
  );
}

function RdpDropdownNav({ children, className }: DropdownNavProps) {
  return <div className={["flex items-center gap-1.5", className].filter(Boolean).join(" ")}>{children}</div>;
}

/**
 * A single-date popover picker — replaces the native <input type="date">
 * (whose calendar popup is the browser/OS's own widget: looks dated,
 * inconsistent across machines, and doesn't match the rest of the app's
 * UI) with the same react-day-picker calendar already used by
 * DateRangePicker/CompactDateRange. Value/onChange both use plain
 * "yyyy-MM-dd" strings so it drops into a form's hidden input exactly
 * like a native date input would.
 */
export default function DatePicker({
  value,
  onChange,
  name,
  placeholder = "Select date",
  disabled,
  required,
  minDate,
  className = "",
  // Abeer, 2026-11-28: "give filters to change the month as well there" —
  // the Date of Joining field can be years in the past, so clicking the
  // prev/next arrows one month at a time is impractical there. Opt-in
  // (default "label", today's plain prev/next arrows) so the other three
  // callers (Leave, Leave Balance modal, Reopen Timesheets) — all picking
  // dates within the current/next few months — render exactly as before.
  captionLayout = "label",
}: {
  value: string;
  onChange: (value: string) => void;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  minDate?: string;
  className?: string;
  captionLayout?: "label" | "dropdown";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [panelRect, setPanelRect] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const parsedValue = value ? parseISO(value) : undefined;
  const selected = parsedValue && isValid(parsedValue) ? parsedValue : undefined;
  const [calendarMonth, setCalendarMonth] = useState(() => selected ?? new Date());

  // Abeer, 2026-12-02: "fix this card, its not moving properly and not
  // responsive" — this always opened straight below the trigger with no
  // regard for how much room was actually there, so inside a tall modal
  // (e.g. the Leave Balance period-start field, near the very top) the
  // calendar ran off the bottom of the viewport with no way to reach the
  // rest of it. Same "flip to whichever side has more room, clamp to a
  // max height" pattern every other popover in the app already uses
  // (Select.tsx, MultiSelect.tsx, CompactDateRange.tsx).
  //
  // Abeer, 2026-12-02 (later): "the calendar opens at wrong position in
  // the request view" + same bug in "Add Leave for Employee" — that first
  // fix flipped above whenever spaceAbove was merely bigger than
  // spaceBelow, even when spaceAbove was itself small. For a field
  // roughly in the top third of the viewport (the common case — these
  // forms aren't tall modals), that meant squeezing a shrunken calendar
  // into a cramped gap above the field, pinned near y=8, which landed it
  // on top of the page's own header/title instead of near the field that
  // was actually clicked. Flipping above is only ever worth it when the
  // FULL calendar fits there — otherwise just open below and let the
  // existing maxHeight clamp + internal scroll (below) handle a tight
  // spot, same as it always did; that keeps the panel anchored right next
  // to whatever was clicked instead of jumping somewhere else entirely.
  const updatePanelRect = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const panelWidth = Math.min(300, window.innerWidth - 16);
    const desiredHeight = 380; // a DayPicker month grid + caption, roughly fixed
    const minUsableHeight = 240;
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const opensAbove = spaceBelow < minUsableHeight && spaceAbove >= desiredHeight;
    const maxHeight = Math.max(minUsableHeight, Math.min(desiredHeight, opensAbove ? spaceAbove : spaceBelow));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
    setPanelRect({
      top: opensAbove ? rect.top - maxHeight - 6 : rect.bottom + 6,
      left,
      maxHeight,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    setCalendarMonth(selected ?? new Date());
    updatePanelRect();
    window.addEventListener("scroll", updatePanelRect, true);
    window.addEventListener("resize", updatePanelRect);
    return () => {
      window.removeEventListener("scroll", updatePanelRect, true);
      window.removeEventListener("resize", updatePanelRect);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, updatePanelRect]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node;
      // The month/year Select panel (captionLayout="dropdown") portals
      // straight onto document.body, so it's never a DOM descendant of
      // panelRef even while it's visually nested inside this calendar —
      // without this check, clicking a month/year option looked like an
      // outside click and closed the whole calendar before the pick
      // registered. See the matching comment in Select.tsx.
      if (target instanceof Element && target.closest("[data-popover-panel]")) return;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        setOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function handleSelect(day: Date | undefined) {
    if (!day) return;
    onChange(format(day, "yyyy-MM-dd"));
    setOpen(false);
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {name && <input type="hidden" name={name} value={value} required={required} />}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`glass-input w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium text-left transition-all ${
          open ? "ring-2 ring-accent/30 border-accent" : ""
        } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
      >
        <span className={`flex items-center gap-2 ${selected ? "text-foreground" : "text-muted font-normal"}`}>
          <FaCalendarAlt className="h-3.5 w-3.5 shrink-0 text-accent" />
          {selected ? format(selected, "LLL d, yyyy") : placeholder}
        </span>
        <FaChevronDown className={`h-3 w-3 text-muted transition-transform shrink-0 ${open ? "rotate-180 text-accent" : ""}`} />
      </button>

      {open &&
        panelRect &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Choose date"
            style={{
              position: "fixed",
              top: panelRect.top,
              left: panelRect.left,
              width: "min(300px, calc(100vw - 1rem))",
              maxHeight: panelRect.maxHeight,
            }}
            className="z-[140] overflow-y-auto scrollbar-thin rounded-xl glass-strong p-2"
          >
            <DayPicker
              className="date-range-calendar"
              mode="single"
              selected={selected}
              onSelect={handleSelect}
              month={calendarMonth}
              onMonthChange={setCalendarMonth}
              weekStartsOn={1}
              showOutsideDays
              disabled={minDate ? { before: parseISO(minDate) } : undefined}
              captionLayout={captionLayout}
              components={{ Dropdown: RdpDropdown, DropdownNav: RdpDropdownNav }}
            />
          </div>,
          document.body
        )}
    </div>
  );
}
