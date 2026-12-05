import { Router } from 'express';
import { z } from 'zod';
import { chatIdParams, uuid } from '../../http/schemas.js';
import { parse } from '../../http/validation.js';
import { MAX_GROUP_MEMBERS, type ChatsService } from './chats.service.js';

const groupName = z
  .string()
  .trim()
  .min(1, { error: 'Group name cannot be empty' })
  .max(100, { error: 'Group name cannot exceed 100 characters' });

const createDirectBody = z.object({ userAId: uuid, userBId: uuid });

const createGroupBody = z.object({
  creatorId: uuid,
  name: groupName,
  memberIds: z.array(uuid).min(1).max(MAX_GROUP_MEMBERS),
});

const addMembersBody = z.object({
  actorId: uuid,
  userIds: z.array(uuid).min(1).max(MAX_GROUP_MEMBERS),
});

const removeMemberBody = z.object({ actorId: uuid, userId: uuid });
const renameBody = z.object({ actorId: uuid, name: groupName });

export function chatsRouter(chats: ChatsService): Router {
  const router = Router();

  router.post('/chat/create', async (req, res) => {
    const { userAId, userBId } = parse(createDirectBody, req.body, 'body');
    const { chat, created } = await chats.createOrGetDirect(userAId, userBId);
    res.status(created ? 201 : 200).json({ data: { chatId: chat.id, created, chat } });
  });

  router.post('/chat/group/create', async (req, res) => {
    const { creatorId, name, memberIds } = parse(createGroupBody, req.body, 'body');
    const chat = await chats.createGroup(creatorId, name, memberIds);
    res.status(201).json({ data: { chatId: chat.id, chat } });
  });

  router.get('/chat/:chatId', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    res.json({ data: await chats.getById(chatId) });
  });

  router.post('/chat/:chatId/members/add', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { actorId, userIds } = parse(addMembersBody, req.body, 'body');
    res.json({ data: await chats.addGroupMembers(chatId, actorId, userIds) });
  });

  router.post('/chat/:chatId/members/remove', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { actorId, userId } = parse(removeMemberBody, req.body, 'body');
    res.json({ data: await chats.removeGroupMember(chatId, actorId, userId) });
  });

  router.post('/chat/:chatId/rename', async (req, res) => {
    const { chatId } = parse(chatIdParams, req.params, 'params');
    const { actorId, name } = parse(renameBody, req.body, 'body');
    res.json({ data: await chats.renameGroup(chatId, actorId, name) });
  });

  return router;
}
