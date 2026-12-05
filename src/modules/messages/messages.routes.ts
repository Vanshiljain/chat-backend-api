import { Router } from 'express';
import { z } from 'zod';
import { chatIdParams, messageId, messageParams, messageText, uuid } from '../../http/schemas.js';
import { parse } from '../../http/validation.js';
import type { MessagesService } from './messages.service.js';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

const sendBody = z.object({ senderId: uuid, text: messageText });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  before: messageId.optional(),
});

const readBody = z.object({ userId: uuid });
const lastSeenBody = z.object({ userId: uuid, messageId });
const editBody = z.object({ senderId: uuid, text: messageText });
const deleteBody = z.object({ senderId: uuid });

export function messagesRouter(messages: MessagesService): Router {
  const router = Router();

  router.post('/chat/:chatId/message/send', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { senderId, text } = parse(sendBody, req.body, 'body');
    res.status(201).json({ data: await messages.send(chatId, senderId, text) });
  });

  router.get('/chat/:chatId/messages', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { limit, before } = parse(listQuery, req.query, 'query');
    const page = await messages.list(chatId, limit, before);
    res.json({ data: page.messages, meta: { limit, nextCursor: page.nextCursor } });
  });

  router.post('/chat/:chatId/message/:messageId/read', async (req, res) => {
    const { chatId, messageId: id } = parse(messageParams, req.params, 'params');
    const { userId } = parse(readBody, req.body, 'body');
    res.json({ data: await messages.markRead(chatId, id, userId) });
  });

  router.post('/chat/:chatId/message/:messageId/edit', async (req, res) => {
    const { chatId, messageId: id } = parse(messageParams, req.params, 'params');
    const { senderId, text } = parse(editBody, req.body, 'body');
    res.json({ data: await messages.edit(chatId, id, senderId, text) });
  });

  router.post('/chat/:chatId/message/:messageId/delete', async (req, res) => {
    const { chatId, messageId: id } = parse(messageParams, req.params, 'params');
    const { senderId } = parse(deleteBody, req.body, 'body');
    res.json({ data: await messages.delete(chatId, id, senderId) });
  });

  router.post('/chat/:chatId/lastseen', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { userId, messageId: id } = parse(lastSeenBody, req.body, 'body');
    const { lastSeen, updated } = await messages.updateLastSeen(chatId, userId, id);
    res.json({ data: lastSeen, meta: { updated } });
  });

  router.get('/chat/:chatId/lastseen', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    res.json({ data: await messages.listLastSeen(chatId) });
  });

  return router;
}
