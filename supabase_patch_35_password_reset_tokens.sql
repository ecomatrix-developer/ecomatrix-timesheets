-- Abeer, 2026-12-02: "i need to make the complete reset password page so
-- that users will get an email and they can reset their password as well"
--
-- Turns the old admin-notify-only "Forgot Password?" flow into a real
-- self-service reset: user requests a reset -> gets an email with a unique
-- link -> opens it -> sets a new password themselves, no admin involved.
--
-- Only the SHA-256 hash of the token is ever stored, never the raw token
-- (that only ever exists in the emailed link) -- so a DB read alone can
-- never yield a usable reset link. Tokens expire after 1 hour and are
-- single-use (used_at is set the moment they're redeemed).

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user ON password_reset_tokens (user_id);
