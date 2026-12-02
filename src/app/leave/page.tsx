import { redirect } from "next/navigation";
import { getSession, isSuperAdminOnly, isSuperAdminOrAccountant } from "@/lib/session";
import {
  getLeaveRequestsForEmployee,
  getAllLeaveRequests,
  getLeaveRequestMessages,
  getLeaveSummaryForEmployee,
  getLeaveBalancePeriodsForEmployee,
  getAllUsers,
  getCurrentLeaveBalancesByEmployee,
  getAllLeaveBalancesByEmployee,
  getMedicalCertificateUploadedAtByEmployee,
  getCompOffSummary,
  type CompOffSummaryRow,
} from "@/lib/data";
import {
  quarterRangeForDate,
  latestSickRequestCreatedAt,
  medicalCertSatisfiesCurrentSickLeave,
} from "@/lib/leavePolicy";
import PageTransition from "@/components/PageTransition";
import LeaveClient from "./LeaveClient";
import type { LeaveRequest, LeaveRequestMessage, LeaveSummary, PublicUser, LeaveBalance } from "@/lib/types";

export const dynamic = "force-dynamic";

// Everyone gets "My Requests" + a new-request form, including the reply
// thread on their own request — an Admin requesting leave is just another
// requester here, same as an Employee/Intern/Consultant/etc (2026-11-22:
// "admins also will request or send contact like employees and others").
// Only Super Admin gets the org-wide approval/decision view — Abeer,
// 2026-11-21: "make sure only superadmins are able to see that, normal
// admins cant they can only request" — that restriction is specifically
// about DECIDING (and reading/replying on someone ELSE's request), not
// about an Admin's own request. isSuperAdminOnly is fallback-aware, so
// this works for today's unmigrated single-admin-tier accounts too.
// allRequests is the FULL, unfiltered history (every status, every
// employee, no date bound) — the client derives "still pending" from it
// for the quick-action list, and renders the rest as a permanent decision
// history. Both queries are wrapped so this page never 500s if
// supabase_patch_10_leave_requests.sql hasn't been run yet.
export default async function LeavePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  // Abeer, 2026-12-02: "there would be no leave portal for consultant" —
  // previously a Consultant could still request leave here (only the nav
  // link was hidden); same defense-in-depth redirect /projects already
  // uses for a page that's no longer offered to a user type.
  if (session.userType === "consultant") redirect("/dashboard");

  const canDecide = isSuperAdminOnly(session);
  // Abeer, 2026-11-29: "inside the leave portal for superadmins and
  // accountant there will be a new table for this comp offs" — broader
  // than canDecide (approve/reject stays Super-Admin-only); only this one
  // table's visibility extends to Accountant.
  const canViewCompOffs = isSuperAdminOrAccountant(session);

  let myRequests: LeaveRequest[] = [];
  let allRequests: LeaveRequest[] = [];
  let threads: Record<string, LeaveRequestMessage[]> = {};
  let mySummary: LeaveSummary | null = null;
  let myPeriods: LeaveBalance[] = [];
  let allUsers: PublicUser[] = [];
  let leaveBalances: Record<string, LeaveBalance> = {};
  let leaveBalancesByEmployee: Record<string, LeaveBalance[]> = {};
  let compOffSummary: CompOffSummaryRow[] = [];
  // Abeer, 2026-11-27: "medical certificate after 3 single sick days in a
  // quarter... superadmins can see that document" — computed for
  // everyone, but only Super Admin gets the full org-wide map; a regular
  // employee only ever learns their OWN status (myCertOnFile), never
  // whether some other employee has filed one.
  const medicalCertStatusByEmployee: Record<string, boolean> = {};
  let myCertOnFile = false;
  try {
    [myRequests, mySummary, myPeriods] = await Promise.all([
      getLeaveRequestsForEmployee(session.userId),
      getLeaveSummaryForEmployee(session.userId),
      getLeaveBalancePeriodsForEmployee(session.userId),
    ]);
    const quarter = quarterRangeForDate();
    const certUploadedAtMap = await getMedicalCertificateUploadedAtByEmployee(quarter.start).catch(
      () => ({}) as Record<string, string>
    );
    myCertOnFile = medicalCertSatisfiesCurrentSickLeave(
      latestSickRequestCreatedAt(myRequests, session.userId, quarter.start),
      certUploadedAtMap[session.userId] ?? null
    );
    if (canDecide) {
      [allRequests, threads, allUsers, leaveBalances, leaveBalancesByEmployee] = await Promise.all([
        getAllLeaveRequests(),
        // Super Admin sees every thread at once — covers their own requests too.
        getLeaveRequestMessages(),
        getAllUsers(),
        getCurrentLeaveBalancesByEmployee(),
        getAllLeaveBalancesByEmployee(),
      ]);
      for (const u of allUsers) {
        medicalCertStatusByEmployee[u.id] = medicalCertSatisfiesCurrentSickLeave(
          latestSickRequestCreatedAt(allRequests, u.id, quarter.start),
          certUploadedAtMap[u.id] ?? null
        );
      }
    } else {
      threads = await getLeaveRequestMessages(myRequests.map((r) => r.id));
    }
    if (canViewCompOffs) {
      compOffSummary = await getCompOffSummary();
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "PGRST205") throw err;
  }

  return (
    <PageTransition>
      <LeaveClient
        myRequests={myRequests}
        allRequests={allRequests}
        canDecide={canDecide}
        threads={threads}
        viewerId={session.userId}
        mySummary={mySummary}
        myPeriods={myPeriods}
        allUsers={allUsers}
        leaveBalances={leaveBalances}
        leaveBalancesByEmployee={leaveBalancesByEmployee}
        medicalCertStatusByEmployee={medicalCertStatusByEmployee}
        myCertOnFile={myCertOnFile}
        canViewCompOffs={canViewCompOffs}
        compOffSummary={compOffSummary}
      />
    </PageTransition>
  );
}
