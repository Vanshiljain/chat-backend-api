# Chat Backend

A chat backend built with Node.js and TypeScript (strict mode). It supports 1:1 chats, group chats, message sending with strict ordering, read receipts, last-seen tracking, and message edit/delete.

- **PostgreSQL** stores users, chats and chat membership. It enforces the relational rules, such as one direct chat per pair of users.
- **Firebase Firestore** stores messages, read receipts and last-seen pointers. This is the high-volume, append-heavy data.

## Contents

- [Architecture](#architecture)
- [Data model](#data-model)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Database configuration](#database-configuration)
- [Firebase configuration](#firebase-configuration)
- [API reference](#api-reference)
- [Testing](#testing)
- [Project structure](#project-structure)

## Architecture

```
HTTP (Express 5)
  └─ routes        request validation (zod), status codes, response shape
      └─ services  business rules: membership, permissions, chat lifecycle
          ├─ ChatsRepository / UsersRepository  ──► PostgreSQL (pg)
          └─ MessagesRepository                 ──► Firestore (firebase-admin)
```

Design decisions:

| Concern             | Approach                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Duplicate 1:1 chats | Each direct chat stores its two members in canonical order (`direct_user_low < direct_user_high`, enforced by a `CHECK`). A **partial unique index** on that pair covers `type = 'direct'`. Creation runs `INSERT … ON CONFLICT DO NOTHING` and then reads the existing row, so concurrent requests for the same pair (in either order) always get one chat. |
| Message ordering    | `createdAt` is a Firestore **server timestamp**, so client clocks are never trusted. Queries order by `(createdAt, documentId)`, so messages with identical timestamps still have a stable order.                                                                                                                                                            |
| Pagination          | `GET /messages` returns the newest `limit` messages in chronological order, plus a `nextCursor` (the oldest message ID in the page). Pass it back as `before` to load older messages.                                                                                                                                                                        |
| Read receipts       | Stored on the message as `readBy.{userId} = timestamp`. They're written in a transaction and are idempotent: the first read time is kept. Senders can't mark their own messages as read.                                                                                                                                                                     |
| Last seen           | One document per user per chat, updated in a transaction. It **only moves forward**: pointing it at an older message is a no-op, reported as `meta.updated: false`.                                                                                                                                                                                          |
| Authorization       | Senders, readers and editors must be members of the chat (checked in PostgreSQL). Only a group's admins can manage it. Only the sender can edit or delete a message.                                                                                                                                                                                         |
| Edit/delete         | Edits set `editedAt`. Deletes are soft: the text is wiped and `deletedAt` is set. The document stays as a tombstone, so ordering, cursors and last-seen pointers stay valid.                                                                                                                                                                                 |
| Chat list ordering  | After a message is stored, `chats.last_message_at` is updated so that `GET /user/:userId/chats` lists the most recently active chats first. The message is already durable in Firestore at that point, so a failure here is logged and doesn't fail the request.                                                                                             |
| Firestore access    | `firestore.rules` denies all direct client access. Only this backend, through the Admin SDK, reads and writes data.                                                                                                                                                                                                                                          |

> Authentication is out of scope for this assignment. User IDs are taken from the request body, as the specification defines. In production they would come from a verified auth token, such as a Firebase ID token, instead.

## Data model

### PostgreSQL

Migrations live in [`migrations/`](migrations) and are run with `node-pg-migrate`.

```
users
  id          uuid PK (gen_random_uuid())
  username    varchar(50), unique (case-insensitive), CHECK format
  created_at  timestamptz

chats
  id                 uuid PK
  type               chat_type ('direct' | 'group')
  name               varchar(100)  -- required for groups, NULL for direct chats
  created_by         uuid FK → users
  direct_user_low    uuid FK → users  -- direct chats only
  direct_user_high   uuid FK → users  -- direct chats only
  last_message_at    timestamptz
  created_at, updated_at
  CHECK chats_shape                   -- valid combination of columns per chat type
  UNIQUE (direct_user_low, direct_user_high) WHERE type = 'direct'

chat_members
  chat_id    uuid FK → chats ON DELETE CASCADE
  user_id    uuid FK → users ON DELETE CASCADE
  role       chat_member_role ('admin' | 'member')
  joined_at  timestamptz
  PK (chat_id, user_id), INDEX (user_id, chat_id)
```

### Firestore

```
chats/{chatId}/messages/{messageId}
  senderId:  string
  text:      string | null           (null once deleted)
  createdAt: Timestamp               (server timestamp)
  editedAt:  Timestamp | null
  deletedAt: Timestamp | null
  readBy:    { [userId]: Timestamp } (read receipts)

chats/{chatId}/lastSeen/{userId}
  messageId:        string
  messageCreatedAt: Timestamp
  updatedAt:        Timestamp
```

The message query `orderBy(createdAt desc, __name__ desc)` uses Firestore's automatic single-field index, so no composite index is needed.

## Getting started

### Prerequisites

- Node.js **20.11+** (developed on Node 24)
- PostgreSQL **13+**, run locally or through `docker compose up -d`
- Java **11+**, needed only for the Firestore emulator

### Setup

```bash
git clone https://github.com/Vanshiljain/chat-backend.git
cd chat-backend
npm install
cp .env.example .env              # adjust DATABASE_URL if needed

docker compose up -d              # optional: PostgreSQL 17 with the `chat` and `chat_test` databases
npm run migrate up                # create the schema

npm run emulators                 # terminal 1: Firestore emulator on 127.0.0.1:8080
npm run dev                       # terminal 2: API on http://localhost:3000
```

For a production build:

```bash
npm run build
npm start
```

### Scripts

| Script                                        | Description                                                         |
| --------------------------------------------- | ------------------------------------------------------------------- |
| `npm run dev`                                 | Start the API with hot reload (tsx)                                 |
| `npm run build` / `npm start`                 | Compile to `dist/` and run the compiled server                      |
| `npm run migrate up` / `down`                 | Apply or roll back migrations against `DATABASE_URL`                |
| `npm run emulators`                           | Start the Firestore emulator                                        |
| `npm test`                                    | Run the integration tests (needs PostgreSQL and a running emulator) |
| `npm run test:emulated`                       | Start the emulator, run the tests, then stop it                     |
| `npm run typecheck` / `lint` / `format:check` | Static checks                                                       |

## Environment variables

See [`.env.example`](.env.example). Variables are validated at startup, and the process exits with a clear message if any are invalid.

| Variable                         | Required | Default                                                 | Description                                                                                |
| -------------------------------- | -------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `PORT`                           | no       | `3000`                                                  | HTTP port                                                                                  |
| `NODE_ENV`                       | no       | `development`                                           | `development`, `test` or `production`                                                      |
| `LOG_LEVEL`                      | no       | `info`                                                  | pino log level (`silent` to disable)                                                       |
| `DATABASE_URL`                   | **yes**  | –                                                       | PostgreSQL connection string                                                               |
| `DATABASE_POOL_MAX`              | no       | `10`                                                    | Maximum number of pooled connections                                                       |
| `FIREBASE_PROJECT_ID`            | **yes**  | –                                                       | Firebase project ID. A `demo-` prefixed ID works with the emulator without a real project. |
| `FIRESTORE_EMULATOR_HOST`        | no       | –                                                       | e.g. `127.0.0.1:8080`. When set, all Firestore traffic goes to the emulator.               |
| `GOOGLE_APPLICATION_CREDENTIALS` | no       | –                                                       | Path to a service-account JSON key, for a real Firestore project                           |
| `TEST_DATABASE_URL`              | no       | `postgres://postgres:postgres@localhost:5432/chat_test` | Database used by the test suite                                                            |

## Database configuration

1. Create a database, e.g. `createdb chat`, or use `docker compose up -d`.
2. Point `DATABASE_URL` at it.
3. Run `npm run migrate up`. To roll back, run `npm run migrate down`.
4. To add a migration, run `npm run migrate:create -- <name>`. SQL migration files use `-- Up Migration` / `-- Down Migration` sections.

## Firebase configuration

**Local emulator (default).** Run `npm run emulators`. This uses the `firebase-tools` dev dependency and needs Java 11+. Keep `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` and a `demo-*` project ID in `.env`. No credentials are needed.

**Real Firestore project:**

1. In the Firebase console, create a project and enable **Cloud Firestore** (Native mode).
2. Under _Project settings → Service accounts_, generate a private key. Store the JSON file outside version control. `.gitignore` already excludes `*service-account*.json`.
3. In `.env`, set `FIREBASE_PROJECT_ID=<your-project-id>` and `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json`, and **remove** `FIRESTORE_EMULATOR_HOST`.
4. Optional: deploy the deny-all client rules with `npx firebase deploy --only firestore:rules --project <your-project-id>`.

On Google Cloud runtimes (Cloud Run, GKE, etc.), leave `GOOGLE_APPLICATION_CREDENTIALS` unset to use the runtime's service account.

## API reference

Base URL: `http://localhost:3000`. All request and response bodies are JSON.

**Response envelope**

```jsonc
// success
{ "data": { ... }, "meta": { ... } }   // meta only where relevant

// error
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
             "details": [{ "path": "body.userAId", "message": "Must be a valid UUID" }] } }
```

| HTTP | `error.code`        | When                                                                                       |
| ---- | ------------------- | ------------------------------------------------------------------------------------------ |
| 400  | `VALIDATION_ERROR`  | Invalid body, params or query; malformed JSON; rule violations (e.g. a chat with yourself) |
| 403  | `FORBIDDEN`         | User isn't a member of the chat, isn't a group admin, or isn't the message sender          |
| 404  | `NOT_FOUND`         | Unknown user, chat, message or route                                                       |
| 409  | `CONFLICT`          | Username taken; editing a deleted message                                                  |
| 413  | `PAYLOAD_TOO_LARGE` | Body larger than 100 kB                                                                    |
| 500  | `INTERNAL_ERROR`    | Unexpected failure (details are logged, not returned)                                      |

### Users

These are helper endpoints: chats reference users that must exist in PostgreSQL.

| Method | Path            | Body                      | Success    |
| ------ | --------------- | ------------------------- | ---------- |
| `POST` | `/users`        | `{ "username": "alice" }` | `201` user |
| `GET`  | `/user/:userId` | –                         | `200` user |

```json
{
  "data": {
    "id": "93c1ab75-6080-43bc-8621-a5119ea2780b",
    "username": "alice",
    "createdAt": "2026-12-05T07:51:48.000Z"
  }
}
```

### 1. Create or get a chat — `POST /chat/create`

```json
{ "userAId": "<uuid>", "userBId": "<uuid>" }
```

Returns `201` when the chat is created, or `200` when one already exists for the pair (in either order).

```json
{
  "data": {
    "chatId": "b5e30336-5a73-4874-8bed-3b17353c90e0",
    "created": true,
    "chat": {
      "id": "b5e30336-5a73-4874-8bed-3b17353c90e0",
      "type": "direct",
      "name": null,
      "createdBy": "93c1ab75-…",
      "memberIds": ["93c1ab75-…", "feb0d790-…"],
      "adminIds": [],
      "lastMessageAt": null,
      "createdAt": "2026-12-05T07:51:48.714Z",
      "updatedAt": "2026-12-05T07:51:48.714Z"
    }
  }
}
```

Errors: `400` if both IDs are the same or invalid; `404` if a user doesn't exist.

### 2. Send a message — `POST /chat/:chatId/message/send`

```json
{ "senderId": "<uuid>", "text": "Hi Bob" }
```

`text` is trimmed and must be 1–4000 characters. Returns `201`:

```json
{
  "data": {
    "id": "dKcgryPh9bu2tw3z5AIw",
    "chatId": "b5e30336-…",
    "senderId": "93c1ab75-…",
    "text": "Hi Bob",
    "createdAt": "2026-12-05T07:51:49.647Z",
    "editedAt": null,
    "deletedAt": null,
    "readBy": {}
  }
}
```

Errors: `403` if the sender isn't a member; `404` if the chat is unknown.

### 3. Get messages — `GET /chat/:chatId/messages?limit=50&before=<messageId>`

| Query    | Default | Description                                     |
| -------- | ------- | ----------------------------------------------- |
| `limit`  | `50`    | 1–100                                           |
| `before` | –       | Cursor: return messages older than this message |

Returns the newest `limit` messages, ordered oldest → newest:

```json
{
  "data": [
    { "id": "dKcg…", "text": "Hi Bob", "createdAt": "…" },
    { "id": "C25k…", "text": "Hey Alice", "createdAt": "…" }
  ],
  "meta": { "limit": 50, "nextCursor": null }
}
```

`meta.nextCursor` is non-null when older messages exist. Pass it as `before` to get the previous page.

### 4. Mark a message as read — `POST /chat/:chatId/message/:messageId/read`

```json
{ "userId": "<uuid>" }
```

Returns `200` with the updated message. `readBy` maps each reader to their first read time:

```json
{ "data": { "id": "dKcg…", "readBy": { "feb0d790-…": "2026-12-05T07:51:50.609Z" }, "...": "..." } }
```

Errors: `400` if the sender marks their own message; `403` if the user isn't a member; `404` if the message is unknown.

### 5. Update last seen message — `POST /chat/:chatId/lastseen`

```json
{ "userId": "<uuid>", "messageId": "<messageId>" }
```

```json
{
  "data": {
    "chatId": "b5e30336-…",
    "userId": "feb0d790-…",
    "messageId": "hsUwZahJRMGHgUsHGxV9",
    "messageCreatedAt": "2026-12-05T07:51:50.276Z",
    "updatedAt": "2026-12-05T07:51:50.793Z"
  },
  "meta": { "updated": true }
}
```

When `messageId` is older than the current last-seen message, the pointer isn't moved: the current state is returned with `updated: false`.

`GET /chat/:chatId/lastseen` returns the last-seen state of every member.

### 6. List a user's chats — `GET /user/:userId/chats`

Returns every chat the user belongs to, with member IDs, most recently active first:

```json
{
  "data": [
    {
      "id": "b5e30336-…",
      "type": "direct",
      "name": null,
      "createdBy": "93c1ab75-…",
      "memberIds": ["93c1ab75-…", "feb0d790-…"],
      "adminIds": [],
      "lastMessageAt": "2026-12-05T07:51:50.276Z",
      "createdAt": "2026-12-05T07:51:48.714Z",
      "updatedAt": "2026-12-05T07:51:48.714Z"
    }
  ]
}
```

### Bonus: group chats

| Method | Path                           | Body                                       | Notes                                                                                                                               |
| ------ | ------------------------------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/chat/group/create`           | `{ "creatorId", "name", "memberIds": [] }` | `201`. The creator becomes admin. At least one other member; 256 members max.                                                       |
| `GET`  | `/chat/:chatId`                | –                                          | Chat details with `memberIds` and `adminIds`                                                                                        |
| `POST` | `/chat/:chatId/members/add`    | `{ "actorId", "userIds": [] }`             | Admins only. Existing members are ignored.                                                                                          |
| `POST` | `/chat/:chatId/members/remove` | `{ "actorId", "userId" }`                  | Admins can remove anyone; members can remove themselves (leave). If the last admin leaves, the longest-standing member is promoted. |
| `POST` | `/chat/:chatId/rename`         | `{ "actorId", "name" }`                    | Admins only                                                                                                                         |

Sending, reading and last-seen work the same way for groups. Managing a direct chat returns `400`.

### Bonus: message edit and delete

| Method | Path                                      | Body                     | Notes                                                                               |
| ------ | ----------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| `POST` | `/chat/:chatId/message/:messageId/edit`   | `{ "senderId", "text" }` | Sender only; sets `editedAt`. `409` if the message is deleted.                      |
| `POST` | `/chat/:chatId/message/:messageId/delete` | `{ "senderId" }`         | Sender only. Soft delete: `text` becomes `null` and `deletedAt` is set. Idempotent. |

### Health

`GET /health` returns `200 { "data": { "status": "ok" } }` when PostgreSQL is reachable.

## Testing

The suite in [`tests/`](tests) is made of integration tests: requests go through the real Express app (supertest) into a real PostgreSQL database and the Firestore emulator. Nothing is mocked. Before each test, the database tables are truncated and the emulator project is cleared.

```bash
# 1. PostgreSQL with a `chat_test` database (docker compose creates it; otherwise `createdb chat_test`)
# 2. Either start the emulator yourself …
npm run emulators
npm test
# … or let firebase-tools manage its lifecycle
npm run test:emulated

# Use a different test database
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/chat_test npm test
```

Migrations are applied to the test database automatically. The test suite refuses to run unless `FIRESTORE_EMULATOR_HOST` is reachable, so it can never wipe a real Firestore project.

What's covered (59 tests):

- **Chats:** creation; idempotent create-or-get in either user order; a concurrency test (10 parallel requests produce exactly one chat); the database-level unique constraint; self-chat and unknown users; validation errors; chat listing with member IDs and activity ordering.
- **Messages:** server timestamps; chronological ordering (sequential and concurrent sends); cursor pagination across pages; limit bounds; chat isolation; non-member and unknown-chat errors; text validation.
- **Read receipts:** recording; idempotency (the first read time is kept); the sender restriction; non-members; unknown messages.
- **Last seen:** forward-only updates, independent tracking per user, and error cases.
- **Groups and edit/delete:** admin permissions, leaving and admin promotion, rename, removed members losing send access, soft-delete tombstones.

## Project structure

```
src/
  app.ts                  composition root: wires repositories, services and routers
  server.ts               process entry point: env, connections, graceful shutdown
  config/env.ts           zod-validated environment
  db/postgres.ts          pool, transaction helper, pg error helpers
  db/firestore.ts         firebase-admin initialisation
  http/                   errors, error handler, shared zod schemas, validation helper
  modules/
    users/                repository · service · routes
    chats/                repository · service · routes (direct + group chats)
    messages/             Firestore repository · service · routes
migrations/               SQL migrations (node-pg-migrate)
tests/                    integration tests and helpers
firebase.json             emulator configuration
firestore.rules           deny-all client rules
docker-compose.yml        local PostgreSQL
```
