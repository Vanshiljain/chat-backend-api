import { isUniqueViolation } from '../../db/postgres.js';
import { AppError } from '../../http/errors.js';
import type { User, UsersRepository } from './users.repository.js';

export class UsersService {
  constructor(private readonly users: UsersRepository) {}

  async create(username: string): Promise<User> {
    try {
      return await this.users.create(username);
    } catch (error) {
      if (isUniqueViolation(error, 'users_username_lower_key')) {
        throw AppError.conflict(`Username "${username}" is already taken`);
      }
      throw error;
    }
  }

  async getById(id: string): Promise<User> {
    const user = await this.users.findById(id);
    if (!user) throw AppError.notFound(`User ${id} not found`);
    return user;
  }

  async assertExist(ids: readonly string[]): Promise<void> {
    const missing = await this.users.findMissingIds(ids);
    if (missing.length > 0) {
      throw AppError.notFound(`User(s) not found: ${missing.join(', ')}`);
    }
  }
}
