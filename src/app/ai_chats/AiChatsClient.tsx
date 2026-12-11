"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import ReactMarkdown from "react-markdown";
import { FaRobot, FaChevronDown, FaCommentDots, FaUser } from "react-icons/fa";
import { MARKDOWN_COMPONENTS } from "@/components/markdownComponents";
import AiChatsLiveChat from "./AiChatsLiveChat";
import Pagination from "@/components/Pagination";
import { PAGE_SIZE } from "@/lib/constants";

export interface AiChatMessage {
  id: string;
  admin_user_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

// Abeer, 2026-11-30: "the way chatgpt/claude/gemini works" — one row per
// actual conversation now (supabase_patch_33), not one combined thread
// per admin.
export interface AiChatConversation {
  conversationId: string;
  adminUserId: string;
  adminName: string;
  title: string | null;
  updatedAt: string;
  messages: AiChatMessage[];
}

// Fixed "en-US" locale, not the runtime's default — avoids a hydration
// mismatch between the server's and browser's default locale (same
// convention as every other report/timestamp in the app).
function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
}

// The one-line preview shouldn't show raw markdown syntax (**bold**,
// bullet dashes, headings) — strip the common markers and collapse to a
// single line; the full transcript below still renders it properly via
// ReactMarkdown.
function stripMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/\n+/g, " ")
    .replace(/[*_`]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export default function AiChatsClient({ conversations }: { conversations: AiChatConversation[] }) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  // Abeer, 2026-12-01: "add pagination wherever required throughout the
  // tool" — this list grows with every AI conversation ever started,
  // org-wide, and was always rendered in full.
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(conversations.length / PAGE_SIZE));
  const pageConversations = conversations.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderPreviewLine(messages: AiChatMessage[]) {
    const last = messages[messages.length - 1];
    if (!last) return <span className="italic">No messages yet.</span>;
    const who = last.role === "user" ? "They asked" : "AI replied";
    return (
      <>
        <span className="font-medium text-foreground">{who}:</span> {stripMarkdown(last.content)}
      </>
    );
  }

  return (
    <div className="w-full">
      <h1 className="text-2xl font-semibold mb-1 flex items-center gap-2">
        <FaRobot className="text-accent" /> AI Chats
      </h1>
      <p className="text-sm text-muted mb-4 max-w-2xl">
        Chat with the assistant directly below, and browse every admin&apos;s past
        conversations further down — a Super-Admin-only audit view. Click one to open its
        full transcript.
      </p>

      <AiChatsLiveChat />

      <h2 className="text-sm font-semibold text-muted uppercase tracking-wide mb-3">
        All conversations
      </h2>
      <div className="flex flex-col gap-3">
        {conversations.length === 0 && (
          <div className="glass p-10 text-center text-muted">
            <FaRobot className="mx-auto mb-3 h-8 w-8 text-gray-300" />
            No AI conversations yet.
          </div>
        )}
        <AnimatePresence initial={false}>
          {pageConversations.map((conv) => {
            const expanded = expandedIds.has(conv.conversationId);
            return (
              <motion.div
                key={conv.conversationId}
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <h3 className="text-sm font-semibold truncate">{conv.title || "New chat"}</h3>
                      <span className="text-[10px] text-muted shrink-0">{conv.adminName}</span>
                      <span className="text-[10px] text-muted shrink-0">
                        {conv.messages.length} message{conv.messages.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <p className="text-xs text-muted mb-2">Last active {formatDateTime(conv.updatedAt)}</p>

                    <button
                      type="button"
                      onClick={() => toggleExpand(conv.conversationId)}
                      className="w-full min-w-0 flex items-center gap-2 text-left"
                    >
                      <FaCommentDots className="h-3 w-3 shrink-0 text-accent" />
                      {/* A plain <span> can't be truncated by CSS (overflow
                          doesn't apply to inline boxes) — this has to be a
                          block-level, width-constrained flex child for
                          `truncate` to actually clip a long AI reply
                          instead of overflowing the whole page sideways. */}
                      <div className="min-w-0 flex-1 truncate text-xs text-muted">
                        {renderPreviewLine(conv.messages)}
                      </div>
                      <FaChevronDown
                        className={`h-3 w-3 shrink-0 text-muted transition-transform ${
                          expanded ? "rotate-180" : ""
                        }`}
                      />
                    </button>

                    {expanded && (
                      <div className="mt-3 flex flex-col gap-2">
                        {conv.messages.map((m) => {
                          const isUser = m.role === "user";
                          return (
                            <div
                              key={m.id}
                              className={`rounded-lg px-3 py-2 max-w-[90%] ${
                                isUser
                                  ? "bg-accent/10 border border-accent/20 ml-auto"
                                  : "bg-gray-50 border border-gray-200"
                              }`}
                            >
                              <p
                                className={`text-[10px] font-semibold uppercase tracking-wide mb-0.5 flex items-center gap-1 ${
                                  isUser ? "text-accent justify-end" : "text-gray-500"
                                }`}
                              >
                                {isUser ? (
                                  <>
                                    {conv.adminName} · {formatDateTime(m.created_at)}
                                    <FaUser className="h-2.5 w-2.5" />
                                  </>
                                ) : (
                                  <>
                                    <FaRobot className="h-2.5 w-2.5" />
                                    AI · {formatDateTime(m.created_at)}
                                  </>
                                )}
                              </p>
                              <div className="text-sm text-gray-700 break-words">
                                <ReactMarkdown components={MARKDOWN_COMPONENTS}>{m.content}</ReactMarkdown>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      <Pagination
        page={page}
        totalPages={totalPages}
        totalItems={conversations.length}
        pageSize={PAGE_SIZE}
        onPageChange={setPage}
      />
    </div>
  );
}
