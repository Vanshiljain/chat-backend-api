import { Router } from 'express';
import { z } from 'zod';
import { userIdParams } from '../../http/schemas.js';
import { parse } from '../../http/validation.js';
import type { ChatsService } from '../chats/chats.service.js';
import type { UsersService } from './users.service.js';

const createUserBody = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{3,50}$/, {
      error: 'Username must be 3-50 characters: letters, digits, "_", "." or "-"',
    }),
});

export function usersRouter(users: UsersService, chats: ChatsService): Router {
  const router = Router();

  router.post('/users', async (req, res) => {
    const { username } = parse(createUserBody, req.body, 'body');
    const user = await users.create(username);
    res.status(201).json({ data: user });
  });

  router.get('/user/:userId', async (req, res) => {
    const { userId } = parse(userIdParams, req.params, 'params');
    res.json({ data: await users.getById(userId) });
  });

  router.get('/user/:userId/chats', async (req, res) => {
    const { userId } = parse(userIdParams, req.params, 'params');
    res.json({ data: await chats.listForUser(userId) });
  });

  return router;
}
