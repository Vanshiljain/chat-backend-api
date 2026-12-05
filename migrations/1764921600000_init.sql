-- Up Migration

CREATE TABLE users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username    VARCHAR(50) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_username_format CHECK (username ~ '^[a-zA-Z0-9_.-]{3,50}$')
);

CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));

CREATE TYPE chat_type AS ENUM ('direct', 'group');

CREATE TABLE chats (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type              chat_type NOT NULL,
  name              VARCHAR(100),
  created_by        UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  -- For direct chats the two participants are stored in canonical (sorted) order,
  -- so a unique index over the pair makes a duplicate 1:1 chat impossible.
  direct_user_low   UUID REFERENCES users (id) ON DELETE CASCADE,
  direct_user_high  UUID REFERENCES users (id) ON DELETE CASCADE,
  last_message_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chats_shape CHECK (
    (type = 'direct'
      AND name IS NULL
      AND direct_user_low IS NOT NULL
      AND direct_user_high IS NOT NULL
      AND direct_user_low < direct_user_high)
    OR
    (type = 'group'
      AND name IS NOT NULL
      AND length(btrim(name)) > 0
      AND direct_user_low IS NULL
      AND direct_user_high IS NULL)
  )
);

CREATE UNIQUE INDEX chats_direct_pair_key
  ON chats (direct_user_low, direct_user_high)
  WHERE type = 'direct';

CREATE TYPE chat_member_role AS ENUM ('admin', 'member');

CREATE TABLE chat_members (
  chat_id    UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       chat_member_role NOT NULL DEFAULT 'member',
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX chat_members_user_id_idx ON chat_members (user_id, chat_id);

-- Down Migration

DROP TABLE chat_members;
DROP TYPE chat_member_role;
DROP TABLE chats;
DROP TYPE chat_type;
DROP TABLE users;
