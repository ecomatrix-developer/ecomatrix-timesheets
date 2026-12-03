-- Makes email a unique key for login, now that login accepts either
-- username or email. Case-insensitive, since getUserByEmail/login already
-- match case-insensitively — a plain UNIQUE(email) wouldn't catch
-- "Name@x.com" vs "name@x.com" as duplicates.
--
-- NULL emails are unaffected: Postgres treats every NULL as distinct, so
-- any number of users can still have no email set.
--
-- If this fails with a "duplicate key" error, two existing users already
-- share an email — fix that in Employees & Roles first, then re-run this.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
  ON users (lower(email))
  WHERE email IS NOT NULL;
