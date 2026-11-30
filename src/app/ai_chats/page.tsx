import { redirect } from "next/navigation";
import { unstable_cache } from "next/cache";
import { getSession, isSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getAllUsers } from "@/lib/data";
import PageTransition from "@/components/PageTransition";
import AiChatsClient, { type AiChatMessage, type AiChatConversation } from "./AiChatsClient";

export const dynamic = "force-dynamic";

// Abeer, 2026-11-23: "add proper caching to these pages ... ai chats ...
// only leave reports, timesheets as without caching." getAllUsers() stays
// UNCACHED (Reports depends on it staying live) — only the RESULT of this
// page's own combination of it with the AI tables is cached. Busted by
// appendChatMessage/deleteConversation (src/lib/ai/history.ts).
//
// Abeer, 2026-11-30: "the way chatgpt/claude/gemini works" — rebuilt from
// one combined thread per admin into one row per actual conversation
// (supabase_patch_33), most recently active first across EVERYONE, not
// grouped by admin first — simpler to scan, and matches selecting a chat
// the same way the live panel above it does.
const getAiChatsDataUncached = async (): Promise<{ conversations: AiChatConversation[] }> => {
  const [users, convResult, msgResult] = await Promise.all([
    getAllUsers(),
    supabaseAdmin
      .from("ai_chat_conversations")
      .select("id, admin_user_id, title, updated_at")
      .order("updated_at", { ascending: false }),
    supabaseAdmin
      .from("ai_chat_messages")
      .select("id, conversation_id, admin_user_id, role, content, created_at")
      .order("created_at", { ascending: true }),
  ]);
  if (convResult.error) throw convResult.error;
  if (msgResult.error) throw msgResult.error;

  const userById = new Map(users.map((u) => [u.id, u]));
  const messagesByConversation = new Map<string, AiChatMessage[]>();
  for (const row of (msgResult.data ?? []) as (AiChatMessage & { conversation_id: string })[]) {
    const list = messagesByConversation.get(row.conversation_id) ?? [];
    list.push(row);
    messagesByConversation.set(row.conversation_id, list);
  }

  const conversations: AiChatConversation[] = (convResult.data ?? []).map((c) => ({
    conversationId: c.id as string,
    adminUserId: c.admin_user_id as string,
    adminName: userById.get(c.admin_user_id as string)?.name ?? "Unknown user",
    title: (c.title as string | null) ?? null,
    updatedAt: c.updated_at as string,
    messages: messagesByConversation.get(c.id as string) ?? [],
  }));

  return { conversations };
};
const getAiChatsData = unstable_cache(getAiChatsDataUncached, ["ai-chats-data"], {
  revalidate: 30,
  tags: ["ai-chats"],
});

/**
 * Abeer, 2026-11-22: "Chats alag se karna h, jaha ai agent ki chats dikhe
 * create a new page only for super admins so that complete AI chats are
 * there" — a standalone, Super-Admin-only audit view of every admin's AI
 * assistant conversations. Previously this history was only ever visible
 * to the admin themselves, inside the chatbot widget.
 */
export default async function AiChatsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isSuperAdminOnly(session)) redirect("/login");

  let conversations: AiChatConversation[] = [];
  try {
    ({ conversations } = await getAiChatsData());
  } catch (err) {
    // supabase_patch_33_ai_chat_conversations.sql not run yet — show an
    // empty audit list rather than a 500; the live chat panel above it
    // already surfaces its own "needs patch_33" message when someone
    // actually tries to send a message.
    const code = (err as { code?: string })?.code;
    if (code !== "PGRST205") throw err;
  }

  return (
    <PageTransition>
      <AiChatsClient conversations={conversations} />
    </PageTransition>
  );
}
