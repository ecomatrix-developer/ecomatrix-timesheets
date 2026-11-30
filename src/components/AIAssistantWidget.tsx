"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { AnimatePresence, motion } from "framer-motion";
import ReactMarkdown from "react-markdown";
import { FaRobot, FaTimes, FaPaperPlane, FaTrash, FaPlus, FaHistory, FaComment } from "react-icons/fa";
import {
  sendChatMessageAction,
  getChatHistoryAction,
  createConversationAction,
  listConversationsAction,
  deleteConversationAction,
} from "@/app/(actions)/aiAssistantActions";
import type { ChatMessage } from "@/lib/ai/chat";
import type { ChatConversationSummary } from "@/lib/ai/history";
import { toast } from "@/lib/toast";
import { MARKDOWN_COMPONENTS } from "@/components/markdownComponents";

const EXAMPLE_PROMPTS = [
  "How many hours has Durga logged this month?",
  "Give me an overview of the company this quarter.",
  "Which weekdays is Kaustubh missing a submitted timesheet this week?",
  "Who are all the accountants and admins in the system?",
];

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

/**
 * Abeer, 2026-11-30: "always chat with ai assistant will open a new chat
 * and if user want to chat on previous one they have to select that
 * chat, the way chatgpt/claude/gemini works the same way i want this to
 * work" — rebuilt from one single ever-growing thread per admin into
 * real, selectable conversations (see supabase_patch_33 +
 * aiAssistantActions.ts). Opening the widget resumes your most recent
 * conversation (same as those apps reopening to your last chat); "+"
 * starts a genuinely new, empty one (not created in the database until
 * you actually send a first message — an empty chat never shows up in
 * your history); the history icon lists every past conversation to
 * reopen; the trash icon deletes the one you're currently viewing.
 */
export default function AIAssistantWidget() {
  const [open, setOpen] = useState(false);
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [pending, startTransition] = useTransition();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || loadedOnce) return;
    setLoadedOnce(true);
    listConversationsAction()
      .then(async (convs) => {
        setConversations(convs);
        if (convs.length > 0) {
          const latest = convs[0];
          setConversationId(latest.id);
          setMessages(await getChatHistoryAction(latest.id));
        }
      })
      .catch(() => toast.error("Couldn't load chat history."));
  }, [open, loadedOnce]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pending]);

  function send() {
    const text = input.trim();
    if (!text || pending) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: text }]);
    startTransition(async () => {
      let convId = conversationId;
      if (!convId) {
        const created = await createConversationAction();
        if (!created.success || !created.conversationId) {
          toast.error(created.error ?? "Could not start a new chat.");
          setMessages((prev) => prev.slice(0, -1));
          setInput(text);
          return;
        }
        convId = created.conversationId;
        setConversationId(convId);
      }

      const result = await sendChatMessageAction(convId, text);
      if (result.success && result.messages) {
        setMessages(result.messages);
        setConversations((prev) => {
          const existing = prev.find((c) => c.id === convId);
          const now = new Date().toISOString();
          if (existing) {
            return [{ ...existing, title: existing.title ?? text.slice(0, 80), updated_at: now }, ...prev.filter((c) => c.id !== convId)];
          }
          return [{ id: convId as string, title: text.slice(0, 80), created_at: now, updated_at: now }, ...prev];
        });
      } else {
        toast.error(result.error ?? "The assistant couldn't answer that.");
        setMessages((prev) => prev.slice(0, -1));
        setInput(text);
      }
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function startNewChat() {
    setConversationId(null);
    setMessages([]);
    setShowHistory(false);
  }

  function openConversation(id: string) {
    setShowHistory(false);
    setConversationId(id);
    startTransition(async () => {
      setMessages(await getChatHistoryAction(id));
    });
  }

  function handleDelete() {
    if (!conversationId) {
      startNewChat();
      return;
    }
    const idToDelete = conversationId;
    startTransition(async () => {
      const result = await deleteConversationAction(idToDelete);
      if (result.success) {
        setConversations((prev) => prev.filter((c) => c.id !== idToDelete));
        startNewChat();
      } else {
        toast.error(result.error ?? "Could not delete this chat.");
      }
    });
  }

  return (
    <>
      <motion.button
        type="button"
        onClick={() => setOpen((o) => !o)}
        whileTap={{ scale: 0.92 }}
        aria-label={open ? "Close AI Assistant" : "Open AI Assistant"}
        className="fixed bottom-5 right-5 z-[200] flex h-14 w-14 items-center justify-center rounded-full text-white shadow-xl"
        style={{ background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)" }}
      >
        {open ? <FaTimes className="h-5 w-5" /> : <FaRobot className="h-6 w-6" />}
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            className="fixed bottom-24 right-5 z-[199] flex w-[min(380px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl glass-strong"
            style={{ height: "min(70vh, 600px)" }}
          >
            <div
              className="relative flex shrink-0 items-center justify-between gap-2 px-4 py-3 text-white"
              style={{ background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)" }}
            >
              <div className="flex items-center gap-2">
                <FaRobot className="h-4 w-4" />
                <h3 className="text-sm font-semibold">AI Assistant</h3>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={startNewChat}
                  title="New chat"
                  className="rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
                >
                  <FaPlus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowHistory((v) => !v)}
                  title="Previous chats"
                  className={`rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white ${showHistory ? "bg-white/15 text-white" : ""}`}
                >
                  <FaHistory className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  title="Delete this chat"
                  className="rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
                >
                  <FaTrash className="h-3 w-3" />
                </button>
              </div>

              {showHistory && (
                <div className="absolute right-2 top-[calc(100%+6px)] z-10 max-h-64 w-64 overflow-y-auto rounded-xl border border-[color:var(--glass-border)] bg-[var(--background)] p-1.5 text-foreground shadow-xl scrollbar-y-thin">
                  {conversations.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted">No previous chats yet.</p>
                  ) : (
                    conversations.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => openConversation(c.id)}
                        className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-accent/10 ${
                          c.id === conversationId ? "bg-accent/10 font-medium" : ""
                        }`}
                      >
                        <FaComment className="h-2.5 w-2.5 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">{c.title || "New chat"}</span>
                        <span className="shrink-0 text-[10px] text-muted">{relativeTime(c.updated_at)}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto scrollbar-thin bg-[var(--glass-bg-inset)] p-3">
              {messages.length === 0 && (
                <div className="space-y-2">
                  <p className="text-xs text-muted px-1">
                    Ask about hours, projects, employees, submissions, roles, or how a feature works. Try:
                  </p>
                  {EXAMPLE_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => setInput(prompt)}
                      className="block w-full rounded-lg border border-[color:var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 py-2 text-left text-xs text-muted transition-colors hover:border-accent/40 hover:bg-accent/5"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
              {messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed ${
                      m.role === "user"
                        ? "whitespace-pre-wrap rounded-br-sm bg-accent text-white"
                        : "rounded-bl-sm border border-[color:var(--glass-border)] bg-[var(--glass-bg-inset)] text-foreground"
                    }`}
                  >
                    {m.role === "user" ? (
                      m.content
                    ) : (
                      <ReactMarkdown components={MARKDOWN_COMPONENTS}>{m.content}</ReactMarkdown>
                    )}
                  </div>
                </div>
              ))}
              {pending && (
                <div className="flex justify-start">
                  <div className="flex items-center gap-1 rounded-2xl rounded-bl-sm border border-[color:var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 py-2.5">
                    {[0, 1, 2].map((i) => (
                      <motion.span
                        key={i}
                        className="h-1.5 w-1.5 rounded-full bg-[var(--muted)]"
                        animate={{ opacity: [0.3, 1, 0.3] }}
                        transition={{ duration: 1, repeat: Infinity, delay: i * 0.15 }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-end gap-2 border-t border-[color:var(--glass-border)] p-2.5">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask anything about your timesheet data…"
                rows={1}
                className="glass-input max-h-24 min-h-[2.25rem] flex-1 resize-none px-3 py-2 text-xs"
              />
              <button
                type="button"
                onClick={send}
                disabled={pending || !input.trim()}
                className="btn-primary flex h-9 w-9 shrink-0 items-center justify-center p-0 disabled:opacity-50"
                aria-label="Send"
              >
                <FaPaperPlane className="h-3 w-3" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
