CREATE TABLE app_stories (
  id uuid PRIMARY KEY,
  owner_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);

CREATE INDEX app_stories_active_owner_idx
  ON app_stories (owner_user_id, expires_at, created_at);

CREATE INDEX app_stories_expiry_idx
  ON app_stories (expires_at);

CREATE TABLE app_story_views (
  story_id uuid NOT NULL REFERENCES app_stories(id) ON DELETE CASCADE,
  viewer_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_id, viewer_user_id)
);
