ALTER TABLE app_users
  ADD COLUMN IF NOT EXISTS avatar_config jsonb;
