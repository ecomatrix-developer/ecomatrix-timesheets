import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import {
  listEmployees,
  listProjects,
  getEmployeeHoursSummary,
  getProjectSummary,
  getLeaveSummary,
  getSubmissionStatus,
  getOrgOverview,
  getUserInfo,
} from "./dataTools";

// Abeer, 2026-11-30: "no it does not have KB every answer would be from
// database... real answers from the database and frontend values should
// match" — dropped search_knowledge_base (semantic search over a
// separately-maintained ai_knowledge_chunks table) from the active
// toolset. Every answer this agent gives now has to come from a live,
// parameterized read of the same tables the app's own pages render from
// — nothing pre-written/static in the loop. (knowledgeSearch.ts/voyage.ts
// and the ai_knowledge_chunks table are left in place, unused, rather
// than dropped outright — reversible if that's ever wanted back.)
//
// The curated set of safe, parameterized queries Claude can call — never
// arbitrary SQL. Each one maps to a specific, bounded Supabase read.
export const AI_TOOLS: Anthropic.Tool[] = [
  {
    name: "list_employees",
    description:
      "List all employees (name, username, id). Use this to see who exists or to resolve an ambiguous employee reference before trying another tool.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description:
      "Search/list projects by free-text name/number/client match, status, client, or project type. Use this before get_project_summary if you don't know the exact project name.",
    input_schema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Free-text match against project name, number, or client." },
        status: { type: "string", enum: ["active", "completed", "re-work", "archived"] },
        client_name: { type: "string" },
        project_type: { type: "string", enum: ["Energy Modelling", "BIM and AutoCad"] },
      },
    },
  },
  {
    name: "get_employee_hours_summary",
    description:
      "Total hours logged by one person over a date range, split by project and by leave category (PTO, Annual/Earned Leave, Sick Leave, etc). Works for ANY account — employee, intern, consultant, accountant, admin, or super admin, not just plain 'employee' accounts. Dates default to all-time if omitted.",
    input_schema: {
      type: "object",
      properties: {
        employee: { type: "string", description: "Person's name or username (fuzzy match) — any account type." },
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["employee"],
    },
  },
  {
    name: "get_project_summary",
    description:
      "Project metadata (client, status, type) plus total hours logged and the per-employee breakdown, over an optional date range.",
    input_schema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name, number, or close match." },
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["project"],
    },
  },
  {
    name: "get_leave_summary",
    description:
      "Leave/category hours (Statutory holiday, Annual/Earned Leave, Special Vacation, Sick Leave, Training / Research, Overhead, PTO, PTO BANKING, Special Vacation Banking) for one person (any account type — employee, intern, consultant, accountant, admin, or super admin), or org-wide if employee is omitted.",
    input_schema: {
      type: "object",
      properties: {
        employee: { type: "string" },
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
      },
    },
  },
  {
    name: "get_submission_status",
    description:
      "For one person (any account type — employee, intern, consultant, accountant, admin, or super admin) and date range, which weekdays have a submitted (locked) timesheet and which weekdays are still missing one. Weekends are never required.",
    input_schema: {
      type: "object",
      properties: {
        employee: { type: "string" },
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["employee", "date_from", "date_to"],
    },
  },
  {
    name: "get_org_overview",
    description:
      "Company-wide snapshot: total hours logged, employee/project counts, projects by status, and the top 5 projects/employees by hours over a date range (defaults to all-time).",
    input_schema: {
      type: "object",
      properties: {
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
      },
    },
  },
  {
    name: "get_user_info",
    description:
      "Look up one specific person's role/access level/user type/job title/email (pass 'person'), OR list every account filtered by access_level (super_admin/admin/user) and/or user_type (employee/intern/consultant/accountant/marketing_bd) when 'person' is omitted. Use this for 'who is an admin', 'what's X's role', 'list all accountants', etc — list_employees only covers non-admin accounts and has no role/access-level info at all.",
    input_schema: {
      type: "object",
      properties: {
        person: { type: "string", description: "Name or username (fuzzy match). Omit to list/filter everyone instead." },
        access_level: { type: "string", enum: ["super_admin", "admin", "user"] },
        user_type: { type: "string", enum: ["employee", "intern", "consultant", "accountant", "marketing_bd"] },
      },
    },
  },
];

export async function executeTool(name: string, input: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "list_employees":
      return listEmployees();
    case "list_projects":
      return listProjects(input);
    case "get_employee_hours_summary":
      return getEmployeeHoursSummary(input as unknown as Parameters<typeof getEmployeeHoursSummary>[0]);
    case "get_project_summary":
      return getProjectSummary(input as unknown as Parameters<typeof getProjectSummary>[0]);
    case "get_leave_summary":
      return getLeaveSummary(input);
    case "get_submission_status":
      return getSubmissionStatus(input as unknown as Parameters<typeof getSubmissionStatus>[0]);
    case "get_org_overview":
      return getOrgOverview(input);
    case "get_user_info":
      return getUserInfo(input);
    default:
      return { error: `Unknown tool: ${name}` };
  }
}
