ALTER TABLE app_push_subscriptions
  ADD COLUMN IF NOT EXISTS user_agent text;
