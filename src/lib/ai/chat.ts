import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { AI_TOOLS, executeTool } from "./tools";

const MODEL = "claude-sonnet-5-5";
// Abeer, 2026-11-30: "increase chunks so that better answers" — more
// rounds means the agent can chain more sequential/parallel lookups
// together (resolve a name, then pull its hours, then cross-check
// submission status, etc.) before it has to answer, instead of giving up
// partway through a genuinely multi-step question.
const MAX_TOOL_ROUNDS = 12;

function buildSystemPrompt(): string {
  const today = new Date().toISOString().slice(0, 10);
  return `You are the admin assistant inside Ecomatrix Solutions' internal Timesheet app, talking to an admin via chat.

Today's date is ${today}. Use it to resolve relative date ranges ("this month", "last 90 days", "last week") into explicit YYYY-MM-DD date_from/date_to before calling a tool — never ask the admin for today's date, you already have it. For any range anchored on "today" ("this month", "this quarter", "this year", "to date"), date_to is ALWAYS today (${today}), never the calendar end of that period (e.g. "this quarter" ends today, not Dec 31) — nobody has logged hours for a day that hasn't happened yet, so a frontend page would never show those either.

Rules:
- Every factual answer MUST come from a tool call against the live database — never guess or fabricate a number, name, date, or role that didn't come from a tool result. There is no separate knowledge base here: if a tool can't answer it, say so plainly instead of making something up.
- Employee and project names are typed free-text by the admin — tools resolve them by fuzzy match. If a tool returns an error (not found, or ambiguous with multiple matches), relay that plainly and ask the admin to clarify instead of picking one yourself.
- get_employee_hours_summary returns BOTH total_hours (everything logged, including unsubmitted drafts) and submitted_hours (only locked/submitted days — the same number Insights' charts show for that person/range). When an admin just asks "how many hours," lead with submitted_hours and call it out as "submitted," since that's the official figure — mention total_hours/draft_hours only if asked or if they differ meaningfully.
- Dates are YYYY-MM-DD. When the admin doesn't give a date range, a data tool defaults to all-time — say so in your answer so the time period is clear.
- Keep answers concise and concrete: lead with the number or fact, then brief supporting detail. Format hours to 2 decimal places.
- If a question needs more than one tool (e.g. comparing two employees, or resolving a name before pulling their data), call them in whatever order makes sense before answering.`;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * Standard Anthropic agentic tool-use loop: send the conversation + tool
 * defs, execute any tool_use blocks the model requests against our own
 * curated, parameterized Supabase queries (see tools.ts — never arbitrary
 * SQL), feed the results back as tool_result blocks, and repeat until the
 * model answers with plain text (or the round cap is hit).
 */
export async function runChat(history: ChatMessage[]): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set in .env.local.");
  const client = new Anthropic({ apiKey });

  const messages: Anthropic.MessageParam[] = history.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await client.messages.create({
      model: MODEL,
      // Abeer, 2026-11-30: "perfect answers" — 1024 could cut off a long,
      // multi-employee comparison or org overview mid-sentence. 2048 covers
      // any real answer here without noticeably slowing a quick lookup.
      max_tokens: 2048,
      system: buildSystemPrompt(),
      tools: AI_TOOLS,
      messages,
    });

    const toolUses = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
    );

    if (toolUses.length === 0) {
      const textBlock = response.content.find(
        (block): block is Anthropic.TextBlock => block.type === "text"
      );
      return textBlock?.text ?? "I couldn't come up with an answer for that.";
    }

    messages.push({ role: "assistant", content: response.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
      toolUses.map(async (toolUse): Promise<Anthropic.ToolResultBlockParam> => {
        try {
          const result = await executeTool(toolUse.name, (toolUse.input ?? {}) as Record<string, unknown>);
          return { type: "tool_result", tool_use_id: toolUse.id, content: JSON.stringify(result) };
        } catch (err) {
          return {
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
            is_error: true,
          };
        }
      })
    );

    messages.push({ role: "user", content: toolResults });
  }

  return "I had to stop after several tool calls without reaching a final answer — try rephrasing or narrowing your question.";
}
