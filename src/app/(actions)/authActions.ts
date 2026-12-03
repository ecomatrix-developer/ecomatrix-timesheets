"use server";

import bcrypt from "bcryptjs";
import crypto from "crypto";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getUserByUsername, getUserByEmail } from "@/lib/data";
import { createSession, destroySession } from "@/lib/session";
import { sendPlainEmail, sendHtmlEmail } from "@/lib/mailer";
import { buildPasswordResetEmail } from "@/lib/emailTemplates";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Builds an absolute URL back to this same deployment from the live
 * incoming request's own headers — works for localhost, a preview deploy,
 * or production, with nothing to configure manually (no env var, no
 * "Authentication" URL settings screen needed, since this app doesn't use
 * Supabase Auth).
 */
async function getBaseUrl(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export interface LoginState {
  error?: string;
}

export async function loginAction(
  _prevState: LoginState,
  formData: FormData
): Promise<LoginState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!username || !password) {
    return { error: "Username and password are required." };
  }

  // 2026-12-03: "make it like login would be on emails not usernames, so
  // whatever email is there for that employee they will be able to login
  // by that only" — email is now the real identifier. Checked by email
  // FIRST so a stale/old email in the input never matches. Username is
  // only a fallback for an employee with no email on file yet (e.g. before
  // supabase_patch_7/38 have been run); once a user has an email set, a
  // username-only match is explicitly rejected below so their old email
  // (which may equal their username) can never log them in again.
  let user = await getUserByEmail(username);
  if (!user) {
    const byUsername = await getUserByUsername(username);
    if (byUsername && byUsername.email) {
      return { error: "Please log in using your email address." };
    }
    user = byUsername;
  }
  if (!user) {
    return { error: "Invalid credentials" };
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    return { error: "Invalid credentials" };
  }

  // v3 (supabase_patch_37) — "just their login would be disabled" for a
  // terminated employee, checked after the password so this never leaks
  // whether a username exists, only whether the account is still active.
  if (user.employment_status === "terminated") {
    return { error: "Your account has been deactivated. Contact your Super Admin." };
  }

  await createSession({
    userId: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    // Undefined on every user until supabase_patch_7_roles_v3.sql has run
    // (the columns won't exist yet, so getUserByUsername's select("*")
    // simply won't return them) — createSession/getSession already treat
    // that as "fall back to role", so this line is a no-op today and
    // starts working the moment the migration + backfill land.
    accessLevel: user.access_level,
    userType: user.user_type,
    jobTitle: user.job_title,
  });

  redirect("/dashboard");
}

export async function logoutAction() {
  await destroySession();
}

export interface PasswordResetRequestState {
  submitted?: boolean;
}

/**
 * 2026-12-02: looks the user up by EMAIL, not username — "majorly username
 * wont be easily remembered" — and is a real self-service reset. Generates
 * a random token, stores only its SHA-256 hash (supabase_patch_35) — the
 * raw token only ever exists in the emailed link, never in the DB — and
 * emails that same address a link that lets the user set a new password
 * themselves, no admin involved.
 *
 * Falls back to the old admin-notify path (logged to contact_submissions +
 * emailed to OWNER_EMAIL/ADMIN_EMAIL) only if the token insert itself fails
 * (e.g. the table doesn't exist yet pre-migration) — never silently does
 * nothing once a matching account is found.
 *
 * No session required — the whole point is the person can't log in — and
 * the response is identical whether or not the email matches an account,
 * so this can't be used to probe for valid accounts.
 */
export async function requestPasswordResetAction(
  email: string
): Promise<PasswordResetRequestState> {
  const trimmed = email.trim();
  if (trimmed) {
    const user = await getUserByEmail(trimmed);
    if (user && user.email) {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

      const { error } = await supabaseAdmin
        .from("password_reset_tokens")
        .insert({ user_id: user.id, token_hash: tokenHash, expires_at: expiresAt });

      if (!error) {
        const baseUrl = await getBaseUrl();
        const resetUrl = `${baseUrl}/reset_password?token=${rawToken}`;
        const { subject, html, text } = buildPasswordResetEmail({
          name: user.name,
          resetUrl,
        });
        await sendHtmlEmail([user.email], subject, html, text).catch(() => {});
        return { submitted: true };
      }

      // Table missing pre-migration, or insert failed — fall back to the
      // old admin-notify path rather than silently doing nothing.
      await supabaseAdmin
        .from("contact_submissions")
        .insert({
          user_id: user.id,
          username: user.username,
          name: user.name,
          subject: "Password reset requested",
          message: `${user.name} (${user.username}) requested a password reset from the login page, but the self-service reset link could not be sent.`,
          source: "password_reset",
        })
        .then(() => {}, () => {}); // best-effort — must never block the generic response below

      const recipients = [process.env.OWNER_EMAIL, process.env.ADMIN_EMAIL].filter(
        (v): v is string => !!v
      );
      if (recipients.length > 0) {
        await sendPlainEmail(
          recipients,
          `[Timesheet App] Password reset requested: ${user.username}`,
          `${user.name} (${user.username}) requested a password reset from the login page.\n\nReset it from Employees & Roles and share the new password with them directly.`
        ).catch(() => {});
      }
    }
  }
  return { submitted: true };
}

export interface ResetPasswordWithTokenState {
  error?: string;
  success?: boolean;
}

/** Looked up when /reset_password loads, to show a form or an "invalid/expired link" message. */
export async function validateResetTokenAction(
  token: string
): Promise<{ valid: boolean }> {
  if (!token) return { valid: false };
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const { data } = await supabaseAdmin
    .from("password_reset_tokens")
    .select("expires_at, used_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (!data || data.used_at) return { valid: false };
  if (new Date(data.expires_at).getTime() < Date.now()) return { valid: false };
  return { valid: true };
}

/**
 * Redeems a reset-link token: verifies it's unexpired and unused, sets the
 * new password (same bcrypt cost-10 hashing as everywhere else), then
 * marks the token used so the same link can never be replayed. No session
 * required — this IS the login-alternative path for someone locked out.
 */
export async function resetPasswordWithTokenAction(
  _prevState: ResetPasswordWithTokenState,
  formData: FormData
): Promise<ResetPasswordWithTokenState> {
  const token = String(formData.get("token") ?? "");
  const newPassword = String(formData.get("password") ?? "");
  const confirmPassword = String(formData.get("confirmPassword") ?? "");

  if (!token) return { error: "Missing or invalid reset link." };
  if (newPassword.length < 6) {
    return { error: "Password must be at least 6 characters." };
  }
  if (newPassword !== confirmPassword) {
    return { error: "Passwords do not match." };
  }

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const { data: resetRow } = await supabaseAdmin
    .from("password_reset_tokens")
    .select("id, user_id, expires_at, used_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (!resetRow || resetRow.used_at) {
    return { error: "This reset link is invalid or has already been used." };
  }
  if (new Date(resetRow.expires_at).getTime() < Date.now()) {
    return { error: "This reset link has expired. Please request a new one." };
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  const { error: updateError } = await supabaseAdmin
    .from("users")
    .update({ password_hash: passwordHash })
    .eq("id", resetRow.user_id);
  if (updateError) return { error: "Something went wrong. Please try again." };

  await supabaseAdmin
    .from("password_reset_tokens")
    .update({ used_at: new Date().toISOString() })
    .eq("id", resetRow.id);

  return { success: true };
}
