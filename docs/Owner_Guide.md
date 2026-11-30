# Eco Matrix Timesheets — Owner's Guide

*A plain-language walkthrough of what the system does, why it was built the way it was, and what every person who logs in can see and do.*

---

## 1. What this system is

This is Eco Matrix's private, internal web application for tracking staff time, managing leave, running production planning, storing employee documents, and generating the paperwork (salary slips, weekly backups, snapshot reports) the business runs on day to day.

At its core it answers one question — **"who worked on what, for how long, and is that logged and approved properly?"** — and then builds everything else (leave, planning, payroll documents, reporting) on top of that single, trustworthy record. Every number that appears anywhere in the system — a daily total, an overtime flag, a project's hours, a leave balance — is calculated fresh from that same underlying record, never typed in twice or kept as a separate figure that could drift out of sync.

The system distinguishes sharply between **a person's own real, logged time** (their Timesheet) and **everything else built around it** (planning estimates, reports, summaries). Nothing outside of the Timesheet itself is ever allowed to quietly change what an employee actually recorded — a rule that comes up again and again below, because it was a deliberate design choice made more than once as new features were added.

---

## 2. Who can log in, and what they can do

Every person has exactly one login. Behind the scenes, two separate settings decide what they can see:

- **Access Level** — `Super Admin`, `Admin`, or a plain `User`. This is the "how much administrative power" dial.
- **User Type** — `Employee`, `Intern`, `Consultant`, `Accountant`, or `Marketing & BD`. This is the "what kind of job do they do" label, and it mainly matters for Consultants and Accountants, who get a noticeably different, smaller set of pages because their day-to-day work is different from a regular employee's.

Put together, here is exactly what each kind of login sees in their navigation menu:

| Page | Super Admin | Admin | Employee / Intern / Marketing & BD | Consultant | Accountant |
|---|---|---|---|---|---|
| Dashboard | ✅ (full org view) | ✅ (full org view) | ✅ (personal view) | ✅ (personal view) | ✅ (custom Accountant view) |
| Production Planning | ✅ | ✅ | — | — | — |
| Timesheet | ✅ | ✅ | ✅ | ✅ | — |
| Projects (create/edit) | ✅ | ✅ | — | — | — |
| Clients | ✅ | — | — | — | — |
| Leave (request & approve) | ✅ (approves everyone's) | ✅ (own requests only) | ✅ (own requests only) | — | — |
| Leaves View (read-only, org-wide) | — (uses full Leave page instead) | — | — | — | ✅ |
| Employees & Roles | ✅ | — | — | — | — |
| Inbox (Contact Us submissions) | ✅ | — | — | — | — |
| Database Stats | ✅ | — | — | — | — |
| Reports | ✅ | — | — | — | — |
| Reopen Timesheets | ✅ | — | — | — | — |
| Insights | ✅ | — | — | — | — |
| Export Timesheet | ✅ | — | — | — | — |
| AI Chats (audit log) | ✅ | — | — | — | — |
| Upload Documents (for any employee) | ✅ | — | — | — | ✅ |
| Salary Slips (generate) | ✅ | — | — | — | ✅ |
| My Documents (own files) | ✅ | ✅ | ✅ | ✅ | — |
| Contact Us | — (hidden for Super Admin) | ✅ | ✅ | ✅ | ✅ |

A few things worth calling out about this table:

- **Admin is a flat tier, not a scoped-down Super Admin.** There is no concept of "this Admin only manages these 5 people" — once someone is an Admin, they can see and plan for the whole organisation, just without the handful of system-management screens (Database Stats, Reopen Timesheets, Reports, Insights, the Inbox, Export, AI audit log) that are kept Super-Admin-only on purpose, because those are either destructive, system-health, or sensitive-audit tools.
- **Accountant is deliberately not given a Timesheet or Leave-request page at all.** Their whole job inside this system is documents, payroll slips, and watching the leave calendar — so that is all their menu contains.
- **Consultants don't request leave inside the system.** Their nav has Dashboard, Timesheet, and My Documents only — leave for consultants is handled outside this tool entirely.
- **A person's own password is their only password.** There is no separate "documents password" anywhere (see §9) — it is always the same password used to log in.
- Nobody can ever see or recover another person's password in plain text. A Super Admin can only **reset** a password to a brand-new one and relay it to that person directly — the old one is never visible to anyone, including the Super Admin, because of how it's stored.

---

## 3. Every page, in plain terms

### Dashboard
The landing page after login, and it looks different depending on who's looking at it:
- **Super Admin / Admin** see an organisation-wide view: a trend of billable vs. non-billable hours over time, which staff are quietly running heavy overtime, who hasn't submitted their timesheet for the days they should have, and the busiest projects by hours logged.
- **Employee / Intern / Marketing & BD / Consultant** see a personal version scoped to just their own month: their own regular vs. overtime hours, their own recent days and whether each is submitted, and which projects they've spent the most time on.
- **Accountant** sees a completely different, HR-style dashboard: total employees, total documents on file, total document folders, and who is on approved leave today.

### Timesheet
Every person's own daily time log — the one page almost everyone uses daily. Full detail on how it works is in §4.

### Production Planning
A separate, forward-looking planning sheet for Admins/Super Admins — a "who's doing what this week, and is anyone free" view, kept intentionally decoupled from each person's real Timesheet so that planning around someone's time never risks corrupting what they actually logged. Full detail in §6.

### Leave
Where people request time off, and where a Super Admin approves or rejects those requests. Full detail in §5.

### Leaves View
A read-only, whole-year, month-by-month leave calendar for the Accountant (and available data-wise to Super Admin too), so payroll can see at a glance who took what leave and when, without touching the approval workflow itself.

### Projects
The master list of every project the company runs — energy-modelling and BIM/AutoCAD work — with status (active, completed, re-work, archived), the client it belongs to, and which kinds of staff are even allowed to log time against it. Admin and Super Admin can create and edit projects here; everyone else only ever sees projects through the dropdown on their own Timesheet.

### Clients
The master list of clients a project can be billed under, managed by Super Admin only. This feeds the client-reference-number part of a project's official Eco Matrix numbering (see §10).

### Employees & Roles
The staff directory, for Super Admin only: create a new login, assign someone's Access Level and User Type, reset a forgotten password, and assign a person's annual leave allocation for a period.

### Inbox (Contact Us submissions)
Every message anyone sends through "Contact Us" — including password-reset requests — lands here in one place for the Super Admin, with the ability to reply and keep a running back-and-forth thread per message.

### Contact Us
A simple way for anyone (except Super Admin, who already owns the Inbox) to send a message or ask a question, which both gets logged and emails every Super Admin immediately.

### Database Stats
A Super-Admin-only technical health page: how many rows are in each table, how much storage the database is using, plus two administrative tools tucked in at the bottom — a button to manually trigger the weekly PDF backup or the owner's snapshot report on demand, and a "Delete Old Entries" tool to permanently bulk-delete a whole month's worth of timesheet entries across every employee (used for genuinely old, no-longer-needed data; there's no undo).

### Reports
Super Admin picks one employee and one month, and sees that person's actual *submitted* timesheet (never an unsubmitted draft — see the inclusion/exclusion note in §4), their submission history, their hours broken down by project, and a PTO/overtime summary — exactly what would be handed to payroll or a client auditor for that person's month.

### Reopen Timesheets
A Super-Admin-only safety valve: once a day is submitted it's normally locked forever, but if someone genuinely needs to go back and fix a mistake in an already-submitted day, this is where a Super Admin can specifically unlock just that one day for just that one person, rather than reopening everything.

### Insights
A Super-Admin-only, deeper analytics view across the whole history of the company's logged hours — the same kind of billable/overtime/top-project analysis as the Dashboard's admin view, but able to look across any custom date range, not just the current period.

### Export Timesheet
Lets Super Admin download the whole organisation's timesheet data for a chosen month as a spreadsheet file, for anything that needs to live outside the system (accounting software, an external audit, etc).

### AI Chats
A Super-Admin-only audit trail of every conversation every Admin/Super Admin has ever had with the built-in AI assistant (see §12) — so nothing asked of the assistant is ever truly private from the top of the organisation.

### Upload Documents / My Documents
The employee document portal — every person's official paperwork, organised into named folders. "Upload Documents" is the Super Admin/Accountant's side (pick any employee, manage their folders and files); "My Documents" is each person's own view of just their own files. Full detail, including the new password gate, in §9.

### Salary Slips
Lets Super Admin or Accountant generate a formatted, official-looking salary slip PDF for any employee for any month, and either file it straight into that employee's own documents (so it shows up for them immediately) or just download it without saving it anywhere.

---

## 4. Timesheets, in depth

### How a day is filled in
Every weekday, each person logs their hours against either a real **project** (grouped into Energy Modelling or BIM & AutoCAD) or one of a fixed set of special categories: Training / Research, Overhead, PTO, PTO Banking, Statutory Holiday, Annual/Earned Leave, Special Vacation, Sick Leave, Special Vacation Banking, and Unpaid Leave.

Hours can only be entered in **15-minute steps** (0.25 of an hour) — nothing finer, and nothing that doesn't land on a quarter-hour.

Every project row that has hours logged against it on a weekday also needs a **comment** before that day can be submitted — a plain note, or (for the two project groups) a structured breakdown across sub-categories like Geometry, HVAC, Simulation & QA/QC, BIM, Content Writing, SEO, and so on. If someone edits the hours directly after already saving a structured breakdown, the system notices the two no longer add up and blocks submission of that day until it's fixed — this exists specifically to stop a quietly-wrong number from ever being "submitted" as if it were accurate.

### Daily totals and overtime
A full workday is counted as **7 hours 45 minutes** (7.75 hours). On a weekday, anything logged beyond that counts as overtime; on a weekend, the entire day's hours count as overtime, since no regular hours are expected then at all. **Special Vacation Banking** (banking a day worked on a holiday/Saturday for use later) is deliberately left out of the "has this day hit the minimum" check — it exists purely as a bookkeeping offset and shouldn't be able to cancel out genuinely-worked hours and wrongly block submission.

### Submitting and locking a day
A weekday can only be submitted once its total (excluding that banking offset) reaches the 7.75-hour minimum; a weekend has no minimum at all. Once a day is submitted it **locks** — nobody, including the employee themselves, can edit it again through the normal Timesheet page. The only way to unlock a submitted day again is the Super-Admin-only Reopen Timesheets tool (§3).

### The "finish last week first" rule
Starting from the week of **9 November 2026** onward, a person cannot begin logging a brand-new week's hours until every weekday of the **immediately preceding** week has been submitted. This deliberately doesn't apply retroactively — any week already under way, or a brand-new employee's very first week (which has no prior week to compare against), is exempt, so nobody got locked out the moment the rule switched on.

### Categories nobody can type into directly
Six of the special categories — Statutory Holiday, Annual/Earned Leave, Sick Leave, Special Vacation, Special Vacation Banking, and Unpaid Leave — can **never** be typed into directly by an employee, on any date, whether or not a leave request already covers it. The only way a number ever lands in one of these rows is a Super Admin approving a matching leave request (see §5), which fills and locks that day automatically. This is enforced both visually (the box simply can't be clicked) and again on the server, so there's no way around it even by someone trying to call the save action directly.

### A current, temporary exception
As a short-term accommodation while everyone catches historical leave records up to date in the system, employees are currently allowed to pick a **past** start/end date on a new leave request (previously the earliest allowed date was always "today"). This is a deliberate, named, temporary switch — the plan is to turn it back off once the backlog of old dates has been entered, restoring the old "today or later only" rule. Nothing about leave *approval* or the automatic timesheet-locking behaviour changes either way — a backfilled day gets locked and filled exactly like any other approved leave day.

---

## 5. Leave management, in depth

### Requesting leave
An employee picks a start and end date, and then — for every individual date inside that range — chooses which leave type applies and whether it's a half-day or a full day. This per-day granularity exists because a multi-day request is rarely uniform (e.g. half a day on the first day, full days after), and the system needed to represent that precisely rather than forcing one leave type onto an entire date range.

### What happens on approval
The moment a Super Admin approves a request, two things happen automatically and immediately: the matching day(s) on that employee's own Timesheet get filled in with the right number of hours (7.75 for a full day, 4 for a half day) under the matching locked category, and — if it was a full day with nothing else expected to be logged — that day is auto-submitted and locked, so the employee doesn't need to separately go and submit a day that was entirely leave.

### Leave balances and the yearly allowance
By default, every employee is assumed to have **13 Annual/Earned Leave days** and **8 Sick Leave days** per year, tracked over a plain calendar year (1 January – 31 December) unless a Super Admin has explicitly assigned that person a different custom period and allowance (from either the Employees & Roles page or the Leave page itself). Up to **5 unused Annual/Earned Leave days** can be carried forward into the next period rather than being lost.

### Running out of leave
If an employee requests Sick or Annual leave beyond what they have left, the system doesn't let the balance go negative — it automatically converts the extra days to **Unpaid Leave** instead, and flags on-screen that this happened, so nobody is surprised by it later.

### Medical certificates
Once an employee has taken (or even just *requested*, before approval) **3 separate single sick days within the same quarter**, the system requires a fresh medical certificate on file before any further sick-leave request can be submitted — and a brand-new sick request immediately makes any previously-uploaded certificate "stale" again, even if it was uploaded for an earlier batch in the same quarter, so a certificate can never be stretched to cover leave it was never actually meant for. Super Admins get an email the moment this threshold is crossed with no valid certificate on file.

### Frequent-leave flagging
An employee with **4 or more separate approved leave requests inside any trailing 30-day window** is flagged in the admin view as taking leave unusually often — a soft signal for a manager to check in, not an automatic block on anything.

### Admin-added leave and Statutory Holidays
A Super Admin can record a leave entry for someone with no formal request behind it at all (e.g. "late coming, 3 days this month") — it's saved as already-approved and clearly labelled "Added by Admin" everywhere it's shown. Separately, a Super Admin can declare a company-wide **Statutory Holiday** for one specific date across any number of chosen employees at once — also pre-approved and auto-synced into everyone's timesheet the same way, and it's the one leave type an employee can never request for themselves.

### Special Vacation Banking
This is the system's way of handling a comp-off: if someone works a holiday or Saturday, that day can be "banked" (recorded as a negative offset so it doesn't also double-count as overtime pay), and then redeemed later as a normal day off under "Special Vacation."

---

## 6. Production Planning, in depth

### The problem it solves
Timesheets tell you what **already happened**. Production Planning exists to answer a forward-looking question instead: *looking at this coming week, who has time free, and what should they be working on?* It's a single grid — one row per project (plus the handful of freely-editable categories), one column per eligible employee — that an Admin or Super Admin can look at and adjust for planning purposes.

### Why editing here never touches a real timesheet
This is the single most important design decision in this feature, so it's worth being very explicit: **everything typed into Production Planning's Edit mode is saved to its own separate place, entirely apart from the real timesheet data an employee's own Timesheet page reads and writes.** When an Admin types a different number into a cell — even one that already has the employee's own real, logged hours in it — that override only changes what Production Planning (and the email it sends, see below) *displays*. It never writes back into, and can never corrupt, what the employee actually logged on their own Timesheet. An employee's real numbers remain exactly as they entered them, completely unaffected, no matter what gets typed over the top of them here. The grid simply prefers the admin's override for display whenever one has been entered, and otherwise falls back to showing the employee's own real, live (not-yet-submitted) numbers.

### What's editable, and what never is
Every **project** row, and 4 of the special categories (Training / Research, Overhead, PTO, PTO Banking) can be freely overridden once Edit mode is switched on. The 6 leave/holiday categories (the same ones described in §4 that an employee can never type into directly) stay permanently read-only here too — they are real, already-approved leave facts synced from the Leave system, not numbers an admin should be planning around or second-guessing.

### Who's excluded, and why
Consultants and Accountants never appear as a column on this grid at all, and their hours are never counted into any row, employee, or org-wide availability total — their work doesn't fit the weekly staff-allocation model this tool is built around. (Two specific named test/admin accounts are also excluded as a one-off housekeeping decision, unrelated to role.)

### Full leave visibility, even once submitted
Everywhere else in the system, the instant a day is submitted it effectively "disappears" from any live/draft-style view. Production Planning makes a deliberate exception for leave: Annual/Earned Leave, Special Vacation, Sick Leave, Special Vacation Banking, Unpaid Leave, and Statutory Holiday all stay visible here even after the day they fall on has been submitted and locked — because knowing someone is on leave is exactly the kind of thing a planner needs to see, submitted or not.

### Per-week delivery estimates (ETA)
Each project row has its own **ETA** column — an estimated delivery date an Admin can set directly in the grid. This is deliberately scoped to **one specific week's plan only**, not a permanent property of the project itself: switch to a different week and that same project's ETA starts blank again, because an estimate made for this week's planning conversation shouldn't silently carry over and mislead a completely different week's conversation later.

### Finalising a plan
Clicking "Finalize Planning" sends a complete snapshot of that week's grid — every row, every employee's hours, each project's total, each project's ETA, and the org-wide availability figure — by email to every eligible employee in the system (the exact same set shown in the grid; Consultants and Accountants are excluded from the email too, for the same reason they're excluded from the grid itself).

---

## 7. Documents

Every employee has their own private space of document **folders** (created by a Super Admin or Accountant, named freely — e.g. "Offer Letter," "ID Proof," "Salary Slips") containing uploaded files. A document is only ever visible to the employee it belongs to, and to a Super Admin or Accountant — **never** to a plain Admin, by deliberate design, since personal paperwork (ID proofs, bank details, salary slips) is considered more sensitive than anything else in the system. Super Admin/Accountant manage everyone's documents from "Upload Documents"; each person sees only their own from "My Documents" — which, as of the latest change, now also requires re-entering a login password before it opens (§9).

---

## 8. Salary Slips

Super Admin or Accountant can generate an official, nicely formatted salary slip PDF for any employee for any month — earnings, deductions, leave summary, and the total payout spelled out in words as well as figures, matching the company's existing slip format exactly. There are two ways to finish: **send** it straight into that employee's own "Salary Slips" documents folder (so it shows up for them immediately in My Documents, nobody else's), or just **download** it directly with nothing saved or filed anywhere at all.

---

## 9. My Documents is now password-protected

As of this update, opening **My Documents** is no longer just "you're logged in, here it is." The moment anyone clicks it, the system shows a lock screen asking them to **re-enter their own login password** before anything about their documents is shown or even sent to their browser — it is checked against the exact same password used to sign in; there is no separate "documents password" to remember.

Once unlocked, that person won't be asked again for a short while if they're actively using the page (so it doesn't nag on every click or page refresh) — but if they step away and come back later, or if they log out, they'll be asked again. This exists as an extra layer of protection specifically for personal paperwork — ID proofs, bank details, salary slips — on top of the normal login, since those documents are considered more sensitive than ordinary timesheet data.

---

## 10. Projects, clients, and the task taxonomy

Every project belongs to a client and carries a system-generated official **Eco Matrix number** (a two-digit year plus a running number, e.g. "26-041") — never typed in by a person — alongside the client's own project reference number if they have one. Put together, a project's full official name reads like `26-041 | SMS 25-200-01 | CCMB` — ECO Matrix number, then client code and the client's own reference, then the project's descriptive name.

Projects are grouped into two types — **Energy Modelling** and **BIM and AutoCAD** — which drives how they're grouped in the Timesheet dropdown and how comments are categorised against them (Energy Modelling splits into things like Geometry, Thermal Template, HVAC, Simulation & QA/QC, Reporting; BIM/AutoCAD and Marketing work split into their own matching categories). Each project also tracks whether it's **billable**, and optionally which kinds of staff (Employee, Intern, Consultant, Accountant, Marketing & BD) are even allowed to select it on their Timesheet at all — left blank, a project is visible to everyone, same as it's always been; an Admin only needs to narrow this down for the handful of projects that genuinely should be restricted.

---

## 11. Notifications and the Contact Us inbox

A small bell icon (visible to Super Admin only) keeps a live count of two things that need attention: unread Contact Us messages, and leave requests still waiting on a decision. Every Contact Us message — and every password-reset request, since those are routed through the exact same inbox — lands in one place with the ability to keep a running two-way conversation thread, not just a single reply.

---

## 12. The built-in AI assistant

Admins and Super Admins have access to a chat widget that can answer real questions about the company's actual data — hours, employees, projects, submission status, leave balances, project status — by looking the real numbers up itself, live, rather than guessing or making anything up. It can also answer general "how does this feature work" questions about the system's own policies. Every conversation anyone has with it is kept and is fully visible to a Super Admin afterward on the dedicated AI Chats audit page (§3) — nothing asked of the assistant is private from the top of the organisation.

---

## 13. Automated reporting that happens in the background

Two things happen without anyone needing to click a button, though either can also be triggered manually from Database Stats (§3):

- **Every Sunday morning**, the system automatically emails a PDF backup of the previous week's timesheet, broken down per employee, to the company's designated backup addresses.
- An **Owner's Snapshot Report** — a comprehensive weekly PDF summary — can be generated and emailed on demand to the configured owner/admin addresses, covering the same week-over-week picture at a glance.

---

## 14. Known limitations and temporary states

- **Leave date backfilling is temporarily open.** Employees can currently pick a past date on a new leave request (see §4) — this is explicitly meant to be switched back off once everyone has caught the system up with their historical leave dates, restoring the normal "today or later only" rule.
- **Database migrations run manually, on purpose.** Whenever a brand-new feature needs a new database table or column, the system is built to detect that it's missing and show a friendly "this needs to be set up first" message rather than crashing — but someone still has to actually run that one-time setup step before the feature works. If any page or button ever shows a message like that, it means that one setup step hasn't been done yet, not that anything is broken.
- **"Admin" vs. "Super Admin" is still mid-rollout for a handful of older accounts.** Every account created going forward gets an explicit Access Level and User Type assigned directly. A small number of original accounts that predate this role system fall back to a simpler "Admin or Employee" distinction until someone explicitly assigns them a proper Access Level/User Type from Employees & Roles — at which point they immediately get the full, correct set of pages described in §2.
