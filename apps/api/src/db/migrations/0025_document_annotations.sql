CREATE TABLE app_document_annotations (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES app_conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES app_messages(id) ON DELETE CASCADE,
  attachment_id uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number > 0),
  kind text NOT NULL CHECK (kind IN ('comment', 'highlight')),
  x double precision NOT NULL CHECK (x >= 0 AND x <= 1),
  y double precision NOT NULL CHECK (y >= 0 AND y <= 1),
  width double precision NOT NULL CHECK (width >= 0 AND width <= 1),
  height double precision NOT NULL CHECK (height >= 0 AND height <= 1),
  text text NOT NULL DEFAULT '',
  color text NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  created_by uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (x + width <= 1.000001),
  CHECK (y + height <= 1.000001)
);

CREATE INDEX app_document_annotations_attachment_idx
  ON app_document_annotations (conversation_id, attachment_id, page_number, created_at);
