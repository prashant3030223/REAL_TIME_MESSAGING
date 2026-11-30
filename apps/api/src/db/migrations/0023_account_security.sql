ALTER TABLE app_users
  ADD COLUMN IF NOT EXISTS app_pin_hash text,
  ADD COLUMN IF NOT EXISTS app_pin_failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS app_pin_locked_until timestamptz;

ALTER TABLE app_sessions
  ADD COLUMN IF NOT EXISTS app_pin_verified_until timestamptz;

CREATE TABLE IF NOT EXISTS app_account_deletion_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  otp_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS app_account_deletion_otps_user_idx
  ON app_account_deletion_otps (user_id, created_at DESC);
