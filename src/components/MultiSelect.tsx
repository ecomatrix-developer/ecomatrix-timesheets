"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { FaCheck, FaChevronDown, FaSearch, FaTimes } from "react-icons/fa";

export interface MultiSelectOption {
  value: string;
  label: string;
}

/**
 * A searchable dropdown supporting either multi-selection (checkboxes +
 * Select All/Clear All) or single-selection (click an option to choose it
 * and close) behind one component — Insights needs both: Employee/Client
 * as true multiselects with "select all", and Project as a single-select
 * with the same search-to-narrow-the-list affordance the Projects page's
 * search box gives. Same portal/position/outside-click pattern as Select.tsx.
 */
export default function MultiSelect({
  options,
  selected,
  onChange,
  placeholder = "All",
  multiple = true,
  searchable = true,
  searchPlaceholder = "Search…",
  disabled,
  className = "",
  extraFilters,
}: {
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  multiple?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  className?: string;
  // Abeer, 2026-12-01: "give the filters there itself so that we can
  // select the list from there itself" — extra narrowing controls (e.g.
  // Insights' Project Status/Category pills) rendered INSIDE the same
  // dropdown panel, above the option list, instead of as a separate panel
  // elsewhere on the page. Non-scrolling; only the option list below it
  // scrolls.
  extraFilters?: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelRect, setPanelRect] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, search]);

  const updatePanelRect = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const extraAllowance = extraFilters ? 140 : 0;
    const desiredHeight = Math.min(420, Math.max(160, options.length * 36) + extraAllowance);
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const opensAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(desiredHeight, opensAbove ? spaceAbove : spaceBelow));
    // Abeer, 2026-12-01: "make it a little broad in size so that all
    // filter fit in a single row" — extraFilters (Status/Category pills)
    // need real width to lay out in one row each; widen well past the
    // trigger button's own width when present, same as the search bar
    // below it still being free to wrap on a narrow screen.
    const minWidth = extraFilters ? 380 : 220;
    const width = Math.min(Math.max(rect.width, minWidth), window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setPanelRect({
      top: opensAbove ? rect.top - maxHeight - 6 : rect.bottom + 6,
      left,
      width,
      maxHeight,
    });
  }, [options.length, extraFilters]);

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

  useLayoutEffect(() => {
    if (!isOpen) return;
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
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  function open() {
    setSearch("");
    setIsOpen(true);
  }

  function toggleValue(value: string) {
    if (!multiple) {
      onChange([value]);
      setIsOpen(false);
      return;
    }
    const next = selectedSet.has(value) ? selected.filter((v) => v !== value) : [...selected, value];
    onChange(next);
  }

  function selectAll() {
    onChange(options.map((o) => o.value));
  }
  function clearAll() {
    onChange([]);
  }

  const label = useMemo(() => {
    if (selected.length === 0) return placeholder;
    if (!multiple) {
      return options.find((o) => o.value === selected[0])?.label ?? placeholder;
    }
    if (selected.length === options.length && options.length > 0) return `All (${options.length})`;
    if (selected.length === 1) {
      return options.find((o) => o.value === selected[0])?.label ?? "1 selected";
    }
    return `${selected.length} selected`;
  }, [selected, options, placeholder, multiple]);

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => (isOpen ? setIsOpen(false) : open())}
        className={`glass-input w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium text-left transition-all ${
          isOpen ? "ring-2 ring-accent/30 border-accent" : ""
        } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
      >
        <span
          title={label}
          className={`min-w-0 truncate ${selected.length > 0 ? "text-foreground" : "text-muted font-normal"}`}
        >
          {label}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {!multiple && selected.length > 0 && (
            <FaTimes
              className="h-3 w-3 text-muted hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onChange([]);
              }}
            />
          )}
          <FaChevronDown className={`h-3 w-3 text-muted transition-transform ${isOpen ? "rotate-180 text-accent" : ""}`} />
        </span>
      </button>

      {isOpen &&
        panelRect &&
        createPortal(
          <AnimatePresence>
            <motion.div
              ref={panelRef}
              data-popover-panel="true"
              initial={{ opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.12 }}
              style={{ position: "fixed", top: panelRect.top, left: panelRect.left, width: panelRect.width, maxHeight: panelRect.maxHeight }}
              className="z-[140] glass-strong rounded-xl overflow-hidden flex flex-col"
            >
              {searchable && (
                <div className="relative shrink-0 p-2 border-b border-[color:var(--glass-border)]">
                  <input
                    autoFocus
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="glass-input w-full pl-8 pr-7 py-1.5 text-xs"
                  />
                  <FaSearch className="absolute left-4 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-muted hover:text-foreground"
                    >
                      <FaTimes className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
              {multiple && options.length > 0 && (
                <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[color:var(--glass-border)] shrink-0">
                  <button type="button" onClick={selectAll} className="text-[11px] font-medium text-accent hover:underline">
                    Select All
                  </button>
                  <span className="text-muted text-[11px]">·</span>
                  <button type="button" onClick={clearAll} className="text-[11px] font-medium text-muted hover:text-foreground hover:underline">
                    Clear All
                  </button>
                </div>
              )}
              {extraFilters && (
                <div className="shrink-0 border-b border-[color:var(--glass-border)] px-2.5 py-2 max-h-36 overflow-y-auto scrollbar-thin">
                  {extraFilters}
                </div>
              )}
              <div className="overflow-y-auto scrollbar-thin py-1.5 flex-1 min-h-0">
                {filteredOptions.length === 0 ? (
                  <p className="px-3.5 py-2 text-sm text-muted">No options.</p>
                ) : (
                  filteredOptions.map((opt) => {
                    const isSelected = selectedSet.has(opt.value);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => toggleValue(opt.value)}
                        className={`w-full flex items-center gap-2 px-3.5 py-2 text-sm text-left transition-colors ${
                          isSelected ? "bg-accent/10 text-accent font-semibold" : "text-foreground hover:bg-accent/10"
                        }`}
                      >
                        {multiple && (
                          <span
                            className={`shrink-0 h-3.5 w-3.5 rounded border flex items-center justify-center ${
                              isSelected ? "bg-accent border-accent" : "border-[color:var(--glass-border)]"
                            }`}
                          >
                            {isSelected && <FaCheck className="h-2 w-2 text-white" />}
                          </span>
                        )}
                        <span className="min-w-0 truncate" title={opt.label}>
                          {opt.label}
                        </span>
                        {!multiple && isSelected && <FaCheck className="h-3 w-3 shrink-0 ml-auto" />}
                      </button>
                    );
                  })
                )}
              </div>
            </motion.div>
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
