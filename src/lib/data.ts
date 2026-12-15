import "server-only";
import { unstable_cache } from "next/cache";
import { supabaseAdmin } from "./supabaseAdmin";
import type { BillingGroup, Client, ContactSubmission, ContactSubmissionMessage, DocumentFolder, EmployeeDocument, LeaveBalance, LeaveRequest, LeaveRequestMessage, LeaveSummary, Project, ProjectScope, PublicUser, Task, User } from "./types";
import { calendarYearForDate, MEDICAL_CERT_FOLDER_NAME } from "./leavePolicy";
import { SALARY_SLIP_FOLDER_NAME, type RecentSalarySlip } from "./salarySlip";
import { CATEGORIES_FOR_GRID, PRODUCTION_PLAN_ALWAYS_VISIBLE_LEAVE_CATEGORIES } from "./constants";

// Abeer, 2026-12-02: "wherever there is a employee or user dropdown such
// as leaves or reports, they will be removed from there since they are
// archived or terminated employees" — this is the shared primitive behind
// every one of those pickers (Leave, Reports, Dashboard, Reopen
// Timesheets, Insights), so excluding employment_status = 'terminated'
// here once covers all of them. Their row/history is untouched — only
// getAllUsersWithRoles() (Employees & Roles' own list, where a Super Admin
// still needs to see and manage them) is exempt from this filter.
export async function getAllUsers(): Promise<PublicUser[]> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("id, mongo_id, username, name, role, employment_status, created_at, updated_at")
    .order("name");
  if (error) {
    // employment_status column doesn't exist yet (supabase_patch_37 not
    // run) — this primitive backs too many pages (Dashboard, Reports...)
    // to let a missing optional column 500 all of them; fall back to the
    // pre-patch_37 shape, nobody filtered out.
    if (error.code === "42703") {
      const fallback = await supabaseAdmin
        .from("users")
        .select("id, mongo_id, username, name, role, created_at, updated_at")
        .order("name");
      if (fallback.error) throw fallback.error;
      return fallback.data as PublicUser[];
    }
    throw error;
  }
  return (data as PublicUser[]).filter((u) => u.employment_status !== "terminated");
}

export async function getUserByUsername(username: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("*")
    .eq("username", username)
    .maybeSingle();
  if (error) throw error;
  return data as User | null;
}

/** Case-insensitive — used by the self-service "Forgot Password?" flow, since
 * emails are typically typed exactly but shouldn't fail a reset over casing. */
export async function getUserByEmail(email: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("*")
    .ilike("email", email)
    .maybeSingle();
  if (error) throw error;
  return data as User | null;
}

// v3.0 only — deliberately a separate function from getAllUsers() rather
// than adding these columns to its select list. getAllUsers() is called by
// dashboard/reports/reopen_timesheets/insights, which are all still in
// active use today; selecting columns that don't exist yet (before
// supabase_patch_7_roles_v3.sql runs) would 500 every one of those pages.
// This one is only ever called from the merged Employees & Roles page
// (/manage_roles, formerly also /create_employee).
// Abeer, 2026-11-23: "add proper caching to these pages ... only leave
// reports, timesheets as without caching" — this is used ONLY by
// /manage_roles and /manage_documents (verified: not shared with Reports,
// Timesheet, or the AI assistant's tools), so it's safe to cache directly.
// Busted by every action that changes a user's row: createEmployeeAction,
// deleteEmployeeAction, updateUserRoleAction, resetUserPasswordAction.
const getAllUsersWithRolesUncached = async (): Promise<PublicUser[]> => {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select(
      "id, mongo_id, username, name, role, email, access_level, user_type, job_title, employment_status, created_at, updated_at"
    )
    .order("name");
  if (error) {
    // employment_status column doesn't exist yet (supabase_patch_37 not
    // run) — same fallback as getAllUsers above; this also backs
    // Production Planning and Insights via the eligible-employees helpers
    // below, not just Employees & Roles.
    if (error.code === "42703") {
      const fallback = await supabaseAdmin
        .from("users")
        .select(
          "id, mongo_id, username, name, role, email, access_level, user_type, job_title, created_at, updated_at"
        )
        .order("name");
      if (fallback.error) throw fallback.error;
      return fallback.data as PublicUser[];
    }
    throw error;
  }
  return data as PublicUser[];
};
export const getAllUsersWithRoles = unstable_cache(getAllUsersWithRolesUncached, ["all-users-with-roles"], {
  revalidate: 45,
  tags: ["users"],
});

/**
 * Abeer, 2026-11-30: "we need to exclude consultant and accountant from
 * there... the ones which are assigned as consultant or accountant
 * should not be included in these grids" — the one shared source of
 * truth for who belongs on Production Planning: not shown as a column,
 * and their hours never counted into any row/employee/availability
 * total. Also the recipient list for the "Finalize Planning" email
 * (confirmed with the user: same set as the grid, so excluded there too).
 */
// Abeer, 2026-11-30: "remove Arti Rathi and Admin User, dont want them
// there" — named exclusions (test/admin accounts), on top of the
// consultant/accountant user_type exclusion above.
const PRODUCTION_PLAN_EXCLUDED_NAMES = new Set(["Arti Rathi", "Admin User"]);

export async function getProductionPlanEligibleEmployees(): Promise<PublicUser[]> {
  const users = await getAllUsersWithRoles();
  return users.filter(
    (u) =>
      u.user_type !== "consultant" &&
      u.user_type !== "accountant" &&
      u.employment_status !== "terminated" &&
      !PRODUCTION_PLAN_EXCLUDED_NAMES.has(u.name)
  );
}

/**
 * Abeer, 2026-12-01: "in employee list include all such as admins and
 * superadmins and all users, but yeah remove accountant and Arti Rathi
 * from there" — Insights' Employee filter. Unlike
 * getProductionPlanEligibleEmployees above, consultants and "Admin User"
 * stay in (never asked to be excluded here) — only the accountant
 * user_type and the one named account are dropped.
 */
const INSIGHTS_EXCLUDED_NAMES = new Set(["Arti Rathi"]);

export async function getInsightsEligibleEmployees(): Promise<PublicUser[]> {
  const users = await getAllUsersWithRoles();
  return users.filter(
    (u) => u.user_type !== "accountant" && u.employment_status !== "terminated" && !INSIGHTS_EXCLUDED_NAMES.has(u.name)
  );
}

// 2026-12-07: "select a consultant from a dropdown" while assigning a
// project — the Create/Edit Project forms' consultant picker.
export async function getAllConsultants(): Promise<PublicUser[]> {
  const users = await getAllUsersWithRoles();
  return users.filter((u) => u.user_type === "consultant" && u.employment_status !== "terminated");
}

// Same super_admin/admin resolution isSuperAdminOnly()/isAdminOrAbove() use
// for a session, applied to a plain user row instead — access_level is
// NULL for anyone not yet migrated onto the v3 role model, in which case
// the old single-tier `role === "admin"` is the super-admin-equivalent.
function rowIsSuperAdmin(u: Pick<PublicUser, "role" | "access_level">): boolean {
  if (u.access_level) return u.access_level === "super_admin";
  return u.role === "admin";
}
function rowIsAdminOrAbove(u: Pick<PublicUser, "role" | "access_level">): boolean {
  if (u.access_level) return u.access_level === "admin" || u.access_level === "super_admin";
  return u.role === "admin";
}

/**
 * Real recipients for the Contact Us notification — Abeer, 2026-11-26:
 * "for contact us form only superadmins will see that." Swapped in for
 * TEST_NOTIFICATION_RECIPIENTS once email formatting was confirmed good.
 */
export async function getSuperAdminEmails(): Promise<string[]> {
  const users = await getAllUsersWithRoles();
  return users
    .filter((u) => rowIsSuperAdmin(u) && u.employment_status !== "terminated")
    .map((u) => u.email)
    .filter((e): e is string => !!e);
}

/**
 * Real recipients for the leave-request notification — Abeer, 2026-11-26:
 * "make it now for leaves admins and superadmins will get the emails."
 */
export async function getAdminAndSuperAdminEmails(): Promise<string[]> {
  const users = await getAllUsersWithRoles();
  return users
    .filter((u) => rowIsAdminOrAbove(u) && u.employment_status !== "terminated")
    .map((u) => u.email)
    .filter((e): e is string => !!e);
}

export async function getUserById(id: string): Promise<PublicUser | null> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("id, mongo_id, username, name, role, created_at, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as PublicUser | null;
}

// v3.0 only — same reasoning as getAllUsersWithRoles: a separate function
// so pages that don't need the new columns (and predate the migration)
// keep working unaffected.
// Only used by /manage_documents/[userId] — safe to cache directly, same
// "users" tag/invalidation set as getAllUsersWithRoles above.
const getUserByIdWithRolesUncached = async (id: string): Promise<PublicUser | null> => {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select(
      "id, mongo_id, username, name, role, email, access_level, user_type, job_title, created_at, updated_at"
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as PublicUser | null;
};
export const getUserByIdWithRoles = unstable_cache(getUserByIdWithRolesUncached, ["user-by-id-with-roles"], {
  revalidate: 45,
  tags: ["users"],
});

// Employee document portal. Ordered newest first so the most recently
// uploaded document (often what the employee or Super Admin just added)
// is at the top. Used only by /my_documents and /manage_documents/[userId]
// — safe to cache; uploadDocumentAction/deleteDocumentAction both bust the
// "documents" tag so a just-uploaded/deleted file shows up immediately
// (the forced router.refresh() those actions trigger reads past the stale
// cache entry right away, not after the 45s TTL).
const getDocumentsForEmployeeUncached = async (employeeId: string): Promise<EmployeeDocument[]> => {
  const { data, error } = await supabaseAdmin
    .from("employee_documents")
    .select("*")
    .eq("employee_id", employeeId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as EmployeeDocument[];
};
export const getDocumentsForEmployee = unstable_cache(getDocumentsForEmployeeUncached, ["documents-for-employee"], {
  revalidate: 45,
  tags: ["documents"],
});

export async function getDocumentById(id: string): Promise<EmployeeDocument | null> {
  const { data, error } = await supabaseAdmin
    .from("employee_documents")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as EmployeeDocument | null;
}

// Consolidated Super Admin view (/manage_documents): one document count per
// employee, computed from every row rather than per-employee queries, so
// the index page is a single round trip no matter how many employees exist.
const getDocumentCountsByEmployeeUncached = async (): Promise<Record<string, number>> => {
  const { data, error } = await supabaseAdmin.from("employee_documents").select("employee_id");
  if (error) throw error;
  const counts: Record<string, number> = {};
  for (const row of data as { employee_id: string }[]) {
    counts[row.employee_id] = (counts[row.employee_id] ?? 0) + 1;
  }
  return counts;
};
export const getDocumentCountsByEmployee = unstable_cache(getDocumentCountsByEmployeeUncached, ["document-counts-by-employee"], {
  revalidate: 45,
  tags: ["documents"],
});

// v3.0 (supabase_patch_24) — every folder in one employee's document
// space, for the folder-browser UI in /manage_documents/[userId]. Busted
// by the same "documents" tag as the functions above so a just-created/
// deleted folder shows up immediately after router.refresh().
const getDocumentFoldersForEmployeeUncached = async (employeeId: string): Promise<DocumentFolder[]> => {
  const { data, error } = await supabaseAdmin
    .from("document_folders")
    .select("*")
    .eq("employee_id", employeeId)
    .order("name");
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return [];
    throw error;
  }
  return data as DocumentFolder[];
};
export const getDocumentFoldersForEmployee = unstable_cache(
  getDocumentFoldersForEmployeeUncached,
  ["document-folders-for-employee"],
  { revalidate: 45, tags: ["documents"] }
);

export async function getDocumentFolderById(id: string): Promise<DocumentFolder | null> {
  const { data, error } = await supabaseAdmin
    .from("document_folders")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as DocumentFolder | null;
}

// Abeer, 2026-11-27: "medical certificate after 3 single sick days in a
// quarter... they need to upload the medical certificate... superadmins
// can see that document" — every employee_id that has at least one
// document in THEIR OWN "Medical Certificates" folder (supabase_patch_24
// folders, MEDICAL_CERT_FOLDER_NAME) uploaded on or after quarterStart.
// Deliberately NOT cached (same reasoning as getLeaveSummaryForEmployee:
// read right after an upload, a stale "still missing" would be a
// confusing, wrong-looking result).
/**
 * Abeer, 2026-11-29: "not like we have on file everytime this rule comes
 * there" — returns each employee's LATEST Medical Certificate upload
 * timestamp this quarter (not a boolean) so the caller can compare it
 * against the most recent approved sick request's created_at
 * (medicalCertSatisfiesCurrentSickLeave in leavePolicy.ts) — a stale cert
 * from early in the quarter no longer silently satisfies a brand new,
 * later batch of sick days.
 */
export async function getMedicalCertificateUploadedAtByEmployee(quarterStart: string): Promise<Record<string, string>> {
  const { data: folders, error: folderErr } = await supabaseAdmin
    .from("document_folders")
    .select("id, employee_id")
    .eq("name", MEDICAL_CERT_FOLDER_NAME);
  if (folderErr) {
    if ((folderErr as { code?: string }).code === "PGRST205") return {};
    throw folderErr;
  }
  if (!folders || folders.length === 0) return {};

  const folderIds = folders.map((f) => f.id);
  const employeeIdByFolder = new Map(folders.map((f) => [f.id, f.employee_id as string]));

  const { data: docs, error: docErr } = await supabaseAdmin
    .from("employee_documents")
    .select("folder_id, created_at")
    .in("folder_id", folderIds)
    .gte("created_at", `${quarterStart}T00:00:00Z`);
  if (docErr) throw docErr;

  const result: Record<string, string> = {};
  for (const d of (docs ?? []) as { folder_id: string; created_at: string }[]) {
    const employeeId = employeeIdByFolder.get(d.folder_id);
    if (!employeeId) continue;
    if (!result[employeeId] || d.created_at > result[employeeId]) result[employeeId] = d.created_at;
  }
  return result;
}

// Abeer, 2026-11-28: salary slip generation module — recent slips across
// every employee's own "Salary Slips" folder (SALARY_SLIP_FOLDER_NAME),
// for the history list on /salary_slips. Same two-step folders-then-docs
// shape as getMedicalCertificateStatusByEmployee above; deliberately NOT
// cached so a just-generated slip shows up immediately without waiting on
// the "documents" tag's revalidate window.
export async function getRecentSalarySlips(limit = 15): Promise<RecentSalarySlip[]> {
  const { data: folders, error: folderErr } = await supabaseAdmin
    .from("document_folders")
    .select("id, employee_id")
    .eq("name", SALARY_SLIP_FOLDER_NAME);
  if (folderErr) {
    if ((folderErr as { code?: string }).code === "PGRST205") return [];
    throw folderErr;
  }
  if (!folders || folders.length === 0) return [];

  const folderIds = folders.map((f) => f.id);
  const employeeIdByFolder = new Map(folders.map((f) => [f.id, f.employee_id as string]));

  const { data: docs, error: docErr } = await supabaseAdmin
    .from("employee_documents")
    .select("id, folder_id, file_name, file_size, created_at")
    .in("folder_id", folderIds)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (docErr) throw docErr;

  return (docs ?? []).map((d) => ({
    documentId: d.id as string,
    employeeId: employeeIdByFolder.get(d.folder_id as string) ?? "",
    fileName: d.file_name as string,
    fileSize: d.file_size as number | null,
    createdAt: d.created_at as string,
  }));
}

// Org-wide folder count, for the Accountant dashboard's stat tiles —
// head-only count query, no rows fetched.
export async function getTotalDocumentFolderCount(): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("document_folders")
    .select("*", { count: "exact", head: true });
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return 0;
    throw error;
  }
  return count ?? 0;
}

// Leave portal (MVP). Ordered newest first, same convention as documents.
// Used only by /leave — safe to cache; every leave action (create, decide,
// add thread message) busts the "leave-requests" tag.
const getLeaveRequestsForEmployeeUncached = async (employeeId: string): Promise<LeaveRequest[]> => {
  const { data, error } = await supabaseAdmin
    .from("leave_requests")
    .select("*")
    .eq("employee_id", employeeId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as LeaveRequest[];
};
export const getLeaveRequestsForEmployee = unstable_cache(getLeaveRequestsForEmployeeUncached, ["leave-requests-for-employee"], {
  revalidate: 30,
  tags: ["leave-requests"],
});

// Admin/Super Admin approval view — every request org-wide (flat tier, no
// team scoping, matching every other admin screen in this app), joined
// with the requester's name so the list doesn't need a second round trip.
const getAllLeaveRequestsUncached = async (): Promise<LeaveRequest[]> => {
  const { data, error } = await supabaseAdmin
    .from("leave_requests")
    .select("*, users!leave_requests_employee_id_fkey(name)")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data as (LeaveRequest & { users: { name: string } | null })[]).map((row) => ({
    ...row,
    employee_name: row.users?.name ?? "Unknown",
  }));
};
export const getAllLeaveRequests = unstable_cache(getAllLeaveRequestsUncached, ["all-leave-requests"], {
  revalidate: 30,
  tags: ["leave-requests"],
});

export async function getLeaveRequestById(id: string): Promise<LeaveRequest | null> {
  const { data, error } = await supabaseAdmin
    .from("leave_requests")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as LeaveRequest | null;
}

// Head-count only (no rows fetched) — powers the notification bell badge
// without pulling every pending request's full data just to count them.
export async function getPendingLeaveRequestsCount(): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("leave_requests")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");
  if (error) throw error;
  return count ?? 0;
}

// v3.0 (supabase_patch_15) — every Contact Us submission + "Forgot
// Password?" request ever made, newest first — no pagination, no date
// bound. Abeer, 2026-11-22: "it should show all the past msg as well...
// irrespective of date filter" — this inbox is a small, internal-only
// record (not a public-facing high-volume table), so one unbounded fetch
// is simpler and safer than paginating away history an admin needs to
// search back through. Admin/Super Admin inbox page.
// Used only by /contact_submissions (the Inbox) — safe to cache; every
// mutation on this data (new submission, mark read, reply) busts the
// "contact-submissions" tag.
const getAllContactSubmissionsUncached = async (): Promise<ContactSubmission[]> => {
  const { data, error } = await supabaseAdmin
    .from("contact_submissions")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ContactSubmission[];
};
export const getAllContactSubmissions = unstable_cache(getAllContactSubmissionsUncached, ["all-contact-submissions"], {
  revalidate: 30,
  tags: ["contact-submissions"],
});

// v3.0 (supabase_patch_16) — one employee's own submissions + whatever
// reply an Admin/Super Admin has left, newest first. Powers the "Your
// past messages" list under the Contact Us form.
const getContactSubmissionsForUserUncached = async (userId: string): Promise<ContactSubmission[]> => {
  const { data, error } = await supabaseAdmin
    .from("contact_submissions")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ContactSubmission[];
};
export const getContactSubmissionsForUser = unstable_cache(getContactSubmissionsForUserUncached, ["contact-submissions-for-user"], {
  revalidate: 30,
  tags: ["contact-submissions"],
});

export async function getUnreadContactSubmissionsCount(): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("contact_submissions")
    .select("*", { count: "exact", head: true })
    .is("read_at", null);
  if (error) throw error;
  return count ?? 0;
}

interface RawThreadMessage {
  id: string;
  sender_id: string;
  message: string;
  created_at: string;
  sender: { name: string } | null;
}

// v3.0 (supabase_patch_18) — every message in every Contact Us thread,
// grouped by submission_id. Admin/Super Admin Inbox view (sees every
// thread); pass submissionIds to scope it to one employee's own threads
// instead (the Contact Us page).
const getContactSubmissionMessagesUncached = async (
  submissionIds?: string[]
): Promise<Record<string, ContactSubmissionMessage[]>> => {
  if (submissionIds && submissionIds.length === 0) return {};
  let query = supabaseAdmin
    .from("contact_submission_messages")
    .select("id, submission_id, sender_id, message, created_at, sender:users!contact_submission_messages_sender_id_fkey(name)")
    .order("created_at", { ascending: true });
  if (submissionIds) query = query.in("submission_id", submissionIds);
  const { data, error } = await query;
  if (error) throw error;
  const result: Record<string, ContactSubmissionMessage[]> = {};
  for (const row of (data ?? []) as unknown as (RawThreadMessage & { submission_id: string })[]) {
    (result[row.submission_id] ??= []).push({
      id: row.id,
      submission_id: row.submission_id,
      sender_id: row.sender_id,
      sender_name: row.sender?.name ?? "Unknown",
      message: row.message,
      created_at: row.created_at,
    });
  }
  return result;
};
// Used by both /contact (own threads) and /contact_submissions (every
// thread) — both are safe to cache, same "contact-submissions" tag/
// invalidation set as getAllContactSubmissions above.
export const getContactSubmissionMessages = unstable_cache(
  getContactSubmissionMessagesUncached,
  ["contact-submission-messages"],
  { revalidate: 30, tags: ["contact-submissions"] }
);

// v3.0 (supabase_patch_18) — same thread model as above, for leave
// requests: every message in every thread, grouped by request_id. Super
// Admin history view (sees every thread); pass requestIds to scope it to
// one employee's own request threads instead ("My Requests").
const getLeaveRequestMessagesUncached = async (
  requestIds?: string[]
): Promise<Record<string, LeaveRequestMessage[]>> => {
  if (requestIds && requestIds.length === 0) return {};
  let query = supabaseAdmin
    .from("leave_request_messages")
    .select("id, request_id, sender_id, message, created_at, sender:users!leave_request_messages_sender_id_fkey(name)")
    .order("created_at", { ascending: true });
  if (requestIds) query = query.in("request_id", requestIds);
  const { data, error } = await query;
  if (error) throw error;
  const result: Record<string, LeaveRequestMessage[]> = {};
  for (const row of (data ?? []) as unknown as (RawThreadMessage & { request_id: string })[]) {
    (result[row.request_id] ??= []).push({
      id: row.id,
      request_id: row.request_id,
      sender_id: row.sender_id,
      sender_name: row.sender?.name ?? "Unknown",
      message: row.message,
      created_at: row.created_at,
    });
  }
  return result;
};
// Used only by /leave — safe to cache, same "leave-requests" tag as the
// two functions above.
export const getLeaveRequestMessages = unstable_cache(getLeaveRequestMessagesUncached, ["leave-request-messages"], {
  revalidate: 30,
  tags: ["leave-requests"],
});

// v3.0 (supabase_patch_22) — resolves the ONE leave_balances row covering
// a given date (defaults to today) for one employee, or null if a Super
// Admin hasn't assigned one yet (callers then fall back to the standard
// 13/8 default policy — see getLeaveSummaryForEmployee below).
export async function getLeaveBalanceForEmployee(
  employeeId: string,
  onDateIso?: string
): Promise<LeaveBalance | null> {
  const onDate = onDateIso ?? new Date().toISOString().slice(0, 10);
  const { data, error } = await supabaseAdmin
    .from("leave_balances")
    .select("*")
    .eq("employee_id", employeeId)
    .lte("period_start", onDate)
    .gte("period_end", onDate)
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return null;
    throw error;
  }
  return data as LeaveBalance | null;
}

// Abeer, 2026-12-02: "add multiple calendar so that a particular user can
// be assigned different set of leaves for different period" — every
// period ever assigned to one employee (not just whichever one covers
// today), so LeaveBalanceModal can show the full list and let a Super
// Admin add another period alongside the existing ones instead of only
// ever editing "the current one."
export async function getLeaveBalancePeriodsForEmployee(employeeId: string): Promise<LeaveBalance[]> {
  const { data, error } = await supabaseAdmin
    .from("leave_balances")
    .select("*")
    .eq("employee_id", employeeId)
    .order("period_start", { ascending: false });
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return [];
    throw error;
  }
  return data as LeaveBalance[];
}

// Abeer, 2026-12-02: "show their period as well like if abeer has 3
// period then show that" — the admin "Employee Leave Balances" table used
// to show only each employee's CURRENT (covering today) row; this is
// every row for every employee, so the table can list past/current/
// upcoming periods instead of collapsing down to one. Not cached: read
// right after a save/delete in the same panel, same reasoning as
// getLeaveSummaryForEmployee.
export async function getAllLeaveBalancesByEmployee(): Promise<Record<string, LeaveBalance[]>> {
  const { data, error } = await supabaseAdmin
    .from("leave_balances")
    .select("*")
    .order("employee_id")
    .order("period_start", { ascending: false });
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return {};
    throw error;
  }
  const result: Record<string, LeaveBalance[]> = {};
  for (const row of (data ?? []) as LeaveBalance[]) {
    (result[row.employee_id] ??= []).push(row);
  }
  return result;
}

// Admin list views (Manage Roles, the Leave page's balance-editor panel)
// — every employee's CURRENT (covering today) assigned balance in one
// query, keyed by employee_id. An employee missing from the result just
// hasn't been assigned one yet — the UI falls back to the 13/8 default
// for them. Safe to cache: busted by upsertLeaveBalanceAction.
const getCurrentLeaveBalancesByEmployeeUncached = async (): Promise<Record<string, LeaveBalance>> => {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await supabaseAdmin
    .from("leave_balances")
    .select("*")
    .lte("period_start", today)
    .gte("period_end", today);
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return {};
    throw error;
  }
  const result: Record<string, LeaveBalance> = {};
  for (const row of (data ?? []) as LeaveBalance[]) {
    result[row.employee_id] = row;
  }
  return result;
};
export const getCurrentLeaveBalancesByEmployee = unstable_cache(
  getCurrentLeaveBalancesByEmployeeUncached,
  ["current-leave-balances-by-employee"],
  { revalidate: 60, tags: ["leave-balances"] }
);

interface LeaveBalancePeriod {
  financial_year: string;
  period_start: string;
  period_end: string;
  isDefaultBalance: boolean;
  annual_total: number;
  sick_total: number;
}

// Abeer, 2026-12-02: "if that period is ended their leaves should not be
// carry forwarded ... since now its december so ideally i should not have
// any leaves because my period was till 30 nov, so it should show the
// ones which superadmin added if not then 0" — this used to hand out
// DEFAULT_ANNUAL_LEAVE_DAYS/DEFAULT_SICK_LEAVE_DAYS (13/8) the instant NO
// assigned period covered today, which read as a real entitlement rather
// than "nobody's assigned you one for right now." Totals are 0 until a
// Super Admin actually assigns a period covering the current date — the
// period_start/period_end below are still the plain calendar year, purely
// for the page's own period LABEL and as the window "used" is summed
// over, not as a fallback allowance.
function defaultLeaveBalancePeriod(onDateIso?: string): LeaveBalancePeriod {
  const { start, end, label } = calendarYearForDate(onDateIso ? new Date(`${onDateIso}T00:00:00Z`) : undefined);
  return {
    financial_year: label,
    period_start: start,
    period_end: end,
    isDefaultBalance: true,
    annual_total: 0,
    sick_total: 0,
  };
}

// The actual math behind the /leave metric cards: resolves the employee's
// current balance (Super-Admin-assigned, or the default policy), then
// sums days_count from their APPROVED requests whose start_date falls
// inside that same financial-year period. Pending requests don't count
// against the balance yet — only an approved request is a confirmed use
// of leave. Deliberately NOT cached — it's read right after an approve/
// reject decision or a new balance assignment, and a stale "remaining"
// count on the employee's own page would be a confusing result to show.
export async function getLeaveSummaryForEmployee(employeeId: string, onDateIso?: string): Promise<LeaveSummary> {
  const assigned = await getLeaveBalanceForEmployee(employeeId, onDateIso);
  const base: LeaveBalancePeriod = assigned
    ? {
        financial_year: assigned.financial_year,
        period_start: assigned.period_start,
        period_end: assigned.period_end,
        isDefaultBalance: false,
        annual_total: assigned.annual_total,
        sick_total: assigned.sick_total,
      }
    : defaultLeaveBalancePeriod(onDateIso);

  const { data, error } = await supabaseAdmin
    .from("leave_requests")
    .select("leave_type, days_count")
    .eq("employee_id", employeeId)
    .eq("status", "approved")
    .gte("start_date", base.period_start)
    .lte("start_date", base.period_end);
  // Tolerates supabase_patch_22 not having run yet (days_count column
  // missing) — falls back to zero usage rather than 500ing the whole
  // /leave page over a sub-feature that isn't set up yet.
  if (error) {
    return {
      ...base,
      annual_used: 0,
      sick_used: 0,
      unpaid_used: 0,
      other_used: 0,
      special_vacation_banked: 0,
      special_vacation_used: 0,
    };
  }

  let annual_used = 0;
  let sick_used = 0;
  let unpaid_used = 0;
  let other_used = 0;
  // v3 (supabase_patch_27) — tracked separately, not folded into
  // other_used, since neither is really "other" leave.
  let special_vacation_banked = 0;
  let special_vacation_used = 0;
  for (const row of (data ?? []) as { leave_type: LeaveRequest["leave_type"]; days_count: number }[]) {
    if (row.leave_type === "annual") annual_used += row.days_count;
    else if (row.leave_type === "sick") sick_used += row.days_count;
    else if (row.leave_type === "unpaid") unpaid_used += row.days_count;
    else if (row.leave_type === "special_vacation_banking") special_vacation_banked += row.days_count;
    else if (row.leave_type === "special_vacation") special_vacation_used += row.days_count;
    else if (row.leave_type === "statutory_holiday") continue; // company-wide, not a personal balance — not counted anywhere
    else other_used += row.days_count; // casual + other
  }

  return { ...base, annual_used, sick_used, unpaid_used, other_used, special_vacation_banked, special_vacation_used };
}

// Abeer, 2026-11-29: "there will be a new table for this comp offs where
// it will show proper data for this special vacation and banking" —
// Super Admin/Accountant visibility table. Groups every
// special_vacation_banking/special_vacation request by employee; rejected
// rows are excluded (never real), pending ones are kept (shown distinctly
// in the UI) since the whole point is seeing what's in flight too. Not
// cached, same reasoning as getLeaveSummaryForEmployee — must reflect a
// just-approved/just-rejected decision immediately.
export interface CompOffDateEntry {
  date: string;
  status: LeaveRequest["status"];
}
export interface CompOffSummaryRow {
  employeeId: string;
  employeeName: string;
  bankedDates: CompOffDateEntry[];
  usedDates: CompOffDateEntry[];
}
export async function getCompOffSummary(): Promise<CompOffSummaryRow[]> {
  const { data, error } = await supabaseAdmin
    .from("leave_requests")
    .select("employee_id, leave_type, start_date, status, users!leave_requests_employee_id_fkey(name)")
    .in("leave_type", ["special_vacation_banking", "special_vacation"])
    .in("status", ["pending", "approved"])
    .order("start_date", { ascending: true });
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return [];
    throw error;
  }

  const byEmployee = new Map<string, CompOffSummaryRow>();
  for (const row of (data ?? []) as unknown as {
    employee_id: string;
    leave_type: string;
    start_date: string;
    status: LeaveRequest["status"];
    users: { name: string } | null;
  }[]) {
    let entry = byEmployee.get(row.employee_id);
    if (!entry) {
      entry = { employeeId: row.employee_id, employeeName: row.users?.name ?? "Unknown", bankedDates: [], usedDates: [] };
      byEmployee.set(row.employee_id, entry);
    }
    const dateEntry: CompOffDateEntry = { date: row.start_date, status: row.status };
    if (row.leave_type === "special_vacation_banking") entry.bankedDates.push(dateEntry);
    else entry.usedDates.push(dateEntry);
  }
  return [...byEmployee.values()];
}

export async function getAllProjects(): Promise<Project[]> {
  const { data, error } = await supabaseAdmin
    .from("projects")
    .select("*")
    .order("name");
  if (error) throw error;
  return data as Project[];
}

export async function getProjectById(id: string): Promise<Project | null> {
  const { data, error } = await supabaseAdmin
    .from("projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as Project | null;
}

/** Build a lookup map id -> Project for fast joins in memory. */
export function toProjectMap(projects: Project[]): Record<string, Project> {
  const map: Record<string, Project> = {};
  for (const p of projects) map[p.id] = p;
  return map;
}

export function toUserMap(users: PublicUser[]): Record<string, PublicUser> {
  const map: Record<string, PublicUser> = {};
  for (const u of users) map[u.id] = u;
  return map;
}

// ---------------------------------------------------------------------
// v3.0 (supabase_patch_9) — clients, scopes, billing groups, tasks. All
// separate from the functions above for the same reason as
// getAllUsersWithRoles: these select columns/tables that don't exist
// until that migration has run, and must not break any page that
// predates it.
// ---------------------------------------------------------------------

// Abeer, 2026-11-22: "do that selective caching, exclude timesheets,
// reports, reopen timesheets, dashboard and leaves" — clients/scopes/
// billing groups/tasks are seeded once via SQL migration and have no
// edit UI anywhere in the app, so there's nothing that can make them go
// stale in practice; a 10-minute cache has no real downside and shaves a
// round trip off every page that loads them (Projects create/edit, the
// Timesheet comment-modal taxonomy, etc.) — none of which are on the
// excluded list themselves. getTimesheetTaxonomy below deliberately does
// NOT wrap its project_scope_links fetch the same way: that table
// changes every time a project is created/edited, and the Timesheet
// page's comment dropdown depends on it staying live.
const getAllClientsUncached = async (): Promise<Client[]> => {
  const { data, error } = await supabaseAdmin.from("clients").select("*").order("name");
  if (error) throw error;
  return data as Client[];
};
export const getAllClients = unstable_cache(getAllClientsUncached, ["all-clients"], {
  revalidate: 600,
  tags: ["reference-data"],
});

const getAllProjectScopesUncached = async (): Promise<ProjectScope[]> => {
  const { data, error } = await supabaseAdmin.from("project_scopes").select("*").order("name");
  if (error) throw error;
  return data as ProjectScope[];
};
export const getAllProjectScopes = unstable_cache(getAllProjectScopesUncached, ["all-project-scopes"], {
  revalidate: 600,
  tags: ["reference-data"],
});

// v3.0 (supabase_patch_11) — both swallow their own "not migrated yet"
// errors instead of throwing, so the create-project page can gate its new
// horizontal layout on a plain boolean/null check without a try/catch.
// Cached long (1 hour): a column either exists or it doesn't — the only
// time this ever flips is the one moment a migration is actually run,
// which is a deliberate, known event, not something that needs to be
// detected within seconds.
const isBillableColumnSupportedUncached = async (): Promise<boolean> => {
  const { error } = await supabaseAdmin.from("projects").select("billable").limit(1);
  return !error;
};
export const isBillableColumnSupported = unstable_cache(isBillableColumnSupportedUncached, ["billable-column-supported"], {
  revalidate: 3600,
  tags: ["reference-data"],
});

// Deliberately NOT cached — supabase_patch_20 made this read the live MAX
// in-use number straight from the projects table, specifically so it
// always reflects the current real state (see that migration's notes).
// Caching it would reintroduce exactly the staleness problem patch_20 was
// written to remove.
export async function peekNextEcoMatrixNumber(): Promise<string | null> {
  const { data, error } = await supabaseAdmin.rpc("peek_eco_matrix_number");
  if (error) return null;
  return (data as string) ?? null;
}

// v3.0 (supabase_patch_12) — same swallow-the-error pattern and long cache
// as isBillableColumnSupported above.
const isVisibilityColumnSupportedUncached = async (): Promise<boolean> => {
  const { error } = await supabaseAdmin.from("projects").select("visible_user_types").limit(1);
  return !error;
};
export const isVisibilityColumnSupported = unstable_cache(isVisibilityColumnSupportedUncached, ["visibility-column-supported"], {
  revalidate: 3600,
  tags: ["reference-data"],
});

// 2026-12-07: same swallow-the-error/long-cache pattern — per-consultant
// project assignment (projects.visible_consultant_ids, supabase_patch_41).
const isConsultantAssignmentColumnSupportedUncached = async (): Promise<boolean> => {
  const { error } = await supabaseAdmin.from("projects").select("visible_consultant_ids").limit(1);
  return !error;
};
export const isConsultantAssignmentColumnSupported = unstable_cache(
  isConsultantAssignmentColumnSupportedUncached,
  ["consultant-assignment-column-supported"],
  { revalidate: 3600, tags: ["reference-data"] }
);

const getAllBillingGroupsUncached = async (): Promise<BillingGroup[]> => {
  const { data, error } = await supabaseAdmin.from("billing_groups").select("*").order("name");
  if (error) throw error;
  return data as BillingGroup[];
};
export const getAllBillingGroups = unstable_cache(getAllBillingGroupsUncached, ["all-billing-groups"], {
  revalidate: 600,
  tags: ["reference-data"],
});

const getAllTasksUncached = async (): Promise<Task[]> => {
  const { data, error } = await supabaseAdmin.from("tasks").select("*").order("name");
  if (error) throw error;
  return data as Task[];
};
export const getAllTasks = unstable_cache(getAllTasksUncached, ["all-tasks"], {
  revalidate: 600,
  tags: ["reference-data"],
});

export interface TimesheetTaxonomy {
  scopes: ProjectScope[];
  billingGroups: BillingGroup[];
  tasks: Task[];
  scopeBillingGroupLinks: { scope_id: string; billing_group_id: string }[];
  projectScopeLinks: { project_id: string; scope_id: string }[];
}

/**
 * One batched fetch of every table that feeds the timesheet comment
 * dropdown's project -> scopes -> billing groups -> tasks chain, used to
 * build an in-memory per-project task map server-side once (see
 * buildProjectTaskMap in taxonomy.ts) rather than querying per project.
 */
export async function getTimesheetTaxonomy(): Promise<TimesheetTaxonomy> {
  const [scopes, billingGroups, tasks, scopeLinksRes, projectLinksRes] = await Promise.all([
    getAllProjectScopes(),
    getAllBillingGroups(),
    getAllTasks(),
    supabaseAdmin.from("scope_billing_groups").select("scope_id, billing_group_id"),
    supabaseAdmin.from("project_scope_links").select("project_id, scope_id"),
  ]);
  if (scopeLinksRes.error) throw scopeLinksRes.error;
  if (projectLinksRes.error) throw projectLinksRes.error;
  return {
    scopes,
    billingGroups,
    tasks,
    scopeBillingGroupLinks: scopeLinksRes.data,
    projectScopeLinks: projectLinksRes.data,
  };
}

// Abeer, 2026-11-29 (round 2): "it should be like as soon as users fills
// hour in thier timesheets it should be visible there... that view must
// be directly connected to the production planning view... make sure
// its real time connected... but only those which are not submitted
// only them which are added by users in their grid will be visible
// here" — this is no longer a separately-edited table. The sheet for a
// given Monday-anchored week is computed LIVE from timesheet_entries:
// every employee's own hours for that week that AREN'T yet locked by a
// submitted_days row (a draft/projection, not a recorded fact) — project
// rows and category rows (Annual Leave, Sick Leave, Statutory holiday,
// etc. — "that particular users holidays and all") both included, the
// exact same way, straight off the live grid data. Never cached.
export interface ProductionPlanRow {
  key: string; // "p:<projectId>" or "c:<category>"
  projectId: string | null;
  label: string | null; // category name, when projectId is null
  project: Project | null;
  entries: Record<string, number>; // employee_id -> hours actually displayed (overlay beats live)
  // Abeer, 2026-11-29: which employee cells in `entries` came from that
  // employee's OWN timesheet (used for the "awaiting hours" badge and the
  // read-only tooltip) vs. an Admin/Super Admin's overlay number.
  liveEmployeeIds: string[];
  // Abeer, 2026-11-30: "make all the fields editable... admin can edit
  // the existing hours of an employee... should not reflect back to the
  // respective users" — once an Admin/Super Admin types a number here
  // (Edit mode, any row), it always wins over the employee's own live
  // number for DISPLAY in this view only — production_plan_manual_hours
  // is a separate table the employee's real Timesheet grid never reads
  // from. Tracked separately from liveEmployeeIds so the UI can tell
  // "this is the employee's real number" apart from "an admin overrode
  // this."
  overriddenEmployeeIds: string[];
  // Abeer, 2026-11-30: per-week, per-project estimated delivery date
  // (production_plan_project_eta) — null for category rows and for any
  // project that hasn't had one set for this particular week.
  eta: string | null;
}
export interface ProductionPlanWeek {
  weekStart: string; // Monday, inclusive
  weekEnd: string; // Sunday, inclusive
  rows: ProductionPlanRow[];
}

function addDaysIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Every week-start date an Admin/Super Admin has pinned at least one extra project onto. */
export async function getProductionPlanPinnedWeeks(): Promise<string[]> {
  const { data, error } = await supabaseAdmin.from("production_plan_pinned_projects").select("week_start");
  if (error) {
    if ((error as { code?: string }).code === "PGRST205") return [];
    throw error;
  }
  return [...new Set((data ?? []).map((r) => r.week_start as string))];
}

const ALWAYS_VISIBLE_LEAVE_SET = new Set<string>(PRODUCTION_PLAN_ALWAYS_VISIBLE_LEAVE_CATEGORIES);

/**
 * Live view for one Monday-anchored week. weekStart MUST be a Monday
 * (callers — the calendar UI — only ever pass one); not enforced here to
 * keep this a pure read.
 *
 * Abeer, 2026-11-30: `eligibleEmployeeIds` excludes Consultants/
 * Accountants ("should not be included in these grids") — filtered at
 * the query level so they never contribute to a row/employee/
 * availability total even silently.
 */
export async function getProductionPlanWeek(
  weekStart: string,
  eligibleEmployeeIds: string[]
): Promise<ProductionPlanWeek> {
  const weekEnd = addDaysIso(weekStart, 6);

  const [
    { data: entries, error: entriesErr },
    { data: submitted, error: subErr },
    { data: pinned, error: pinErr },
    { data: manualHours, error: manualErr },
    { data: etaRows, error: etaErr },
  ] = await Promise.all([
    supabaseAdmin
      .from("timesheet_entries")
      .select("employee_id, entry_date, project_id, category, hours")
      .gte("entry_date", weekStart)
      .lte("entry_date", weekEnd)
      .in("employee_id", eligibleEmployeeIds),
    supabaseAdmin
      .from("submitted_days")
      .select("employee_id, entry_date")
      .gte("entry_date", weekStart)
      .lte("entry_date", weekEnd)
      .in("employee_id", eligibleEmployeeIds),
    supabaseAdmin
      .from("production_plan_pinned_projects")
      .select("project_id, sort_order")
      .eq("week_start", weekStart)
      .order("sort_order"),
    supabaseAdmin
      .from("production_plan_manual_hours")
      .select("project_id, category, employee_id, hours")
      .eq("week_start", weekStart)
      .in("employee_id", eligibleEmployeeIds),
    supabaseAdmin
      .from("production_plan_project_eta")
      .select("project_id, eta_date")
      .eq("week_start", weekStart),
  ]);
  if (entriesErr) throw entriesErr;
  if (subErr) {
    if ((subErr as { code?: string }).code !== "PGRST205") throw subErr;
  }
  if (pinErr) {
    if ((pinErr as { code?: string }).code !== "PGRST205") throw pinErr;
  }
  if (manualErr) {
    if ((manualErr as { code?: string }).code !== "PGRST205") throw manualErr;
  }
  if (etaErr) {
    if ((etaErr as { code?: string }).code !== "PGRST205") throw etaErr;
  }

  const submittedKeys = new Set((submitted ?? []).map((s) => `${s.employee_id}|${s.entry_date}`));
  const etaByProjectId = new Map((etaRows ?? []).map((r) => [r.project_id as string, r.eta_date as string | null]));

  const rowsByKey = new Map<string, ProductionPlanRow>();
  const order: string[] = [];
  function ensureRow(key: string, projectId: string | null, label: string | null): ProductionPlanRow {
    let row = rowsByKey.get(key);
    if (!row) {
      row = { key, projectId, label, project: null, entries: {}, liveEmployeeIds: [], overriddenEmployeeIds: [], eta: null };
      rowsByKey.set(key, row);
      order.push(key);
    }
    return row;
  }

  for (const e of entries ?? []) {
    // Abeer, 2026-11-30: "show all the leaves... even if they are
    // submitted... complete visibility" — the submitted-day exclusion
    // below is skipped for these 5 leave categories only; every other
    // row (projects, Training/Research, Overhead, PTO, PTO BANKING,
    // Statutory holiday) keeps the old "drops off once submitted" rule.
    const isAlwaysVisibleLeave = !e.project_id && ALWAYS_VISIBLE_LEAVE_SET.has(e.category ?? "");
    if (!isAlwaysVisibleLeave && submittedKeys.has(`${e.employee_id}|${e.entry_date}`)) continue;
    const hours = Number(e.hours ?? 0);
    if (hours === 0) continue;
    const key = e.project_id ? `p:${e.project_id}` : `c:${e.category}`;
    const row = ensureRow(key, e.project_id, e.project_id ? null : e.category);
    row.entries[e.employee_id] = (row.entries[e.employee_id] ?? 0) + hours;
    if (!row.liveEmployeeIds.includes(e.employee_id)) row.liveEmployeeIds.push(e.employee_id);
  }

  // Abeer, 2026-11-30: "make all the fields editable... admin can edit
  // the existing hours of an employee" — an Admin/Super Admin's overlay
  // number, for a project OR category row, always wins over the
  // employee's own live number for display here. Never written back to
  // timesheet_entries, so the employee's real Timesheet grid is
  // untouched either way.
  for (const m of manualHours ?? []) {
    const key = m.project_id ? `p:${m.project_id}` : `c:${m.category}`;
    const row = ensureRow(key, m.project_id ?? null, m.project_id ? null : m.category ?? null);
    const hours = Number(m.hours ?? 0);
    row.entries[m.employee_id] = hours;
    if (!row.overriddenEmployeeIds.includes(m.employee_id)) row.overriddenEmployeeIds.push(m.employee_id);
  }

  // Pinned projects show up even with zero current unsubmitted hours —
  // "a project shows up even before anyone's logged hours against it".
  for (const p of pinned ?? []) {
    ensureRow(`p:${p.project_id}`, p.project_id, null);
  }

  // Abeer, 2026-11-29 (round 3): "include all the categories there in
  // the grid such as sick leave, annual and all the categories, some of
  // them is missing" — every category always gets a row, even at zero,
  // same as the Timesheet grid itself always shows every
  // CATEGORIES_FOR_GRID row regardless of whether it has hours this month.
  for (const category of CATEGORIES_FOR_GRID) {
    ensureRow(`c:${category}`, null, category);
  }

  const projectIds = order.filter((k) => k.startsWith("p:")).map((k) => k.slice(2));
  if (projectIds.length > 0) {
    const { data: projects, error: projErr } = await supabaseAdmin
      .from("projects")
      .select("id, name, client_name, project_number, eco_matrix_number, client_project_number, status, project_type, created_at, updated_at")
      .in("id", projectIds);
    if (projErr) throw projErr;
    const projectById = new Map((projects ?? []).map((p) => [p.id, p as unknown as Project]));
    for (const key of order) {
      if (!key.startsWith("p:")) continue;
      const row = rowsByKey.get(key)!;
      row.project = projectById.get(key.slice(2)) ?? null;
      row.eta = etaByProjectId.get(key.slice(2)) ?? null;
    }
  }

  // Projects first (by name), then every category in the same fixed
  // order the Timesheet grid itself uses (CATEGORIES_FOR_GRID) — mirrors
  // the sample sheet's layout (projects, then Training/Annual Leave/etc.
  // at the bottom) instead of an arbitrary alphabetical mix.
  const categoryOrder = new Map<string, number>(CATEGORIES_FOR_GRID.map((c, i) => [c, i]));
  const rows = order.map((k) => rowsByKey.get(k)!);
  rows.sort((a, b) => {
    if (!!a.project !== !!b.project) return a.project ? -1 : 1;
    if (a.project && b.project) return a.project.name.localeCompare(b.project.name);
    return (categoryOrder.get(a.label ?? "") ?? 0) - (categoryOrder.get(b.label ?? "") ?? 0);
  });

  return { weekStart, weekEnd, rows };
}
