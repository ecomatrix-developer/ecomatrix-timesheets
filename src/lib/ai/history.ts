import "server-only";
import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { ChatMessage } from "./chat";

// Abeer, 2026-11-30: "increase the context window" — each conversation is
// now its own focused ChatGPT-style thread (see supabase_patch_33)
// instead of one never-ending history per admin, so a much bigger window
// costs far less risk while giving the model a lot more real context to
// work with per conversation.
const MAX_HISTORY_MESSAGES = 120;

export interface ChatConversationSummary {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export async function createConversation(adminUserId: string): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from("ai_chat_conversations")
    .insert({ admin_user_id: adminUserId })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

export async function listConversations(adminUserId: string): Promise<ChatConversationSummary[]> {
  const { data, error } = await supabaseAdmin
    .from("ai_chat_conversations")
    .select("id, title, created_at, updated_at")
    .eq("admin_user_id", adminUserId)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ChatConversationSummary[];
}

/** Ownership check — called before ever reading/writing a conversation a request names by id, so one admin can never read or delete another's chat by guessing/passing its id. */
export async function getConversationOwner(conversationId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("ai_chat_conversations")
    .select("admin_user_id")
    .eq("id", conversationId)
    .maybeSingle();
  if (error) throw error;
  return (data?.admin_user_id as string | undefined) ?? null;
}

/**
 * Abeer, 2026-11-30: "quick and perfect answers" — this used to be
 * `.order("created_at", { ascending: true }).limit(40)`, which silently
 * returns the OLDEST messages forever once a conversation passes that
 * size. Fetch the most recent MAX_HISTORY_MESSAGES, then reverse back to
 * chronological order for the model.
 */
export async function loadChatHistory(conversationId: string): Promise<ChatMessage[]> {
  const { data, error } = await supabaseAdmin
    .from("ai_chat_messages")
    .select("role, content")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(MAX_HISTORY_MESSAGES);
  if (error) throw error;
  return ((data ?? []) as ChatMessage[]).reverse();
}

export async function appendChatMessage(
  conversationId: string,
  adminUserId: string,
  role: "user" | "assistant",
  content: string
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("ai_chat_messages")
    .insert({ conversation_id: conversationId, admin_user_id: adminUserId, role, content });
  if (error) throw error;

  // Title the conversation from its first user message (ChatGPT-style) —
  // only ever set once; later messages never overwrite it.
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (role === "user") {
    const { data: conv } = await supabaseAdmin
      .from("ai_chat_conversations")
      .select("title")
      .eq("id", conversationId)
      .maybeSingle();
    if (conv && !conv.title) {
      updates.title = content.slice(0, 80);
    }
  }
  await supabaseAdmin.from("ai_chat_conversations").update(updates).eq("id", conversationId);

  revalidateTag("ai-chats"); // keeps /ai_chats (Super-Admin audit view) in sync with this new message
}

export async function deleteConversation(conversationId: string): Promise<void> {
  const { error } = await supabaseAdmin.from("ai_chat_conversations").delete().eq("id", conversationId);
  if (error) throw error;
  revalidateTag("ai-chats");
}
