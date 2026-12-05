import { singleRow, type Queryable } from '../../db/postgres.js';

export interface User {
  id: string;
  username: string;
  createdAt: Date;
}

interface UserRow {
  id: string;
  username: string;
  created_at: Date;
}

const toUser = (row: UserRow): User => ({
  id: row.id,
  username: row.username,
  createdAt: row.created_at,
});

export class UsersRepository {
  constructor(private readonly db: Queryable) {}

  async create(username: string): Promise<User> {
    const { rows } = await this.db.query<UserRow>(
      'INSERT INTO users (username) VALUES ($1) RETURNING id, username, created_at',
      [username],
    );
    return toUser(singleRow(rows));
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>(
      'SELECT id, username, created_at FROM users WHERE id = $1',
      [id],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findMissingIds(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT requested.id
         FROM unnest($1::uuid[]) AS requested(id)
         LEFT JOIN users u ON u.id = requested.id
        WHERE u.id IS NULL`,
      [ids],
    );
    return rows.map((row) => row.id);
  }
}
