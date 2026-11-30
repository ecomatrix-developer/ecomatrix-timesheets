-- Abeer, 2026-11-30: "always chat with ai assistant will open a new chat
-- and if user want to chat on previous one they have to select that
-- chat, the way chatgpt/claude/gemini works the same way i want this to
-- work" — ai_chat_messages (patch_6) was one single ever-growing thread
-- per admin. This splits it into multiple named conversations per admin,
-- ChatGPT-style: "New Chat" starts a fresh empty thread, previous ones
-- are listed and reopened by selecting them.
--
-- Run this once in the Supabase SQL Editor, same as every other patch
-- file — nothing here is run automatically. Until this runs, the AI
-- assistant (floating widget, the AI Chats page's inline chat, and
-- starting/listing/deleting a conversation) will show a friendly
-- "needs supabase_patch_33 run" message instead of working.

CREATE TABLE IF NOT EXISTS ai_chat_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_conversations_admin
  ON ai_chat_conversations (admin_user_id, updated_at DESC);

ALTER TABLE ai_chat_messages
  ADD COLUMN IF NOT EXISTS conversation_id uuid REFERENCES ai_chat_conversations(id) ON DELETE CASCADE;

-- Backfill: every admin who already has messages under the old
-- one-thread-per-admin model gets exactly one conversation ("Earlier
-- conversation") so none of that history is orphaned or lost.
INSERT INTO ai_chat_conversations (admin_user_id, title, created_at, updated_at)
SELECT admin_user_id, 'Earlier conversation', min(created_at), max(created_at)
FROM ai_chat_messages
WHERE conversation_id IS NULL
GROUP BY admin_user_id;

UPDATE ai_chat_messages m
SET conversation_id = c.id
FROM ai_chat_conversations c
WHERE m.conversation_id IS NULL
  AND c.admin_user_id = m.admin_user_id
  AND c.title = 'Earlier conversation';

-- Only safe to enforce NOT NULL after the backfill above has run — on an
-- empty table (no prior chats yet) this is a no-op and still safe.
ALTER TABLE ai_chat_messages ALTER COLUMN conversation_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_conversation
  ON ai_chat_messages (conversation_id, created_at);

-- Verify afterward:
-- select tablename from pg_tables where tablename = 'ai_chat_conversations';
-- select column_name from information_schema.columns where table_name = 'ai_chat_messages' and column_name = 'conversation_id';
-- select count(*) from ai_chat_messages where conversation_id is null; -- should be 0
