ALTER TABLE app_conversation_members
  ADD COLUMN IF NOT EXISTS nickname text;
