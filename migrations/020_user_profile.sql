ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS user_picture_url text;
