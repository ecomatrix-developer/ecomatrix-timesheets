"use client";

import { useEffect, useRef, useState, useLayoutEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { FaCheck, FaChevronDown } from "react-icons/fa";

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * A fully custom, React-driven dropdown — replaces the native <select>
 * (which looks dated and inconsistent across browsers/OSes) everywhere in
 * the app. Keyboard-accessible (Enter/Space to open, Escape to close,
 * click-outside to close), animated open/close via Framer Motion, and
 * shows a checkmark next to the currently selected option.
 */
export default function Select({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled,
  className = "",
  // Abeer, 2026-11-29: "give a scrollbar there in that leave dropdown" —
  // the day-by-day leave-type picker drops this into a very narrow
  // column (flex-1 next to a date label and a toggle button), and
  // multi-word labels like "Special Vacation Banking" were wrapping to
  // 2-3 lines each with the default break-words behavior, ballooning the
  // trigger button and the options panel instead of just scrolling.
  // compact truncates with an ellipsis (full text still on hover via
  // title) so every row stays one line and the panel's existing
  // overflow-y-auto actually does something. Opt-in — default
  // (break-words) is unchanged for every other Select in the app.
  compact = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelRect, setPanelRect] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Recompute the dropdown panel's screen position every time it opens — it
  // renders via a portal into document.body (see below) so it can't be
  // clipped by an ancestor's overflow:hidden/auto (e.g. a modal's scroll
  // container or a rounded table wrapper), which was cutting the panel off
  // or making it effectively unusable inside CommentModal's row table.
  const updatePanelRect = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const desiredHeight = Math.min(288, Math.max(120, options.length * 40));
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const opensAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(96, Math.min(desiredHeight, opensAbove ? spaceAbove : spaceBelow));
    const width = Math.min(rect.width, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setPanelRect({
      top: opensAbove ? rect.top - maxHeight - 6 : rect.bottom + 6,
      left,
      width,
      maxHeight,
    });
  }, [options.length]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePanelRect();
    window.addEventListener("scroll", updatePanelRect, true);
    window.addEventListener("resize", updatePanelRect);
    return () => {
      window.removeEventListener("scroll", updatePanelRect, true);
      window.removeEventListener("resize", updatePanelRect);
    };
  }, [isOpen, updatePanelRect]);

  function handleSelect(optionValue: string) {
    onChange(optionValue);
    setIsOpen(false);
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setIsOpen(false);
        }}
        className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border bg-white text-sm font-medium text-left transition-all shadow-sm ${
          isOpen
            ? "ring-2 ring-accent border-accent"
            : "border-gray-200 hover:border-gray-300"
        } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
      >
        <span
          title={compact && selected ? selected.label : undefined}
          className={`${compact ? "min-w-0 truncate" : "break-words"} ${selected ? "text-foreground" : "text-gray-400 font-normal"}`}
        >
          {selected ? selected.label : placeholder}
        </span>
        <FaChevronDown
          className={`h-3 w-3 text-gray-400 transition-transform shrink-0 ${
            isOpen ? "rotate-180 text-accent" : ""
          }`}
        />
      </button>

      {isOpen &&
        panelRect &&
        createPortal(
          <AnimatePresence>
            <motion.div
              ref={panelRef}
              // Abeer, 2026-11-28: "when i click on month then year it gets
              // closed not letting me to select date" — this panel renders
              // via a portal straight onto document.body, so when Select is
              // nested inside another popover (e.g. DatePicker's calendar),
              // it is NOT a DOM descendant of that ancestor popover's own
              // panel ref even though it looks nested on screen. The
              // ancestor's outside-click handler saw every click inside
              // here as "outside" and closed itself before the selection
              // could register. This marker lets any ancestor popover's
              // outside-click check explicitly exempt clicks in here.
              data-popover-panel="true"
              initial={{ opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.12 }}
              style={{
                position: "fixed",
                top: panelRect.top,
                left: panelRect.left,
                width: panelRect.width,
                maxHeight: panelRect.maxHeight,
              }}
              className="z-[140] bg-white rounded-xl shadow-xl border border-gray-200 py-1.5 overflow-y-auto scrollbar-thin"
            >
              {options.length === 0 ? (
                <p className="px-3.5 py-2 text-sm text-muted">No options.</p>
              ) : (
                options.map((opt) => {
                  const isSelected = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelect(opt.value)}
                      className={`w-full flex items-center justify-between gap-2 px-3.5 py-2 text-sm text-left transition-colors ${
                        isSelected
                          ? "bg-accent/10 text-accent font-semibold"
                          : "text-foreground hover:bg-gray-50"
                      }`}
                    >
                      <span
                        className={compact ? "min-w-0 truncate" : "break-words"}
                        title={compact ? opt.label : undefined}
                      >
                        {opt.label}
                      </span>
                      {isSelected && <FaCheck className="h-3 w-3 shrink-0" />}
                    </button>
                  );
                })
              )}
            </motion.div>
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
