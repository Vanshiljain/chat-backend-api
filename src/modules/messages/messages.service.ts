import type { Logger } from 'pino';
import type { ChatsService } from '../chats/chats.service.js';
import type {
  LastSeen,
  LastSeenUpdate,
  Message,
  MessagePage,
  MessagesRepository,
} from './messages.repository.js';

export class MessagesService {
  constructor(
    private readonly messages: MessagesRepository,
    private readonly chats: ChatsService,
    private readonly logger: Logger,
  ) {}

  async send(chatId: string, senderId: string, text: string): Promise<Message> {
    await this.chats.assertMember(chatId, senderId);
    const message = await this.messages.create(chatId, senderId, text);

    // The message is already durable in Firestore; chat-list ordering metadata is secondary,
    // so a failure here is logged instead of failing the request.
    try {
      await this.chats.recordMessageActivity(chatId, new Date(message.createdAt));
    } catch (err) {
      this.logger.warn({ err, chatId }, 'Failed to record chat activity');
    }

    return message;
  }

  async list(chatId: string, limit: number, before?: string): Promise<MessagePage> {
    await this.chats.assertExists(chatId);
    return this.messages.list(chatId, limit, before);
  }

  async markRead(chatId: string, messageId: string, userId: string): Promise<Message> {
    await this.chats.assertMember(chatId, userId);
    return this.messages.markRead(chatId, messageId, userId);
  }

  async updateLastSeen(chatId: string, userId: string, messageId: string): Promise<LastSeenUpdate> {
    await this.chats.assertMember(chatId, userId);
    return this.messages.updateLastSeen(chatId, userId, messageId);
  }

  async listLastSeen(chatId: string): Promise<LastSeen[]> {
    await this.chats.assertExists(chatId);
    return this.messages.listLastSeen(chatId);
  }

  async edit(chatId: string, messageId: string, senderId: string, text: string): Promise<Message> {
    await this.chats.assertMember(chatId, senderId);
    return this.messages.edit(chatId, messageId, senderId, text);
  }

  async delete(chatId: string, messageId: string, senderId: string): Promise<Message> {
    await this.chats.assertMember(chatId, senderId);
    return this.messages.delete(chatId, messageId, senderId);
  }
}
