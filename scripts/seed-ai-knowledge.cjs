// Seeds/updates src/lib/ai's knowledge base (ai_knowledge_chunks — see
// supabase_patch_6_ai_assistant.sql) with FAQ/feature/policy text for the
// admin chat assistant's search_knowledge_base tool. Idempotent: each
// topic is upserted by title (delete-then-insert), so re-running this
// after editing/adding an entry below is always safe — it never
// duplicates rows. Run with: npm run seed:ai-knowledge
//
// No dotenv dependency — parses .env.local directly so this never
// depends on whatever happens to be transitively installed.

const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

function loadEnv() {
  const envPath = path.join(__dirname, "..", ".env.local");
  const env = {};
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_0-9]+)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

const env = loadEnv();
const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

async function embedTexts(texts) {
  const apiKey = env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("VOYAGE_API_KEY is not set in .env.local.");
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ input: texts, model: "voyage-3", input_type: "document" }),
  });
  if (!res.ok) throw new Error(`Voyage embeddings request failed (${res.status}): ${await res.text()}`);
  const json = await res.json();
  return json.data.map((d) => d.embedding);
}

// Add a new object here (or edit an existing one in place) any time a
// feature changes enough that the chatbot's answer would otherwise go
// stale, then rerun `npm run seed:ai-knowledge`.
const TOPICS = [
  {
    source: "faq",
    title: "How do I unlock/reopen someone's submitted timesheet?",
    content:
      "Go to the 'Reopen Timesheets' tab in the sidebar, pick the month the submission falls in, find the employee's row, and click Reopen. As of 2026-11-21 this is Super Admin only — a plain Admin no longer has this tab.",
  },
  {
    source: "feature-doc",
    title: "Reopening a submitted (locked) day",
    content:
      "Only a Super Admin can reopen a submitted day (moved off the Admin tier on 2026-11-21), from the 'Reopen Timesheets' tab in the sidebar. That page lists submitted days month-by-month (pick a month to see that month's submissions, to keep it fast) across ALL employees, with a Reopen button per row. Reopening deletes that day's lock (its submitted_days row), letting the employee edit it again. It does not delete the employee's logged hours, only the lock.",
  },
  {
    source: "feature-doc",
    title: "User types / roles available",
    content:
      "A user has two independent fields: access_level (super_admin, admin, or user) controlling what they can see/do in the app, and user_type (employee, intern, consultant, accountant, or marketing_bd) which only affects which projects they can select on the timesheet and how they're grouped/reported. A Super Admin assigns both from the 'Employees & Roles' page. Marketing & BD was added 2026-11-21.",
  },
  {
    source: "feature-doc",
    title: "Employees & Roles page",
    content:
      "Create Employee and Manage Roles were merged into one Super-Admin-only page, 'Employees & Roles', with a 'Create Employee' button in the top-right corner. From the same page a Super Admin can change any user's access level and user type, and use 'Reset Password' to generate and show a brand-new password for that user once. The app never stores or displays a user's actual current password — passwords are one-way hashed (bcrypt), so this issues a new password rather than revealing the old one.",
  },
  {
    source: "feature-doc",
    title: "Project visibility by user type",
    content:
      "A project can optionally be restricted to specific user types via 'Visible To' at creation/edit. If left unset (the default for every pre-existing project), Employees can always see it; Intern/Consultant/Accountant/Marketing & BD users only see a project once it's explicitly opened to their user type. This keeps the original ~198 legacy projects visible to Employees without requiring every one to be manually re-tagged. Admin and Super Admin always see every project regardless of this setting.",
  },
  {
    source: "feature-doc",
    title: "Multi-category project creation (Energy / BIM / Marketing & BD)",
    content:
      "When creating a project, the admin picks one or more categories: Energy, BIM, and/or Marketing & BD — a single project can be both Energy and BIM, for example. Picking only Marketing & BD switches the form to a simplified Marketing project (just a name, no client/ECO-number fields). Any other combination still produces one legacy project_type value, Energy Modelling or BIM and AutoCad (BIM wins if both are picked), which is what the Timesheet page's grouped project dropdown actually uses.",
  },
  {
    source: "feature-doc",
    title: "Contact Us inbox and notification bell",
    content:
      "Every Contact Us form submission (from Employee/Intern/Consultant/Marketing & BD) and every 'Forgot Password?' request is saved permanently in one table, never only emailed. Admin and Super Admin see a notification bell in the sidebar with a live unread count (contact submissions + pending leave requests), and can browse every submission, old or new, read or unread, on the Inbox page (/contact_submissions).",
  },
  {
    source: "feature-doc",
    title: "Weekly timesheet backup",
    content:
      "Every Monday, the app automatically emails a PDF timesheet backup for the prior week — one PDF per employee — to anup@ecomatrix.io and ervtool.ecomatrix@gmail.com. A Super Admin can also trigger the same backup manually from Database Stats ('Run Backup Now') at any time. There is no Google Drive upload step; it's email-only.",
  },
  // Abeer, 2026-11-30: "user query can be anything... perfect answers" —
  // everything below fills gaps the original Nov-21 seed never covered
  // (added after Production Planning, the leave overhaul, and the
  // documents password gate shipped). Each topic stays narrow/single-idea
  // on purpose — that's what makes the embedding similarity search for a
  // specific question land on the right chunk instead of a vague one.
  {
    source: "policy",
    title: "How timesheet hours and overtime are calculated",
    content:
      "A full workday is 7 hours 45 minutes (7.75 hours). Hours can only be entered in 15-minute (0.25-hour) steps. On a weekday, anything logged beyond 7.75 hours counts as overtime; on a weekend, the entire day counts as overtime since no regular hours are expected. Special Vacation Banking hours are excluded from the 'has this day hit the minimum' check so a banked-day offset can never block submission of a day that was genuinely worked.",
  },
  {
    source: "policy",
    title: "Submitting and locking a timesheet day",
    content:
      "A weekday can only be submitted once its total reaches the 7.75-hour minimum; weekends have no minimum. Once a day is submitted it locks — the employee can no longer edit it themselves. The only way to unlock an already-submitted day is a Super Admin using the 'Reopen Timesheets' page for that specific employee and date.",
  },
  {
    source: "policy",
    title: "The 'finish last week before starting a new one' rule",
    content:
      "Starting with the week of November 9, 2026, an employee cannot begin logging hours for a new week until every weekday of the immediately preceding week has been submitted. This is not retroactive — a week already in progress when the rule began, or a brand-new employee's first week, is exempt since there is no valid prior week to compare against.",
  },
  {
    source: "policy",
    title: "Why a timesheet day can get blocked from submitting (comment mismatch)",
    content:
      "Every project row with hours logged on a weekday needs a comment before that day can submit — either a plain note or a structured category breakdown (Geometry, HVAC, Simulation & QA/QC, BIM, etc). If someone edits the hours after already saving a structured breakdown so the two no longer add up, the system blocks submission of that day until the comment is fixed or re-saved — this exists specifically to stop a quietly-wrong number from being submitted as if it were accurate.",
  },
  {
    source: "policy",
    title: "Categories an employee can never type into directly",
    content:
      "Statutory Holiday, Annual/Earned Leave, Sick Leave, Special Vacation, Special Vacation Banking, and Unpaid Leave can never be typed into directly by an employee on any date. The only way a number lands in one of these rows is a Super Admin approving a matching leave request (or declaring a Statutory Holiday), which auto-fills and locks that day. This is enforced both in the browser and again on the server.",
  },
  {
    source: "policy",
    title: "Leave request submission and per-day leave type",
    content:
      "When requesting leave, an employee picks a start and end date, then for every individual date inside that range chooses which leave type applies and whether it's a half-day or full day — so one request can mix leave types or half/full days across its date range rather than forcing one type onto the whole range.",
  },
  {
    source: "policy",
    title: "What happens when a Super Admin approves a leave request",
    content:
      "The moment a leave request is approved, the matching day(s) on that employee's own timesheet are automatically filled in under the correct locked category (7.75 hours for a full day, 4 hours for a half day). If it was a full day with nothing else expected to be logged, that day is also auto-submitted and locked immediately — the employee never has to separately submit a day that was entirely leave.",
  },
  {
    source: "policy",
    title: "Annual and sick leave balances, carry-forward, and running out",
    content:
      "By default each employee gets 13 Annual/Earned Leave days and 8 Sick Leave days per calendar year (Jan 1 - Dec 31), unless a Super Admin has assigned a custom period/allowance for that person. Up to 5 unused Annual/Earned Leave days carry forward into the next period. If a request would take the balance negative, the extra days are automatically converted to Unpaid Leave instead, flagged on-screen, rather than letting the balance go negative.",
  },
  {
    source: "policy",
    title: "Medical certificate requirement for sick leave",
    content:
      "Once an employee has taken or requested 3 separate single sick days within the same calendar quarter, any further sick leave request requires a fresh medical certificate on file — a new sick request makes any previously uploaded certificate stale again, even one from earlier the same quarter. Super Admins are emailed automatically the moment this threshold is crossed with no valid certificate on file.",
  },
  {
    source: "policy",
    title: "Frequent leave request flag",
    content:
      "An employee with 4 or more separate approved leave requests inside any trailing 30-day window is flagged in the admin view as taking leave unusually often. This is a soft, informational signal for a manager to check in — it does not block or restrict anything automatically.",
  },
  {
    source: "policy",
    title: "Admin-added leave and declaring a Statutory Holiday",
    content:
      "A Super Admin can record a leave entry for an employee with no formal request behind it (e.g. late coming), saved as already-approved and labeled 'Added by Admin'. Separately, a Super Admin can declare a company-wide Statutory Holiday for one date across any number of chosen employees at once — also pre-approved and auto-synced into each person's timesheet. Statutory Holiday is the one leave type an employee can never request for themselves.",
  },
  {
    source: "policy",
    title: "Temporary: leave requests currently allow backdating",
    content:
      "As a short-term accommodation while historical leave records get caught up in the system, employees are currently allowed to pick a PAST start/end date on a new leave request (normally the earliest allowed date is always 'today'). This is explicitly temporary and will be switched back off once the backlog of old dates is entered. Leave approval and the automatic timesheet-locking behavior are unaffected either way.",
  },
  {
    source: "feature-doc",
    title: "What Production Planning is and who can use it",
    content:
      "Production Planning is a forward-looking weekly grid, visible only to Admin and Super Admin, showing one row per project (plus a handful of freely-editable categories) and one column per eligible employee, for answering 'who has time free this coming week and what should they work on' — separate from the Timesheet, which only shows what already happened.",
  },
  {
    source: "feature-doc",
    title: "Why editing Production Planning never changes an employee's real timesheet",
    content:
      "Everything typed into Production Planning's Edit mode is saved to its own separate overlay, entirely apart from the real timesheet data an employee's own Timesheet page reads and writes. An admin's override only changes what Production Planning (and its 'Finalize Planning' email) displays — it never writes back into or corrupts what the employee actually logged. The employee's real numbers stay exactly as they entered them no matter what an admin types over the top in this view.",
  },
  {
    source: "feature-doc",
    title: "Production Planning: editable rows vs. always-locked rows",
    content:
      "Every project row, plus 4 special categories (Training / Research, Overhead, PTO, PTO Banking), can be freely overridden in Production Planning's Edit mode. The 6 leave/holiday categories (Statutory Holiday, Annual/Earned Leave, Sick Leave, Special Vacation, Special Vacation Banking, Unpaid Leave) stay permanently read-only there too, since they are real already-approved leave facts, not numbers an admin should plan around.",
  },
  {
    source: "feature-doc",
    title: "Who is excluded from Production Planning, and why",
    content:
      "Consultants and Accountants never appear as a column in Production Planning, and their hours are never counted into any row, employee, or org-wide availability total — their work doesn't fit the weekly staff-allocation model the tool is built around. Two specific named test/admin accounts are also excluded as a one-off housekeeping decision.",
  },
  {
    source: "feature-doc",
    title: "Production Planning: leave visibility and project ETA",
    content:
      "Unlike every other view in the app, Production Planning keeps the 6 leave/holiday categories visible even after the day they fall on has been submitted and locked, since knowing someone is on leave matters for planning regardless of submission status. Each project row also has its own ETA (estimated delivery date) field, scoped to that one week's plan only — switching to a different week resets that project's ETA back to blank, since an estimate made for one week's conversation shouldn't silently carry over to another.",
  },
  {
    source: "feature-doc",
    title: "Finalize Planning email",
    content:
      "Clicking 'Finalize Planning' emails a complete snapshot of that week's Production Planning grid — every row, every employee's hours, each project's total and ETA, and the org-wide availability figure — to every eligible employee (the same set shown in the grid; Consultants and Accountants are excluded from the email too).",
  },
  {
    source: "feature-doc",
    title: "My Documents password protection",
    content:
      "Opening 'My Documents' now requires re-entering your own login password before any document data is shown or even sent to the browser — checked against the exact same password used to sign in, there is no separate documents password. Once unlocked it won't ask again for a short while during active use, but stepping away and coming back later, or logging out, requires unlocking again. This exists as an extra layer of protection specifically for personal paperwork (ID proofs, bank details, salary slips).",
  },
  {
    source: "feature-doc",
    title: "Who can see an employee's documents",
    content:
      "A document is only ever visible to the employee it belongs to, and to a Super Admin or Accountant — never to a plain Admin, by deliberate design, since personal paperwork is considered more sensitive than ordinary timesheet data. Super Admin/Accountant manage everyone's documents from 'Upload Documents'; each employee sees only their own from 'My Documents'.",
  },
  {
    source: "feature-doc",
    title: "Salary slip generation",
    content:
      "Super Admin or Accountant can generate an official salary slip PDF for any employee for any month — earnings, deductions, and leave summary, with the total payout spelled out in words as well as figures. It can either be filed straight into that employee's own 'Salary Slips' documents folder (visible to them immediately in My Documents) or just downloaded with nothing saved anywhere.",
  },
  {
    source: "feature-doc",
    title: "Project numbering and the task/comment taxonomy",
    content:
      "Every project gets a system-generated Eco Matrix number (two-digit year plus a running number, e.g. '26-041') alongside the client's own reference number if they have one. Projects are grouped into Energy Modelling or BIM and AutoCAD, which drives both the Timesheet's grouped project dropdown and which comment sub-categories apply (Energy Modelling: Geometry, Thermal Template, HVAC, Simulation & QA/QC, Reporting; BIM/Marketing: their own matching categories).",
  },
  {
    source: "feature-doc",
    title: "Where to chat with the AI assistant",
    content:
      "Admins and Super Admins can talk to the AI assistant from the floating chat button available on every page, or from the AI Chats page itself if they are a Super Admin (that page now has its own inline chat panel in addition to the audit log of every admin's conversation history). Both send to the exact same assistant and share the same running conversation history per admin.",
  },
];

async function main() {
  const embeddings = await embedTexts(TOPICS.map((t) => t.content));

  for (let i = 0; i < TOPICS.length; i++) {
    const topic = TOPICS[i];
    const del = await supabase.from("ai_knowledge_chunks").delete().eq("title", topic.title);
    if (del.error) throw del.error;
    const ins = await supabase.from("ai_knowledge_chunks").insert({
      source: topic.source,
      title: topic.title,
      content: topic.content,
      embedding: embeddings[i],
    });
    if (ins.error) throw ins.error;
    console.log(`Seeded: [${topic.source}] ${topic.title}`);
  }

  const { count } = await supabase
    .from("ai_knowledge_chunks")
    .select("id", { count: "exact", head: true });
  console.log(`Done. ai_knowledge_chunks now has ${count} total rows.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
