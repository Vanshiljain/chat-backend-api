import { withTransaction, type Db, type DbClient } from '../../db/postgres.js';
import { AppError } from '../../http/errors.js';
import type { UsersService } from '../users/users.service.js';
import type { Chat, ChatsRepository } from './chats.repository.js';

export const MAX_GROUP_MEMBERS = 256;

export interface DirectChatResult {
  chat: Chat;
  created: boolean;
}

export class ChatsService {
  constructor(
    private readonly db: Db,
    private readonly chats: ChatsRepository,
    private readonly users: UsersService,
  ) {}

  async createOrGetDirect(userAId: string, userBId: string): Promise<DirectChatResult> {
    if (userAId === userBId) {
      throw AppError.validation('A direct chat needs two different users');
    }
    await this.users.assertExist([userAId, userBId]);

    return withTransaction(this.db, async (tx) => {
      const createdId = await this.chats.insertDirectIfAbsent(tx, userAId, userAId, userBId);
      if (createdId) {
        await this.chats.addMembers(tx, createdId, [userAId, userBId], 'member');
        return { chat: await this.load(tx, createdId), created: true };
      }

      const existingId = await this.chats.findDirectId(tx, userAId, userBId);
      if (!existingId) throw new Error('Direct chat vanished between insert and lookup');
      return { chat: await this.load(tx, existingId), created: false };
    });
  }

  async createGroup(creatorId: string, name: string, memberIds: readonly string[]): Promise<Chat> {
    const others = [...new Set(memberIds)].filter((id) => id !== creatorId);
    if (others.length === 0) {
      throw AppError.validation('A group needs at least one member besides the creator');
    }
    if (others.length + 1 > MAX_GROUP_MEMBERS) {
      throw AppError.validation(`A group cannot have more than ${MAX_GROUP_MEMBERS} members`);
    }
    await this.users.assertExist([creatorId, ...others]);

    return withTransaction(this.db, async (tx) => {
      const chatId = await this.chats.insertGroup(tx, name, creatorId);
      await this.chats.addMembers(tx, chatId, [creatorId], 'admin');
      await this.chats.addMembers(tx, chatId, others, 'member');
      return this.load(tx, chatId);
    });
  }

  async addGroupMembers(chatId: string, actorId: string, userIds: readonly string[]): Promise<Chat> {
    const uniqueIds = [...new Set(userIds)];
    await this.users.assertExist(uniqueIds);

    return withTransaction(this.db, async (tx) => {
      await this.lockGroupAsAdmin(tx, chatId, actorId);
      const chat = await this.load(tx, chatId);
      const newcomers = uniqueIds.filter((id) => !chat.memberIds.includes(id));
      if (chat.memberIds.length + newcomers.length > MAX_GROUP_MEMBERS) {
        throw AppError.validation(`A group cannot have more than ${MAX_GROUP_MEMBERS} members`);
      }
      if (newcomers.length === 0) return chat;

      await this.chats.addMembers(tx, chatId, newcomers, 'member');
      await this.chats.touch(tx, chatId);
      return this.load(tx, chatId);
    });
  }

  /** An admin can remove anyone; any member can remove themselves (leave the group). */
  async removeGroupMember(chatId: string, actorId: string, userId: string): Promise<Chat> {
    return withTransaction(this.db, async (tx) => {
      if (actorId === userId) {
        await this.lockGroup(tx, chatId);
      } else {
        await this.lockGroupAsAdmin(tx, chatId, actorId);
      }

      const removed = await this.chats.removeMember(tx, chatId, userId);
      if (!removed) throw AppError.notFound(`User ${userId} is not a member of chat ${chatId}`);

      await this.chats.ensureAdmin(tx, chatId);
      await this.chats.touch(tx, chatId);
      return this.load(tx, chatId);
    });
  }

  async renameGroup(chatId: string, actorId: string, name: string): Promise<Chat> {
    return withTransaction(this.db, async (tx) => {
      await this.lockGroupAsAdmin(tx, chatId, actorId);
      await this.chats.rename(tx, chatId, name);
      return this.load(tx, chatId);
    });
  }

  async getById(chatId: string): Promise<Chat> {
    return this.load(this.db, chatId);
  }

  async listForUser(userId: string): Promise<Chat[]> {
    await this.users.getById(userId);
    return this.chats.listForUser(this.db, userId);
  }

  async assertExists(chatId: string): Promise<void> {
    if (!(await this.chats.exists(this.db, chatId))) {
      throw AppError.notFound(`Chat ${chatId} not found`);
    }
  }

  async assertMember(chatId: string, userId: string): Promise<void> {
    const role = await this.chats.getMemberRole(this.db, chatId, userId);
    if (role) return;
    await this.assertExists(chatId);
    throw AppError.forbidden(`User ${userId} is not a member of chat ${chatId}`);
  }

  async recordMessageActivity(chatId: string, at: Date): Promise<void> {
    await this.chats.recordMessageActivity(this.db, chatId, at);
  }

  private async load(db: Db | DbClient, chatId: string): Promise<Chat> {
    const chat = await this.chats.findById(db, chatId);
    if (!chat) throw AppError.notFound(`Chat ${chatId} not found`);
    return chat;
  }

  private async lockGroup(tx: DbClient, chatId: string): Promise<void> {
    const type = await this.chats.lockChat(tx, chatId);
    if (!type) throw AppError.notFound(`Chat ${chatId} not found`);
    if (type !== 'group') throw AppError.validation('Only group chats can be managed');
  }

  private async lockGroupAsAdmin(tx: DbClient, chatId: string, actorId: string): Promise<void> {
    await this.lockGroup(tx, chatId);
    const role = await this.chats.getMemberRole(tx, chatId, actorId);
    if (role !== 'admin') {
      throw AppError.forbidden('Only group admins can perform this action');
    }
  }
}
