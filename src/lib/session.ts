import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { AccessLevel, SessionPayload, UserType } from "./types";

const SESSION_COOKIE = "ts_session";
// Idle timeout, not a flat session lifetime: middleware re-signs the token
// with a fresh expiry on every authenticated request, so the clock only
// runs out after this many seconds pass with NO requests at all. 30 min
// of actual inactivity logs the user out and requires signing in again.
export const SESSION_DURATION_SECONDS = 60 * 30;

function getSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      "SESSION_SECRET is missing or too short. Set a long random value in .env.local."
    );
  }
  return new TextEncoder().encode(secret);
}

export async function createSession(payload: SessionPayload): Promise<void> {
  const token = await new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DURATION_SECONDS}s`)
    .sign(getSecretKey());

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DURATION_SECONDS,
  });
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
  cookieStore.delete(DOCS_UNLOCK_COOKIE);
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (
      typeof payload.userId === "string" &&
      typeof payload.username === "string" &&
      typeof payload.name === "string" &&
      (payload.role === "admin" || payload.role === "employee")
    ) {
      return {
        userId: payload.userId,
        username: payload.username,
        name: payload.name,
        role: payload.role,
        // Optional v3.0 fields — only present once a user has logged in
        // again after the role migration (patch_7) has been run. Older
        // still-valid sessions simply won't carry these, which is exactly
        // why every check below falls back to `role` instead of assuming
        // they exist.
        accessLevel: payload.accessLevel as AccessLevel | null | undefined,
        userType: payload.userType as UserType | null | undefined,
        jobTitle: (payload.jobTitle as string | null | undefined) ?? undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function requireSession(): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) {
    throw new Error("UNAUTHENTICATED");
  }
  return session;
}

export async function requireAdmin(): Promise<SessionPayload> {
  const session = await requireSession();
  if (session.role !== "admin") {
    throw new Error("FORBIDDEN");
  }
  return session;
}

// --- v3.0 access-level helpers -------------------------------------------
// These layer on top of the untouched requireAdmin()/role checks above —
// nothing existing calls these yet, so adding them changes no behavior
// for any page until it's explicitly switched over. Every one of them
// falls back to the legacy `role` field when accessLevel isn't present on
// the session (i.e. before patch_7 has been run and re-logged-in), so a
// page gated on isAdminOrAbove() behaves identically to the old
// `role === "admin"` check until the new field actually shows up.
export function isSuperAdmin(session: SessionPayload): boolean {
  return session.accessLevel === "super_admin";
}

export function isAdminOrAbove(session: SessionPayload): boolean {
  if (session.accessLevel) {
    return session.accessLevel === "admin" || session.accessLevel === "super_admin";
  }
  return session.role === "admin";
}

export async function requireSuperAdmin(): Promise<SessionPayload> {
  const session = await requireSession();
  if (!isSuperAdmin(session)) {
    throw new Error("FORBIDDEN");
  }
  return session;
}

// For the screens the brief marks Super-Admin-only even though today's
// `role` column can't tell Admin from Super Admin (both sync to 'admin').
// Falls back to the old role === "admin" check when accessLevel hasn't
// been assigned yet, so behavior is unchanged for anyone not yet migrated
// — but once a session carries an explicit accessLevel, only
// "super_admin" passes, correctly excluding a plain Admin.
export function isSuperAdminOnly(session: SessionPayload): boolean {
  if (session.accessLevel) return session.accessLevel === "super_admin";
  return session.role === "admin";
}

export async function requireSuperAdminOnly(): Promise<SessionPayload> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    throw new Error("FORBIDDEN");
  }
  return session;
}

// Abeer, 2026-11-27: "for the accountant login, make it like a custom
// dashboard... all users doc view o that accountant can check the docs of
// the users and also upload them" — the one deliberate widening of the
// "only the employee and Super Admin" documents rule below. userType is
// the v3.0 axis Accountant lives on (not accessLevel), so this checks
// that instead.
export function isAccountant(session: SessionPayload): boolean {
  return session.userType === "accountant";
}

export function isSuperAdminOrAccountant(session: SessionPayload): boolean {
  return isSuperAdmin(session) || isAccountant(session);
}

export async function requireSuperAdminOrAccountant(): Promise<SessionPayload> {
  const session = await requireSession();
  if (!isSuperAdminOrAccountant(session)) {
    throw new Error("FORBIDDEN");
  }
  return session;
}

// A document belonging to `employeeId` is visible only to that employee
// themselves, a Super Admin, or an Accountant — nobody else, including a
// plain Admin (matches the brief's "No access to other people's personal
// documents" rule, and Abeer's explicit instruction that nobody but the
// employee, Super Admin, and (2026-11-27) Accountant can ever see their
// documents). Uses the strict isSuperAdmin (no legacy-role fallback)
// deliberately: documents are a brand-new feature with no prior "admin
// could already see these" behavior to stay compatible with, so there's
// no reason to admit a not-yet-migrated legacy admin here the way
// isSuperAdminOnly does for older pages.
export function canAccessEmployeeDocuments(session: SessionPayload, employeeId: string): boolean {
  return session.userId === employeeId || isSuperAdminOrAccountant(session);
}

// --- My Documents re-entry password gate ---------------------------------
// Abeer, 2026-11-30: "make the 'My documents' folder password protected...
// it should ask for the user's login password" — a step-up check on top of
// the normal session: being logged in is not enough, re-typing your own
// login password unlocks it separately. Its own short-lived, SESSION_SECRET
// -signed cookie, tied to this specific user id, on its own clock — leaving
// the page and coming back later asks again, while normal use (reload, a
// form save) inside that window doesn't nag every time.
const DOCS_UNLOCK_COOKIE = "ts_docs_unlock";
const DOCS_UNLOCK_DURATION_SECONDS = 15 * 60;

export async function unlockMyDocuments(userId: string): Promise<void> {
  const token = await new SignJWT({ userId, scope: "my_documents" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${DOCS_UNLOCK_DURATION_SECONDS}s`)
    .sign(getSecretKey());

  const cookieStore = await cookies();
  cookieStore.set(DOCS_UNLOCK_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: DOCS_UNLOCK_DURATION_SECONDS,
  });
}

export async function isMyDocumentsUnlocked(userId: string): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(DOCS_UNLOCK_COOKIE)?.value;
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    return payload.scope === "my_documents" && payload.userId === userId;
  } catch {
    return false;
  }
}

// Abeer, 2026-12-01: "as soon as you come out of the documents page lock
// that again, everytime user has to put password to go in" — the unlock
// is now single-use: MyDocumentsClient calls this once, right after it
// actually mounts with the real document data, consuming the cookie
// immediately. Leaving (or even just refreshing) the page always finds it
// gone and asks again — the TTL above is only a backstop for the rare
// case this explicit call doesn't fire.
export async function lockMyDocuments(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(DOCS_UNLOCK_COOKIE);
}
