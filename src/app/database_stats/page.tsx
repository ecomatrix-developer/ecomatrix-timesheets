import { redirect } from "next/navigation";
import { unstable_cache } from "next/cache";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import PageTransition from "@/components/PageTransition";
import GlassCard from "@/components/GlassCard";
import CountUpStat from "@/components/CountUpStat";
import ReportTriggerPanel from "@/components/ReportTriggerPanel";
import DatabaseStatsClient from "./DatabaseStatsClient";
import DateRangePicker from "@/components/DateRangePicker";
import { getDateBuckets, resolveDateRange } from "@/lib/dateRange";
import { PAGE_SIZE } from "@/lib/constants";
import type { PublicUser, Project } from "@/lib/types";
import { FaDatabase } from "react-icons/fa";

export const dynamic = "force-dynamic";

async function countRows(table: string): Promise<number> {
  const { count, error } = await supabaseAdmin.from(table).select("*", { count: "exact", head: true });
  if (error) throw error;
  return count ?? 0;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = -1;
  do {
    value /= 1024;
    unitIndex++;
  } while (value >= 1024 && unitIndex < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

interface TableSizeRow {
  database_name: string;
  total_size_bytes: number;
  table_name: string;
  table_size_bytes: number;
}

interface DatabaseStatsParams {
  dateFrom: string;
  dateTo: string;
  usersPage: number;
  projectsPage: number;
}

// Abeer, 2026-11-23: "add proper caching to these pages ... Database Stats
// ... only leave reports, timesheets as without caching." Every query this
// page runs is wrapped in one cached call keyed by the actual date range +
// pagination — a different range/page is simply a different cache entry.
// Busted by revalidateTag("database-stats") from deleteOldEntriesAction,
// deleteEmployeeAction, createEmployeeAction, and the project create/
// update/delete actions (all of which change a number shown here).
const getDatabaseStatsUncached = async ({ dateFrom, dateTo, usersPage, projectsPage }: DatabaseStatsParams) => {
  const usersFrom = (usersPage - 1) * PAGE_SIZE;
  const usersTo = usersFrom + PAGE_SIZE - 1;
  const projectsFrom = (projectsPage - 1) * PAGE_SIZE;
  const projectsTo = projectsFrom + PAGE_SIZE - 1;

  // None of these queries depend on each other's results — they used to run
  // in four separate sequential stages (whole-table counts, then period
  // counts, then the size RPC, then paged users, then paged projects, then
  // one count per date bucket); now they all fire at once.
  const [
    users,
    projects,
    entries,
    submittedDays,
    submittedWeeks,
    periodEntries,
    periodSubmittedDays,
    sizeRpc,
    usersPageRes,
    projectsPageRes,
    rangeStats,
  ] = await Promise.all([
    countRows("users"),
    countRows("projects"),
    countRows("timesheet_entries"),
    countRows("submitted_days"),
    countRows("submitted_weeks"),
    supabaseAdmin
      .from("timesheet_entries")
      .select("id", { count: "exact", head: true })
      .gte("entry_date", dateFrom)
      .lte("entry_date", dateTo),
    supabaseAdmin
      .from("submitted_days")
      .select("id", { count: "exact", head: true })
      .gte("entry_date", dateFrom)
      .lte("entry_date", dateTo),
    // Real on-disk size via the get_database_size_stats() RPC (see
    // supabase_patch_3_database_size_rpc.sql). Falls back gracefully to
    // row-count-only display if the function hasn't been created yet.
    supabaseAdmin.rpc("get_database_size_stats"),
    supabaseAdmin
      .from("users")
      .select("id, mongo_id, username, name, role, created_at, updated_at", { count: "exact" })
      .order("username")
      .range(usersFrom, usersTo),
    supabaseAdmin.from("projects").select("*", { count: "exact" }).order("name").range(projectsFrom, projectsTo),
    Promise.all(
      getDateBuckets(dateFrom, dateTo).map(async (bucket) => {
        const { count, error } = await supabaseAdmin
          .from("timesheet_entries")
          .select("id", { count: "exact", head: true })
          .gte("entry_date", bucket.from)
          .lte("entry_date", bucket.to);
        if (error) throw error;
        return { label: bucket.label, count: count ?? 0 };
      })
    ),
  ]);
  const totalRows = users + projects + entries + submittedDays + submittedWeeks;

  if (periodEntries.error) throw periodEntries.error;
  if (periodSubmittedDays.error) throw periodSubmittedDays.error;

  const sizeStats: TableSizeRow[] | null = sizeRpc.error ? null : (sizeRpc.data as TableSizeRow[]);
  const totalSizeBytes = sizeStats?.[0]?.total_size_bytes ?? null;
  const tableSizes = sizeStats
    ? [...sizeStats]
        .filter((r) => !r.table_name.startsWith("staging_mongo_"))
        .sort((a, b) => b.table_size_bytes - a.table_size_bytes)
    : [];

  const { data: pagedUsers, count: usersCount, error: usersErr } = usersPageRes;
  if (usersErr) throw usersErr;

  const { data: pagedProjects, count: projectsCount, error: projectsErr } = projectsPageRes;
  if (projectsErr) throw projectsErr;

  // v3.0 (2026-11-21): absorbs the old standalone /delete_old_entries page
  // ("move that to the database stats itself... make that as last option")
  // — same queries that page used to run, now feeding a section at the
  // bottom of this one instead of a separate route.
  const [{ data: earliestRow }, { data: latestRow }] = await Promise.all([
    supabaseAdmin.from("timesheet_entries").select("entry_date").order("entry_date", { ascending: true }).limit(1),
    supabaseAdmin.from("timesheet_entries").select("entry_date").order("entry_date", { ascending: false }).limit(1),
  ]);
  const earliestDate = earliestRow?.[0]?.entry_date ?? null;
  const latestDate = latestRow?.[0]?.entry_date ?? null;

  let monthCounts: { monthYear: string; count: number }[] = [];
  if (earliestDate && latestDate) {
    const [earliestY, earliestM] = earliestDate.split("-").map(Number);
    const [latestY, latestM] = latestDate.split("-").map(Number);
    const totalMonths = (latestY - earliestY) * 12 + (latestM - earliestM) + 1;
    const monthsToShow = Math.min(36, totalMonths);
    const monthDefs = Array.from({ length: monthsToShow }, (_, i) => {
      const d = new Date(latestY, latestM - 1 - i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const monthStr = String(m).padStart(2, "0");
      const startDate = `${y}-${monthStr}-01`;
      const lastDay = new Date(y, m, 0).getDate();
      const endDate = `${y}-${monthStr}-${String(lastDay).padStart(2, "0")}`;
      return { monthYear: `${y}-${monthStr}`, startDate, endDate };
    });
    const counts = await Promise.all(
      monthDefs.map(({ startDate, endDate }) =>
        supabaseAdmin
          .from("timesheet_entries")
          .select("*", { count: "exact", head: true })
          .gte("entry_date", startDate)
          .lte("entry_date", endDate)
      )
    );
    monthCounts = monthDefs
      .map(({ monthYear }, i) => ({ monthYear, count: counts[i].count ?? 0 }))
      .filter((m) => m.count > 0);
  }

  return {
    users,
    projects,
    entries,
    submittedWeeks,
    totalRows,
    periodEntriesCount: periodEntries.count ?? 0,
    periodSubmittedDaysCount: periodSubmittedDays.count ?? 0,
    totalSizeBytes,
    tableSizes,
    rangeStats,
    pagedUsers: (pagedUsers ?? []) as PublicUser[],
    usersCount: usersCount ?? 0,
    pagedProjects: (pagedProjects ?? []) as Project[],
    projectsCount: projectsCount ?? 0,
    earliestDate,
    latestDate,
    monthCounts,
  };
};

const getDatabaseStats = unstable_cache(getDatabaseStatsUncached, ["database-stats"], {
  revalidate: 45,
  tags: ["database-stats"],
});

export default async function DatabaseStatsPage({
  searchParams,
}: {
  searchParams: Promise<{
    usersPage?: string;
    projectsPage?: string;
    dateFrom?: string;
    dateTo?: string;
    datePreset?: string;
  }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isSuperAdminOnly(session)) redirect("/login");

  const resolvedSearchParams = await searchParams;
  const dateRange = resolveDateRange(resolvedSearchParams);
  const usersPage = Math.max(1, parseInt(resolvedSearchParams.usersPage ?? "1", 10) || 1);
  const projectsPage = Math.max(1, parseInt(resolvedSearchParams.projectsPage ?? "1", 10) || 1);

  const {
    users,
    projects,
    entries,
    submittedWeeks,
    totalRows,
    periodEntriesCount,
    periodSubmittedDaysCount,
    totalSizeBytes,
    tableSizes,
    rangeStats,
    pagedUsers,
    usersCount,
    pagedProjects,
    projectsCount,
    earliestDate,
    latestDate,
    monthCounts,
  } = await getDatabaseStats({
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
    usersPage,
    projectsPage,
  });

  return (
    <PageTransition>
      <div className="w-full">
        <div className="mb-6 flex flex-col gap-4 border-b border-[color:var(--glass-border)] pb-4 lg:flex-row lg:items-center lg:justify-between">
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <FaDatabase className="text-accent" /> Database Statistics
          </h1>
          <DateRangePicker from={dateRange.from} to={dateRange.to} preset={dateRange.preset} />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-6">
          <GlassCard>
            <CountUpStat value={users} label="Users" accent="#8b5cf6" />
          </GlassCard>
          <GlassCard>
            <CountUpStat value={projects} label="Projects" accent="#22d3ee" />
          </GlassCard>
          <GlassCard>
            <CountUpStat value={periodEntriesCount} label="Entries in Period" accent="#4ade80" />
          </GlassCard>
          <GlassCard>
            <CountUpStat value={periodSubmittedDaysCount} label="Submitted Days in Period" accent="#facc15" />
          </GlassCard>
          <GlassCard>
            <CountUpStat value={submittedWeeks} label="Submitted Weeks" accent="#fb923c" />
          </GlassCard>
          <GlassCard strong>
            <CountUpStat value={totalRows} label="Total Rows (all tables)" accent="#f472b6" />
          </GlassCard>
        </div>

        <GlassCard className="mb-6">
          <h2 className="font-semibold mb-3 text-sm">Database Storage</h2>
          {totalSizeBytes != null ? (
            <>
              <p className="text-2xl font-semibold mb-3">
                {formatBytes(totalSizeBytes)}{" "}
                <span className="text-sm font-normal text-muted">total on-disk size</span>
              </p>
              <div className="space-y-1.5">
                {tableSizes.map((t) => {
                  const pct = totalSizeBytes > 0 ? (t.table_size_bytes / totalSizeBytes) * 100 : 0;
                  return (
                    <div key={t.table_name} className="flex items-center gap-3 text-sm">
                      <span className="w-40 shrink-0 truncate text-muted">{t.table_name}</span>
                      <div className="flex-1 h-2 rounded-full bg-[var(--track)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${Math.max(pct, 1)}%` }}
                        />
                      </div>
                      <span className="w-20 shrink-0 text-right font-medium">
                        {formatBytes(t.table_size_bytes)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">
              Real on-disk size isn&apos;t available yet. Row counts above are still accurate.
            </p>
          )}
        </GlassCard>

        {rangeStats.length > 0 && (
          <GlassCard className="mb-6">
            <h2 className="font-semibold mb-3 text-sm">Timesheet Entries in Selected Period</h2>
            <div className="flex flex-wrap gap-2">
              {rangeStats.map((m) => (
                <div
                  key={m.label}
                  className="flex items-center gap-2 glass-inset border border-[color:var(--glass-border)] rounded-lg px-3 py-1.5 text-sm"
                >
                  <span className="text-muted">{m.label}</span>
                  <span className="bg-accent text-white text-xs px-2 py-0.5 rounded-full">
                    {m.count}
                  </span>
                </div>
              ))}
            </div>
          </GlassCard>
        )}

        <div className="mb-6">
          <ReportTriggerPanel />
        </div>

        <DatabaseStatsClient
          users={(pagedUsers ?? []) as PublicUser[]}
          projects={(pagedProjects ?? []) as Project[]}
          usersPage={usersPage}
          usersTotalPages={Math.max(1, Math.ceil((usersCount ?? 0) / PAGE_SIZE))}
          usersTotal={usersCount ?? 0}
          projectsPage={projectsPage}
          projectsTotalPages={Math.max(1, Math.ceil((projectsCount ?? 0) / PAGE_SIZE))}
          projectsTotal={projectsCount ?? 0}
          totalEntries={entries}
          earliestDate={earliestDate}
          latestDate={latestDate}
          monthCounts={monthCounts}
        />
      </div>
    </PageTransition>
  );
}
