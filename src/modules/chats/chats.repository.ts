import { singleRow, type Queryable } from '../../db/postgres.js';

export type ChatType = 'direct' | 'group';
export type MemberRole = 'admin' | 'member';

export interface Chat {
  id: string;
  type: ChatType;
  name: string | null;
  createdBy: string;
  memberIds: string[];
  adminIds: string[];
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ChatRow {
  id: string;
  type: ChatType;
  name: string | null;
  created_by: string;
  member_ids: string[];
  admin_ids: string[];
  last_message_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const toChat = (row: ChatRow): Chat => ({
  id: row.id,
  type: row.type,
  name: row.name,
  createdBy: row.created_by,
  memberIds: row.member_ids,
  adminIds: row.admin_ids,
  lastMessageAt: row.last_message_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const SELECT_CHAT = `
  SELECT c.id, c.type, c.name, c.created_by, c.last_message_at, c.created_at, c.updated_at,
         coalesce(
           array_agg(m.user_id ORDER BY m.joined_at, m.user_id) FILTER (WHERE m.user_id IS NOT NULL),
           '{}'
         ) AS member_ids,
         coalesce(
           array_agg(m.user_id ORDER BY m.joined_at, m.user_id) FILTER (WHERE m.role = 'admin'),
           '{}'
         ) AS admin_ids
    FROM chats c
    LEFT JOIN chat_members m ON m.chat_id = c.id`;

/**
 * All methods take the executor explicitly so callers can compose them inside one transaction.
 */
export class ChatsRepository {
  async findById(db: Queryable, chatId: string): Promise<Chat | null> {
    const { rows } = await db.query<ChatRow>(`${SELECT_CHAT} WHERE c.id = $1 GROUP BY c.id`, [chatId]);
    return rows[0] ? toChat(rows[0]) : null;
  }

  async listForUser(db: Queryable, userId: string): Promise<Chat[]> {
    const { rows } = await db.query<ChatRow>(
      `${SELECT_CHAT}
        WHERE c.id IN (SELECT chat_id FROM chat_members WHERE user_id = $1)
        GROUP BY c.id
        ORDER BY coalesce(c.last_message_at, c.created_at) DESC, c.id`,
      [userId],
    );
    return rows.map(toChat);
  }

  async exists(db: Queryable, chatId: string): Promise<boolean> {
    const { rowCount } = await db.query('SELECT 1 FROM chats WHERE id = $1', [chatId]);
    return rowCount === 1;
  }

  /** Locks the chat row so concurrent membership changes are serialized. */
  async lockChat(db: Queryable, chatId: string): Promise<ChatType | null> {
    const { rows } = await db.query<{ type: ChatType }>('SELECT type FROM chats WHERE id = $1 FOR UPDATE', [
      chatId,
    ]);
    return rows[0]?.type ?? null;
  }

  async getMemberRole(db: Queryable, chatId: string, userId: string): Promise<MemberRole | null> {
    const { rows } = await db.query<{ role: MemberRole }>(
      'SELECT role FROM chat_members WHERE chat_id = $1 AND user_id = $2',
      [chatId, userId],
    );
    return rows[0]?.role ?? null;
  }

  /**
   * Inserts the direct chat unless the (low, high) pair already exists. The partial unique index
   * makes this safe under concurrency: a racing insert waits for the first one to commit and then
   * resolves to DO NOTHING.
   */
  async insertDirectIfAbsent(
    db: Queryable,
    createdBy: string,
    userAId: string,
    userBId: string,
  ): Promise<string | null> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO chats (type, created_by, direct_user_low, direct_user_high)
       VALUES ('direct', $1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid))
       ON CONFLICT (direct_user_low, direct_user_high) WHERE type = 'direct' DO NOTHING
       RETURNING id`,
      [createdBy, userAId, userBId],
    );
    return rows[0]?.id ?? null;
  }

  async findDirectId(db: Queryable, userAId: string, userBId: string): Promise<string | null> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM chats
        WHERE type = 'direct'
          AND direct_user_low = least($1::uuid, $2::uuid)
          AND direct_user_high = greatest($1::uuid, $2::uuid)`,
      [userAId, userBId],
    );
    return rows[0]?.id ?? null;
  }

  async insertGroup(db: Queryable, name: string, createdBy: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO chats (type, name, created_by) VALUES ('group', $1, $2) RETURNING id`,
      [name, createdBy],
    );
    return singleRow(rows).id;
  }

  async addMembers(
    db: Queryable,
    chatId: string,
    userIds: readonly string[],
    role: MemberRole,
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    const { rowCount } = await db.query(
      `INSERT INTO chat_members (chat_id, user_id, role)
       SELECT $1, unnest($2::uuid[]), $3::chat_member_role
       ON CONFLICT (chat_id, user_id) DO NOTHING`,
      [chatId, userIds, role],
    );
    return rowCount ?? 0;
  }

  async removeMember(db: Queryable, chatId: string, userId: string): Promise<boolean> {
    const { rowCount } = await db.query('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [
      chatId,
      userId,
    ]);
    return rowCount === 1;
  }

  /** Promotes the longest-standing member when a group is left without an admin. */
  async ensureAdmin(db: Queryable, chatId: string): Promise<void> {
    await db.query(
      `UPDATE chat_members SET role = 'admin'
        WHERE chat_id = $1
          AND NOT EXISTS (SELECT 1 FROM chat_members WHERE chat_id = $1 AND role = 'admin')
          AND user_id = (
            SELECT user_id FROM chat_members WHERE chat_id = $1 ORDER BY joined_at, user_id LIMIT 1
          )`,
      [chatId],
    );
  }

  async rename(db: Queryable, chatId: string, name: string): Promise<void> {
    await db.query('UPDATE chats SET name = $2, updated_at = now() WHERE id = $1', [chatId, name]);
  }

  async touch(db: Queryable, chatId: string): Promise<void> {
    await db.query('UPDATE chats SET updated_at = now() WHERE id = $1', [chatId]);
  }

  async recordMessageActivity(db: Queryable, chatId: string, at: Date): Promise<void> {
    await db.query(
      `UPDATE chats SET last_message_at = greatest(coalesce(last_message_at, $2), $2)
        WHERE id = $1`,
      [chatId, at],
    );
  }
}
