"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { motion, AnimatePresence } from "framer-motion";
import type { Client, Project, ProjectScope, ProjectType } from "@/lib/types";
import type { SortKey } from "./page";
import { RETIRED_SCOPE_NAMES } from "@/lib/projectCategories";
import { PROJECT_STATUSES } from "@/lib/constants";
import { deleteProjectAction } from "@/app/(actions)/projectActions";
import Modal from "@/components/Modal";
import Select from "@/components/Select";
import Pagination from "@/components/Pagination";
import { PAGE_SIZE } from "@/lib/constants";
import { toast } from "@/lib/toast";
import { FaPlus, FaSearch, FaTimes, FaEdit, FaTrash, FaFolderOpen, FaSort, FaSortUp, FaSortDown } from "react-icons/fa";

// Fixed "en-US" locale, not the runtime's default — avoids a hydration
// mismatch between the server's and browser's default locale.
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

const STATUS_COLORS: Record<string, string> = {
  active: "bg-success/10 text-success border-success/30",
  completed: "bg-info/10 text-info border-info/30",
  "re-work": "bg-warning/10 text-warning border-warning/30",
  archived: "glass-inset text-muted border-[color:var(--glass-border)]",
};

const PROJECT_TYPES: ProjectType[] = ["Energy Modelling", "BIM and AutoCad"];
const TYPE_COLORS: Record<string, string> = {
  "Energy Modelling": "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800/50",
  "BIM and AutoCad": "bg-teal-100 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800/50",
};

// v3.0 (supabase_patch_9/13): scope names are DB-driven (Energy, BIM -
// Revit, BIM - CAD, Marketing & BD, ...), so colors can't be hardcoded per
// name the way the old 2-value TYPE_COLORS is — cycle through a small
// fixed palette, deterministic per name so the same scope always gets the
// same color across reloads.
const SCOPE_BADGE_PALETTE = [
  "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800/50",
  "bg-teal-100 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800/50",
  "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50",
  "bg-sky-100 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/50",
  "bg-pink-100 text-pink-700 border-pink-200 dark:bg-pink-950/40 dark:text-pink-300 dark:border-pink-800/50",
  "bg-lime-100 text-lime-700 border-lime-200 dark:bg-lime-950/40 dark:text-lime-300 dark:border-lime-800/50",
];
function scopeBadgeClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return SCOPE_BADGE_PALETTE[hash % SCOPE_BADGE_PALETTE.length];
}

export default function ProjectsClient({
  projects,
  selectedStatuses,
  selectedTypes,
  scopes = [],
  selectedScopes = [],
  clients = [],
  selectedClientId = null,
  scopeNamesByProject = {},
  searchTerm,
  page,
  totalPages,
  totalItems,
  sortBy = "created_at",
  sortAsc = false,
}: {
  projects: Project[];
  selectedStatuses: string[];
  selectedTypes: string[];
  // v3.0 — all optional/defaulted so this component still works exactly
  // as before for any caller that predates patch_9.
  scopes?: ProjectScope[];
  selectedScopes?: string[];
  // Abeer, 2026-11-27: "in the projects page show the client filter so
  // that we can select from client as well."
  clients?: Client[];
  selectedClientId?: string | null;
  scopeNamesByProject?: Record<string, string[]>;
  searchTerm: string;
  page: number;
  totalPages: number;
  totalItems: number;
  // Abeer, 2026-11-27: "when we click the headers such as dates, project
  // names, number it should do sorting."
  sortBy?: SortKey;
  sortAsc?: boolean;
}) {
  const router = useRouter();
  const [search, setSearch] = useState(searchTerm);
  const [statuses, setStatuses] = useState<string[]>(selectedStatuses);
  const [types, setTypes] = useState<string[]>(selectedTypes);
  const [scopeFilter, setScopeFilter] = useState<string[]>(selectedScopes);
  const [clientFilter, setClientFilter] = useState<string>(selectedClientId ?? "");
  const [pending, startTransition] = useTransition();
  const [toDelete, setToDelete] = useState<Project | null>(null);
  const useScopeFilter = scopes.length > 0;

  // Changing filters always resets to page 1 — a filtered result set
  // rarely has as many pages as the unfiltered one, and staying on e.g.
  // page 5 could land past the end of the new results.
  // The server defaults to the "active" status filter only when `status`
  // is entirely absent from the URL — so once the user has touched the
  // status filter at all (even to clear every chip), we always include an
  // explicit (possibly empty) `status` marker to opt out of that default.
  // The current sort always carries through (every caller already passes
  // the live sortBy/sortAsc from props) so changing a filter never resets
  // the column you just sorted by.
  function applyFilters(
    nextStatuses: string[],
    nextTypes: string[],
    nextSearch: string,
    nextScopes: string[] = scopeFilter,
    nextClientId: string = clientFilter
  ) {
    const params = new URLSearchParams();
    if (nextStatuses.length > 0) {
      nextStatuses.forEach((s) => params.append("status", s));
    } else {
      params.set("status", "");
    }
    nextTypes.forEach((t) => params.append("project_type", t));
    nextScopes.forEach((s) => params.append("scope", s));
    if (nextClientId) params.set("client_id", nextClientId);
    if (nextSearch) params.set("search_term", nextSearch);
    params.set("sort", sortBy);
    params.set("dir", sortAsc ? "asc" : "desc");
    router.push(`/projects?${params.toString()}`);
    // Next's client router cache can otherwise serve a stale RSC response
    // for a (filters, page) combination visited earlier in this session.
    router.refresh();
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams();
    if (statuses.length > 0) {
      statuses.forEach((s) => params.append("status", s));
    } else {
      params.set("status", "");
    }
    types.forEach((t) => params.append("project_type", t));
    scopeFilter.forEach((s) => params.append("scope", s));
    if (clientFilter) params.set("client_id", clientFilter);
    if (search) params.set("search_term", search);
    params.set("page", String(nextPage));
    params.set("sort", sortBy);
    params.set("dir", sortAsc ? "asc" : "desc");
    router.push(`/projects?${params.toString()}`);
    router.refresh();
  }

  function handleClientFilterChange(value: string) {
    setClientFilter(value);
    applyFilters(statuses, types, search, scopeFilter, value);
  }

  // Clicking the already-active column flips direction; clicking a new
  // column starts ascending (A-Z / 1-2-3 reads naturally first), except
  // Created At, where newest-first is the more useful first click.
  function handleSort(column: SortKey) {
    const nextAsc = column === sortBy ? !sortAsc : column === "created_at" ? false : true;
    const params = new URLSearchParams();
    if (statuses.length > 0) {
      statuses.forEach((s) => params.append("status", s));
    } else {
      params.set("status", "");
    }
    types.forEach((t) => params.append("project_type", t));
    scopeFilter.forEach((s) => params.append("scope", s));
    if (clientFilter) params.set("client_id", clientFilter);
    if (search) params.set("search_term", search);
    params.set("sort", column);
    params.set("dir", nextAsc ? "asc" : "desc");
    router.push(`/projects?${params.toString()}`);
    router.refresh();
  }

  function SortHeader({ column, label, className = "" }: { column: SortKey; label: string; className?: string }) {
    const active = sortBy === column;
    return (
      <th className={`px-4 py-3 ${className}`}>
        <button
          type="button"
          onClick={() => handleSort(column)}
          className={`inline-flex items-center gap-1.5 hover:text-foreground transition-colors ${
            active ? "text-foreground font-semibold" : ""
          }`}
        >
          {label}
          {active ? sortAsc ? <FaSortUp className="h-3 w-3" /> : <FaSortDown className="h-3 w-3" /> : <FaSort className="h-3 w-3 text-muted opacity-50" />}
        </button>
      </th>
    );
  }

  function toggleStatus(status: string) {
    const next = statuses.includes(status)
      ? statuses.filter((s) => s !== status)
      : [...statuses, status];
    setStatuses(next);
    applyFilters(next, types, search);
  }

  function toggleType(type: string) {
    const next = types.includes(type) ? types.filter((t) => t !== type) : [...types, type];
    setTypes(next);
    applyFilters(statuses, next, search);
  }

  function toggleScopeFilter(name: string) {
    const next = scopeFilter.includes(name)
      ? scopeFilter.filter((s) => s !== name)
      : [...scopeFilter, name];
    setScopeFilter(next);
    applyFilters(statuses, types, search, next);
  }

  // Live search: debounce keystrokes instead of waiting for a full submit,
  // so results update shortly after the user stops typing rather than
  // requiring them to press Enter / click Search.
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      applyFilters(statuses, types, search);
    }, 350);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    applyFilters(statuses, types, search);
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const name = toDelete.name;
    startTransition(async () => {
      try {
        await deleteProjectAction(toDelete.id);
        toast.success(`"${name}" deleted.`);
        setToDelete(null);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not delete project.");
      }
    });
  }

  return (
    <div className="w-full">
      <div className="flex flex-col gap-4 mb-6 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Projects</h1>
          <p className="text-muted text-sm">{totalItems} matching projects</p>
        </div>
        <div className="flex flex-wrap items-center justify-start gap-2 xl:justify-end">
          <Link href="/projects/create">
            <motion.span
              whileTap={{ scale: 0.96 }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm cursor-pointer"
            >
              <FaPlus className="h-3 w-3" /> Create Project
            </motion.span>
          </Link>
        </div>
      </div>

      <div className="glass p-4 mb-6 flex flex-col gap-4">
        <form onSubmit={handleSearchSubmit} className="flex gap-2">
          <div className="relative flex-1">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by project name, project #, client, or category…"
              className="glass-input w-full pl-9 pr-8 py-2 text-sm"
            />
            <FaSearch className="absolute left-3 top-3 h-3.5 w-3.5 text-muted" />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  applyFilters(statuses, types, "");
                }}
                className="absolute right-3 top-3 text-muted hover:text-foreground"
              >
                <FaTimes className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button type="submit" className="btn-ghost inline-flex items-center gap-2 px-4 py-2 text-sm">
            <FaSearch className="h-3 w-3" /> Search
          </button>
          {(search || statuses.length > 0 || types.length > 0 || scopeFilter.length > 0 || clientFilter) && (
            <button
              type="button"
              onClick={() => {
                if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
                setSearch("");
                setStatuses([]);
                setTypes([]);
                setScopeFilter([]);
                setClientFilter("");
                // Explicit empty `status` marker: "cleared", not "untouched"
                // — otherwise the page would fall back to its active-only
                // default instead of actually showing every status.
                const params = new URLSearchParams({ status: "" });
                router.push(`/projects?${params.toString()}`);
                router.refresh();
              }}
              className="px-3 py-2 text-sm text-danger hover:bg-danger/10 rounded-lg transition-colors border border-danger/30"
            >
              Clear Filters
            </button>
          )}
        </form>
        <div>
          <span className="text-xs text-muted font-medium mb-1.5 block">Filter by Status:</span>
          <div className="flex flex-wrap gap-2">
            {PROJECT_STATUSES.map((status) => {
              const active = statuses.includes(status);
              return (
                <button
                  key={status}
                  onClick={() => toggleStatus(status)}
                  className={`text-xs px-3 py-1.5 rounded-full border transition-colors ${
                    active
                      ? STATUS_COLORS[status]
                      : "border-[color:var(--glass-border)] text-muted hover:text-foreground hover:bg-accent/10"
                  }`}
                >
                  {status}
                </button>
              );
            })}
          </div>
        </div>
        <div className="pt-2 border-t border-[color:var(--glass-border)] flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <span className="text-xs text-muted font-medium mb-1.5 block">
              Filter by Category / Type:
            </span>
            <div className="flex flex-wrap gap-2">
              {/* v3.0: once scopes exist (supabase_patch_9), filter by the
                  real DB-driven category — Energy, BIM - Revit, BIM - CAD,
                  Marketing & BD, etc. — instead of the old flat project_type,
                  which otherwise hides Marketing & BD under "BIM and AutoCad".
                  Falls back to the original 2 project_type chips, byte-for-
                  byte, until that migration has run. */}
              {useScopeFilter
                ? scopes
                    .filter((s) => !RETIRED_SCOPE_NAMES.has(s.name))
                    .map((s) => {
                      const active = scopeFilter.includes(s.name);
                      return (
                        <button
                          key={s.id}
                          onClick={() => toggleScopeFilter(s.name)}
                          className={`text-xs px-3 py-1.5 rounded-full border transition-colors ${
                            active
                              ? scopeBadgeClass(s.name)
                              : "border-[color:var(--glass-border)] text-muted hover:text-foreground hover:bg-accent/10"
                          }`}
                        >
                          {s.name}
                        </button>
                      );
                    })
                : PROJECT_TYPES.map((type) => {
                    const active = types.includes(type);
                    return (
                      <button
                        key={type}
                        onClick={() => toggleType(type)}
                        className={`text-xs px-3 py-1.5 rounded-full border transition-colors ${
                          active
                            ? TYPE_COLORS[type]
                            : "border-[color:var(--glass-border)] text-muted hover:text-foreground hover:bg-accent/10"
                        }`}
                      >
                        {type}
                      </button>
                    );
                  })}
            </div>
          </div>
          {/* Abeer, 2026-11-27: "the client filter make it proper font and
              formatting as per the project filter and make it to right
              side in the existing row not a new row" — same label
              convention as Category/Type, same row, right-aligned; a
              dropdown rather than a pill bar since the client list can
              grow unbounded, unlike the small fixed set of statuses/types. */}
          {clients.length > 0 && (
            <div className="min-w-0 w-full sm:w-auto">
              <span className="text-xs text-muted font-medium mb-1.5 block">Filter by Client:</span>
              <Select
                value={clientFilter}
                onChange={handleClientFilterChange}
                placeholder="All Clients"
                options={[
                  { value: "", label: "All Clients" },
                  ...clients.map((c) => ({ value: c.id, label: `${c.short_code} — ${c.name}` })),
                ]}
                className="w-full sm:w-56"
              />
            </div>
          )}
        </div>
      </div>

      <div className="glass overflow-x-auto scrollbar-thin">
        <table className="w-full text-sm min-w-[980px]">
          <thead>
            <tr className="text-left text-muted border-b border-[color:var(--glass-border)] glass-inset">
              <SortHeader column="created_at" label="Created At" />
              <SortHeader column="number" label="Number" />
              <th className="px-4 py-3">Client</th>
              <th className="px-4 py-3">Client&apos;s Project #</th>
              <SortHeader column="name" label="Name" />
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <AnimatePresence>
              {projects.map((p, i) => (
                <motion.tr
                  key={p.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ delay: Math.min(i * 0.02, 0.4) }}
                  className="border-b border-[color:var(--glass-border)] hover:bg-accent/5"
                >
                  <td className="px-4 py-3 text-muted whitespace-nowrap">{formatDate(p.created_at)}</td>
                  <td className="px-4 py-3 text-muted whitespace-nowrap">{p.project_number ?? "—"}</td>
                  <td className="px-4 py-3">{p.client_name}</td>
                  <td className="px-4 py-3 text-muted">{p.client_project_number ?? "—"}</td>
                  <td className="px-4 py-3">{p.name}</td>
                  <td className="px-4 py-3">
                    {/* v3.0: prefer the real scope name(s) once assigned —
                        a legacy/unscoped project (pre-patch_9, or
                        genuinely never given a scope) falls back to the
                        old project_type label so nothing goes blank. */}
                    {(scopeNamesByProject[p.id] ?? []).length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {scopeNamesByProject[p.id].map((name) => (
                          <span
                            key={name}
                            className={`text-xs px-2 py-1 rounded-full border whitespace-nowrap ${scopeBadgeClass(name)}`}
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span
                        className={`text-xs px-2 py-1 rounded-full border whitespace-nowrap ${
                          TYPE_COLORS[p.project_type] ?? ""
                        }`}
                      >
                        {p.project_type}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`text-xs px-2 py-1 rounded-full border ${
                        STATUS_COLORS[p.status] ?? ""
                      }`}
                    >
                      {p.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted max-w-[220px] truncate" title={p.description ?? undefined}>
                    {p.description ?? "—"}
                  </td>
                  <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                    <Link
                      href={`/projects/${p.id}/edit`}
                      className="inline-flex items-center gap-1 text-accent hover:underline text-xs"
                    >
                      <FaEdit className="h-3 w-3" /> Edit
                    </Link>
                    <button
                      onClick={() => setToDelete(p)}
                      className="inline-flex items-center gap-1 text-danger hover:underline text-xs"
                    >
                      <FaTrash className="h-3 w-3" /> Delete
                    </button>
                  </td>
                </motion.tr>
              ))}
            </AnimatePresence>
            {projects.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-10 text-center text-muted">
                  <FaFolderOpen className="mx-auto mb-3 h-8 w-8 text-muted opacity-50" />
                  No projects match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        page={page}
        totalPages={totalPages}
        totalItems={totalItems}
        pageSize={PAGE_SIZE}
        onPageChange={goToPage}
      />

      <Modal open={!!toDelete} onClose={() => setToDelete(null)} title="Delete project?">
        <p className="text-sm text-muted mb-4">
          This will permanently delete <strong>{toDelete?.name}</strong> and all
          timesheet entries logged against it. This cannot be undone.
        </p>
        <div className="flex justify-end gap-2">
          <button className="btn-ghost px-4 py-2 text-sm" onClick={() => setToDelete(null)}>
            Cancel
          </button>
          <button
            className="btn-danger px-4 py-2 text-sm"
            onClick={confirmDelete}
            disabled={pending}
          >
            {pending ? "Deleting…" : "Delete"}
          </button>
        </div>
      </Modal>
    </div>
  );
}
