"use server";

import { requireAdmin } from "@/lib/session";
import { runChat, type ChatMessage } from "@/lib/ai/chat";
import {
  loadChatHistory,
  appendChatMessage,
  createConversation,
  listConversations,
  getConversationOwner,
  deleteConversation,
  type ChatConversationSummary,
} from "@/lib/ai/history";

const PATCH_NEEDED_MESSAGE = "This needs supabase_patch_33_ai_chat_conversations.sql run first.";

function isMissingTable(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "PGRST205";
}

async function requireOwnConversation(conversationId: string, userId: string): Promise<void> {
  const ownerId = await getConversationOwner(conversationId);
  if (ownerId !== userId) {
    throw new Error("That conversation doesn't belong to you.");
  }
}

export interface SendChatMessageResult {
  success: boolean;
  error?: string;
  messages?: ChatMessage[];
}

/**
 * Abeer, 2026-11-30: "always chat with ai assistant will open a new chat
 * and if user want to chat on previous one they have to select that
 * chat, the way chatgpt/claude/gemini works" — a conversation is only
 * ever created once the admin actually sends a first message (see the
 * widget/inline-chat client code), not eagerly on open, same as those
 * apps never show an empty chat in your history list until you've
 * actually said something in it.
 */
export async function createConversationAction(): Promise<{ success: boolean; conversationId?: string; error?: string }> {
  try {
    const session = await requireAdmin();
    const conversationId = await createConversation(session.userId);
    return { success: true, conversationId };
  } catch (err) {
    if (isMissingTable(err)) return { success: false, error: PATCH_NEEDED_MESSAGE };
    return { success: false, error: err instanceof Error ? err.message : "Could not start a new chat." };
  }
}

export async function listConversationsAction(): Promise<ChatConversationSummary[]> {
  const session = await requireAdmin();
  try {
    return await listConversations(session.userId);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

/** Admin-only chat: loads THIS conversation's history, runs the tool-use loop, persists both turns. */
export async function sendChatMessageAction(conversationId: string, message: string): Promise<SendChatMessageResult> {
  const trimmed = message.trim();
  if (!trimmed) return { success: false, error: "Message is empty." };

  try {
    const session = await requireAdmin();
    await requireOwnConversation(conversationId, session.userId);
    const history = await loadChatHistory(conversationId);
    const nextHistory: ChatMessage[] = [...history, { role: "user", content: trimmed }];

    const reply = await runChat(nextHistory);

    await appendChatMessage(conversationId, session.userId, "user", trimmed);
    await appendChatMessage(conversationId, session.userId, "assistant", reply);

    return { success: true, messages: [...nextHistory, { role: "assistant", content: reply }] };
  } catch (err) {
    if (isMissingTable(err)) return { success: false, error: PATCH_NEEDED_MESSAGE };
    return { success: false, error: err instanceof Error ? err.message : "The assistant couldn't answer that." };
  }
}

export async function getChatHistoryAction(conversationId: string): Promise<ChatMessage[]> {
  const session = await requireAdmin();
  try {
    await requireOwnConversation(conversationId, session.userId);
    return await loadChatHistory(conversationId);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

export async function deleteConversationAction(conversationId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const session = await requireAdmin();
    await requireOwnConversation(conversationId, session.userId);
    await deleteConversation(conversationId);
    return { success: true };
  } catch (err) {
    if (isMissingTable(err)) return { success: false, error: PATCH_NEEDED_MESSAGE };
    return { success: false, error: err instanceof Error ? err.message : "Could not delete that chat." };
  }
}
