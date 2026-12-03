"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { requireSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { AccessLevel, EmploymentStatus, UserType } from "@/lib/types";

export interface UpdateUserRoleState {
  error?: string;
  success?: boolean;
}

const ACCESS_LEVELS: AccessLevel[] = ["super_admin", "admin", "user"];
const USER_TYPES: UserType[] = ["employee", "intern", "consultant", "accountant", "marketing_bd"];
const EMPLOYMENT_STATUSES: EmploymentStatus[] = ["active", "terminated"];

/**
 * Super-Admin-only. Updates a single user's v3.0 role fields. Will fail
 * with a friendly message (instead of a raw Postgres error) if
 * supabase_patch_7_roles_v3.sql hasn't been run against this DB yet — that
 * migration adds the access_level/user_type/job_title/email columns this
 * writes to, and isn't applied automatically by this app.
 */
export async function updateUserRoleAction(
  userId: string,
  formData: FormData
): Promise<UpdateUserRoleState> {
  await requireSuperAdminOnly();

  const accessLevel = String(formData.get("access_level") ?? "");
  const userType = String(formData.get("user_type") ?? "");
  const email = String(formData.get("email") ?? "").trim();
  const jobTitle = String(formData.get("job_title") ?? "").trim();
  // v3 (supabase_patch_37) — defaults to "active" so older forms/callers
  // that don't send this field never accidentally terminate someone.
  const employmentStatus = String(formData.get("employment_status") ?? "active");

  if (!ACCESS_LEVELS.includes(accessLevel as AccessLevel)) {
    return { error: "Invalid access level." };
  }
  if (!USER_TYPES.includes(userType as UserType)) {
    return { error: "Invalid user type." };
  }
  if (!EMPLOYMENT_STATUSES.includes(employmentStatus as EmploymentStatus)) {
    return { error: "Invalid employment status." };
  }

  // 2026-12-03: "make the email address ... unique as well" — login now
  // also accepts email, so two accounts sharing one would make login
  // ambiguous. Checked here (not just the DB constraint) so the error is
  // friendly even before supabase_patch_38 has been run. Also checked
  // against "username" below, since that column is about to be synced to
  // this same value.
  if (email) {
    const { data: existing, error: lookupError } = await supabaseAdmin
      .from("users")
      .select("id")
      .or(`email.ilike.${email},username.ilike.${email}`)
      .neq("id", userId)
      .maybeSingle();
    if (lookupError && lookupError.code !== "PGRST204" && lookupError.code !== "42703") {
      return { error: lookupError.message };
    }
    if (existing) {
      return { error: "That email is already in use by another user." };
    }
  }

  const update: Record<string, unknown> = {
    access_level: accessLevel,
    user_type: userType,
    email: email || null,
    job_title: jobTitle || null,
    employment_status: employmentStatus,
  };
  // 2026-12-03: "that updated email must be updated on the username column
  // ... because we have changed the emails basically thats our username" —
  // many accounts were originally created with username === email, and
  // login/password-reset/My Documents all key off username in places. Keep
  // it in lockstep with email so changing one never silently breaks login
  // via the other (a blank email leaves username untouched — it's never
  // cleared back out).
  if (email) {
    update.username = email;
  }

  const { error } = await supabaseAdmin
    .from("users")
    .update(update)
    .eq("id", userId);

  if (error) {
    // PGRST204 is PostgREST's own "unknown column" error (it resolves
    // columns via its schema cache before the write ever reaches
    // Postgres) — checked live against a genuinely missing column
    // (see documentActions.ts's matching PGRST205 fix for the missing-
    // table case). 42703 kept as a fallback in case a differently-shaped
    // error ever reaches here some other way.
    if (error.code === "PGRST204" || error.code === "42703") {
      return {
        error: "Role management hasn't been set up yet. Contact your developer, then try again.",
      };
    }
    if (error.code === "23505") {
      return { error: "That email is already in use by another user." };
    }
    return { error: error.message };
  }

  revalidatePath("/manage_roles");
  revalidateTag("users");
  return { success: true };
}
