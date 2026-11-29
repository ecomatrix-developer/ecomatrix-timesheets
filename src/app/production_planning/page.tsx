import { redirect } from "next/navigation";
import { getSession, isAdminOrAbove } from "@/lib/session";
import { getAllProjects, getProductionPlanEligibleEmployees } from "@/lib/data";
import PageTransition from "@/components/PageTransition";
import ProductionPlanningClient from "./ProductionPlanningClient";

export const dynamic = "force-dynamic";

// Abeer, 2026-11-29: "superadmins and admins will be able to add
// projects" — Admin/Super Admin only (isAdminOrAbove, fallback-aware like
// every other v3 role gate in this app).
export default async function ProductionPlanningPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isAdminOrAbove(session)) redirect("/dashboard");

  let projects: Awaited<ReturnType<typeof getAllProjects>> = [];
  let employees: Awaited<ReturnType<typeof getProductionPlanEligibleEmployees>> = [];
  try {
    [projects, employees] = await Promise.all([getAllProjects(), getProductionPlanEligibleEmployees()]);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "PGRST205") throw err;
  }

  return (
    <PageTransition>
      <ProductionPlanningClient projects={projects} employees={employees} />
    </PageTransition>
  );
}
