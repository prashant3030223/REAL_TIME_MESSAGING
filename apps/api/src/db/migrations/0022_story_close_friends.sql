CREATE TABLE app_user_close_friends (
  owner_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  friend_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, friend_user_id),
  CONSTRAINT app_user_close_friends_distinct_users CHECK (owner_user_id <> friend_user_id)
);

CREATE INDEX app_user_close_friends_friend_idx
  ON app_user_close_friends (friend_user_id, owner_user_id);
