import { pino } from 'pino';
import request from 'supertest';
import TestAgent from 'supertest/lib/agent.js';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createFirestore } from '../src/db/firestore.js';
import { createPool, type Db } from '../src/db/postgres.js';

export interface TestContext {
  api: TestAgent;
  db: Db;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

export function createTestContext(): TestContext {
  const env = loadEnv();
  const db = createPool(env.DATABASE_URL, 5);
  const firestore = createFirestore(env.FIREBASE_PROJECT_ID);
  const app = createApp({ db, firestore, logger: pino({ level: 'silent' }) });

  const firestoreDocumentsUrl =
    `http://${env.FIRESTORE_EMULATOR_HOST ?? ''}/emulator/v1/projects/` +
    `${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  return {
    api: request(app),
    db,
    reset: async () => {
      await db.query('TRUNCATE chat_members, chats, users RESTART IDENTITY CASCADE');
      const response = await fetch(firestoreDocumentsUrl, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Failed to clear Firestore emulator: ${response.status}`);
    },
    close: async () => {
      await db.end();
    },
  };
}

let usernameCounter = 0;

export async function createUser(api: TestAgent, username?: string): Promise<string> {
  usernameCounter += 1;
  const res = await api.post('/users').send({ username: username ?? `user_${usernameCounter}` });
  if (res.status !== 201) throw new Error(`Failed to create user: ${JSON.stringify(res.body)}`);
  return (res.body as { data: { id: string } }).data.id;
}

export async function createDirectChat(api: TestAgent, userAId: string, userBId: string): Promise<string> {
  const res = await api.post('/chat/create').send({ userAId, userBId });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`Failed to create chat: ${JSON.stringify(res.body)}`);
  }
  return (res.body as { data: { chatId: string } }).data.chatId;
}

export async function sendMessage(
  api: TestAgent,
  chatId: string,
  senderId: string,
  text: string,
): Promise<string> {
  const res = await api.post(`/chat/${chatId}/message/send`).send({ senderId, text });
  if (res.status !== 201) throw new Error(`Failed to send message: ${JSON.stringify(res.body)}`);
  return (res.body as { data: { id: string } }).data.id;
}

export const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
