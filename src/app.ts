import express, { type Express } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { Db } from './db/postgres.js';
import { errorHandler, notFoundHandler } from './http/error-handler.js';
import { ChatsRepository } from './modules/chats/chats.repository.js';
import { chatsRouter } from './modules/chats/chats.routes.js';
import { ChatsService } from './modules/chats/chats.service.js';
import { MessagesRepository } from './modules/messages/messages.repository.js';
import { messagesRouter } from './modules/messages/messages.routes.js';
import { MessagesService } from './modules/messages/messages.service.js';
import { UsersRepository } from './modules/users/users.repository.js';
import { usersRouter } from './modules/users/users.routes.js';
import { UsersService } from './modules/users/users.service.js';

export interface AppDependencies {
  db: Db;
  firestore: Firestore;
  logger: Logger;
}

export function createApp({ db, firestore, logger }: AppDependencies): Express {
  const users = new UsersService(new UsersRepository(db));
  const chats = new ChatsService(db, new ChatsRepository(), users);
  const messages = new MessagesService(new MessagesRepository(firestore), chats, logger);

  const app = express();
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ data: { status: 'ok' } });
  });

  app.use(usersRouter(users, chats));
  app.use(chatsRouter(chats));
  app.use(messagesRouter(messages));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
