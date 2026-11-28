ALTER TABLE app_calls
  ADD COLUMN owner_user_id uuid REFERENCES app_users(id) ON DELETE CASCADE,
  ADD COLUMN peer_user_id uuid REFERENCES app_users(id) ON DELETE SET NULL,
  ADD COLUMN conversation_id uuid REFERENCES app_conversations(id) ON DELETE SET NULL,
  ADD COLUMN call_session_id text,
  ADD COLUMN status text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'missed', 'declined'));

UPDATE app_calls
SET status = CASE direction
  WHEN 'missed' THEN 'missed'
  WHEN 'declined' THEN 'declined'
  ELSE status
END,
direction = CASE
  WHEN direction IN ('missed', 'declined') THEN 'incoming'
  ELSE direction
END;

UPDATE app_calls SET owner_user_id = initiator_id;

ALTER TABLE app_calls
  ALTER COLUMN owner_user_id SET NOT NULL;

CREATE INDEX app_calls_owner_created_idx
  ON app_calls (owner_user_id, created_at DESC);

CREATE UNIQUE INDEX app_calls_owner_session_unique
  ON app_calls (owner_user_id, call_session_id)
  WHERE call_session_id IS NOT NULL;
