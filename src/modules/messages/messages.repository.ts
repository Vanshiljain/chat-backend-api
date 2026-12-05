import {
  FieldPath,
  FieldValue,
  Timestamp,
  type CollectionReference,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase-admin/firestore';
import { AppError } from '../../http/errors.js';

/**
 * Firestore layout:
 *   chats/{chatId}/messages/{messageId}  -> MessageDoc (read receipts live in `readBy`)
 *   chats/{chatId}/lastSeen/{userId}     -> LastSeenDoc
 */
interface MessageDoc {
  senderId: string;
  text: string | null;
  createdAt: Timestamp;
  editedAt: Timestamp | null;
  deletedAt: Timestamp | null;
  readBy: Record<string, Timestamp>;
}

interface LastSeenDoc {
  messageId: string;
  messageCreatedAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Message {
  id: string;
  chatId: string;
  senderId: string;
  text: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  readBy: Record<string, string>;
}

export interface LastSeen {
  chatId: string;
  userId: string;
  messageId: string;
  messageCreatedAt: string;
  updatedAt: string;
}

export interface MessagePage {
  messages: Message[];
  nextCursor: string | null;
}

export interface LastSeenUpdate {
  lastSeen: LastSeen;
  updated: boolean;
}

const iso = (timestamp: Timestamp): string => timestamp.toDate().toISOString();

/** Orders by (createdAt, id), the same tie-breaker Firestore applies when sorting the query. */
function isAfter(a: { at: Timestamp; id: string }, b: { at: Timestamp; id: string }): boolean {
  const byTime = a.at.seconds - b.at.seconds || a.at.nanoseconds - b.at.nanoseconds;
  return byTime !== 0 ? byTime > 0 : a.id > b.id;
}

export class MessagesRepository {
  constructor(private readonly firestore: Firestore) {}

  async create(chatId: string, senderId: string, text: string): Promise<Message> {
    const ref = this.messages(chatId).doc();
    await ref.create({
      senderId,
      text,
      createdAt: FieldValue.serverTimestamp(),
      editedAt: null,
      deletedAt: null,
      readBy: {},
    });
    // Read back so the response carries the exact server-assigned timestamp used for ordering.
    return this.toMessage(chatId, await ref.get());
  }

  /** Returns the newest `limit` messages before the cursor, in ascending (chronological) order. */
  async list(chatId: string, limit: number, before?: string): Promise<MessagePage> {
    let query = this.messages(chatId)
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc')
      .limit(limit + 1);

    if (before) {
      const cursor = await this.messages(chatId).doc(before).get();
      if (!cursor.exists) throw AppError.validation(`Cursor message ${before} not found in this chat`);
      query = query.startAfter(cursor);
    }

    const snapshot = await query.get();
    const hasMore = snapshot.docs.length > limit;
    const page = snapshot.docs.slice(0, limit);
    return {
      messages: page.map((doc) => this.toMessage(chatId, doc)).reverse(),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(chatId: string, messageId: string): Promise<Message> {
    const snapshot = await this.messages(chatId).doc(messageId).get();
    this.dataOf(snapshot, messageId);
    return this.toMessage(chatId, snapshot);
  }

  /** Idempotent: the first read time is kept on repeated calls. */
  async markRead(chatId: string, messageId: string, userId: string): Promise<Message> {
    const ref = this.messages(chatId).doc(messageId);
    await this.firestore.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const message = this.dataOf(snapshot, messageId);
      if (message.senderId === userId) {
        throw AppError.validation('Senders cannot mark their own message as read');
      }
      if (message.readBy[userId]) return;
      tx.update(ref, new FieldPath('readBy', userId), FieldValue.serverTimestamp());
    });
    return this.get(chatId, messageId);
  }

  /** Last seen only moves forward; pointing it at an older message leaves it unchanged. */
  async updateLastSeen(chatId: string, userId: string, messageId: string): Promise<LastSeenUpdate> {
    const messageRef = this.messages(chatId).doc(messageId);
    const lastSeenRef = this.lastSeen(chatId).doc(userId);

    const updated = await this.firestore.runTransaction(async (tx) => {
      const [messageSnapshot, lastSeenSnapshot] = await Promise.all([
        tx.get(messageRef),
        tx.get(lastSeenRef),
      ]);
      const message = this.dataOf(messageSnapshot, messageId);
      const current = lastSeenSnapshot.data() as LastSeenDoc | undefined;

      const target = { at: message.createdAt, id: messageId };
      if (current && !isAfter(target, { at: current.messageCreatedAt, id: current.messageId })) {
        return false;
      }
      tx.set(lastSeenRef, {
        messageId,
        messageCreatedAt: message.createdAt,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    });

    const snapshot = await lastSeenRef.get();
    return { lastSeen: this.toLastSeen(chatId, snapshot), updated };
  }

  async listLastSeen(chatId: string): Promise<LastSeen[]> {
    const snapshot = await this.lastSeen(chatId).get();
    return snapshot.docs.map((doc) => this.toLastSeen(chatId, doc));
  }

  async edit(chatId: string, messageId: string, editorId: string, text: string): Promise<Message> {
    const ref = this.messages(chatId).doc(messageId);
    await this.firestore.runTransaction(async (tx) => {
      const message = this.dataOf(await tx.get(ref), messageId);
      if (message.senderId !== editorId) throw AppError.forbidden('Only the sender can edit a message');
      if (message.deletedAt) throw AppError.conflict('Deleted messages cannot be edited');
      if (message.text === text) return;
      tx.update(ref, { text, editedAt: FieldValue.serverTimestamp() });
    });
    return this.get(chatId, messageId);
  }

  /** Soft delete: the document stays as a tombstone so ordering and last-seen pointers remain valid. */
  async delete(chatId: string, messageId: string, requesterId: string): Promise<Message> {
    const ref = this.messages(chatId).doc(messageId);
    await this.firestore.runTransaction(async (tx) => {
      const message = this.dataOf(await tx.get(ref), messageId);
      if (message.senderId !== requesterId) throw AppError.forbidden('Only the sender can delete a message');
      if (message.deletedAt) return;
      tx.update(ref, { text: null, deletedAt: FieldValue.serverTimestamp() });
    });
    return this.get(chatId, messageId);
  }

  private messages(chatId: string): CollectionReference {
    return this.firestore.collection('chats').doc(chatId).collection('messages');
  }

  private lastSeen(chatId: string): CollectionReference {
    return this.firestore.collection('chats').doc(chatId).collection('lastSeen');
  }

  private dataOf(snapshot: DocumentSnapshot, messageId: string): MessageDoc {
    if (!snapshot.exists) throw AppError.notFound(`Message ${messageId} not found in this chat`);
    return snapshot.data() as MessageDoc;
  }

  private toMessage(chatId: string, snapshot: DocumentSnapshot): Message {
    const doc = snapshot.data() as MessageDoc;
    return {
      id: snapshot.id,
      chatId,
      senderId: doc.senderId,
      text: doc.text,
      createdAt: iso(doc.createdAt),
      editedAt: doc.editedAt ? iso(doc.editedAt) : null,
      deletedAt: doc.deletedAt ? iso(doc.deletedAt) : null,
      readBy: Object.fromEntries(Object.entries(doc.readBy).map(([userId, readAt]) => [userId, iso(readAt)])),
    };
  }

  private toLastSeen(chatId: string, snapshot: DocumentSnapshot): LastSeen {
    const doc = snapshot.data() as LastSeenDoc;
    return {
      chatId,
      userId: snapshot.id,
      messageId: doc.messageId,
      messageCreatedAt: iso(doc.messageCreatedAt),
      updatedAt: iso(doc.updatedAt),
    };
  }
}
