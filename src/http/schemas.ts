import { z } from 'zod';

export const uuid = z.uuid({ error: 'Must be a valid UUID' }).transform((id) => id.toLowerCase());

// Firestore auto-generated IDs are 20 alphanumeric characters; allow a little headroom.
export const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, { error: 'Must be a valid message ID' });

export const MAX_MESSAGE_LENGTH = 4000;

export const messageText = z
  .string()
  .trim()
  .min(1, { error: 'Message text cannot be empty' })
  .max(MAX_MESSAGE_LENGTH, { error: `Message text cannot exceed ${MAX_MESSAGE_LENGTH} characters` });

export const chatIdParams = z.object({ chatId: uuid });
export const messageParams = z.object({ chatId: uuid, messageId });
export const userIdParams = z.object({ userId: uuid });
