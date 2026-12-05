import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDirectChat, createTestContext, createUser, sendMessage, UNKNOWN_ID } from './helpers.js';

const ctx = createTestContext();

let alice: string;
let bob: string;
let mallory: string;
let chatId: string;

beforeEach(async () => {
  await ctx.reset();
  alice = await createUser(ctx.api, 'alice');
  bob = await createUser(ctx.api, 'bob');
  mallory = await createUser(ctx.api, 'mallory');
  chatId = await createDirectChat(ctx.api, alice, bob);
});

afterAll(() => ctx.close());

interface MessageBody {
  id: string;
  senderId: string;
  text: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  readBy: Record<string, string>;
}

describe('POST /chat/:chatId/message/send', () => {
  it('stores the message with a server timestamp', async () => {
    const before = Date.now();
    const res = await ctx.api
      .post(`/chat/${chatId}/message/send`)
      .send({ senderId: alice, text: '  hi bob  ' });

    expect(res.status).toBe(201);
    const message = res.body.data as MessageBody;
    expect(message).toMatchObject({ chatId, senderId: alice, text: 'hi bob', editedAt: null, readBy: {} });
    expect(Date.parse(message.createdAt)).toBeGreaterThanOrEqual(before - 5_000);

    const list = await ctx.api.get(`/chat/${chatId}/messages`);
    expect(list.body.data).toEqual([message]);
  });

  it('rejects senders who are not members of the chat', async () => {
    const res = await ctx.api.post(`/chat/${chatId}/message/send`).send({ senderId: mallory, text: 'hey' });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('returns 404 for an unknown chat', async () => {
    const res = await ctx.api.post(`/chat/${UNKNOWN_ID}/message/send`).send({ senderId: alice, text: 'hey' });
    expect(res.status).toBe(404);
  });

  it.each([
    ['empty text', { text: '' }],
    ['whitespace-only text', { text: '   ' }],
    ['text over 4000 characters', { text: 'x'.repeat(4001) }],
    ['missing text', {}],
  ])('rejects %s', async (_label, body) => {
    const res = await ctx.api.post(`/chat/${chatId}/message/send`).send({ senderId: alice, ...body });
    expect(res.status).toBe(400);
  });
});

describe('GET /chat/:chatId/messages', () => {
  it('returns messages in chronological order', async () => {
    const sent: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      sent.push(await sendMessage(ctx.api, chatId, i % 2 === 0 ? alice : bob, `message ${i}`));
    }

    const res = await ctx.api.get(`/chat/${chatId}/messages?limit=50`);

    expect(res.status).toBe(200);
    const messages = res.body.data as MessageBody[];
    expect(messages.map((m) => m.id)).toEqual(sent);
    expect(messages.map((m) => m.text)).toEqual(sent.map((_, i) => `message ${i}`));
    const timestamps = messages.map((m) => Date.parse(m.createdAt));
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
    expect(res.body.meta).toEqual({ limit: 50, nextCursor: null });
  });

  it('keeps a total order for messages sent concurrently', async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => sendMessage(ctx.api, chatId, alice, `burst ${i}`)),
    );

    const first = await ctx.api.get(`/chat/${chatId}/messages`);
    const second = await ctx.api.get(`/chat/${chatId}/messages`);

    expect(first.body.data).toHaveLength(10);
    expect(second.body.data).toEqual(first.body.data);
  });

  it('returns the latest page and paginates backwards with the cursor', async () => {
    const sent: string[] = [];
    for (let i = 0; i < 7; i += 1) sent.push(await sendMessage(ctx.api, chatId, alice, `m${i}`));

    const latest = await ctx.api.get(`/chat/${chatId}/messages?limit=3`);
    expect(latest.body.data.map((m: MessageBody) => m.id)).toEqual(sent.slice(4));
    expect(latest.body.meta.nextCursor).toBe(sent[4]);

    const older = await ctx.api.get(`/chat/${chatId}/messages?limit=3&before=${latest.body.meta.nextCursor}`);
    expect(older.body.data.map((m: MessageBody) => m.id)).toEqual(sent.slice(1, 4));
    expect(older.body.meta.nextCursor).toBe(sent[1]);

    const oldest = await ctx.api.get(`/chat/${chatId}/messages?limit=3&before=${older.body.meta.nextCursor}`);
    expect(oldest.body.data.map((m: MessageBody) => m.id)).toEqual(sent.slice(0, 1));
    expect(oldest.body.meta.nextCursor).toBeNull();
  });

  it('defaults to 50 messages', async () => {
    const res = await ctx.api.get(`/chat/${chatId}/messages`);
    expect(res.body).toEqual({ data: [], meta: { limit: 50, nextCursor: null } });
  });

  it.each(['limit=0', 'limit=101', 'limit=abc', 'before=bad/id'])(
    'rejects invalid query %s',
    async (query) => {
      const res = await ctx.api.get(`/chat/${chatId}/messages?${query}`);
      expect(res.status).toBe(400);
    },
  );

  it('rejects a cursor that does not exist in the chat', async () => {
    const res = await ctx.api.get(`/chat/${chatId}/messages?before=doesNotExist123`);
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown chat', async () => {
    const res = await ctx.api.get(`/chat/${UNKNOWN_ID}/messages`);
    expect(res.status).toBe(404);
  });

  it('only returns messages of the requested chat', async () => {
    const carol = await createUser(ctx.api, 'carol');
    const otherChat = await createDirectChat(ctx.api, alice, carol);
    await sendMessage(ctx.api, chatId, alice, 'to bob');
    await sendMessage(ctx.api, otherChat, alice, 'to carol');

    const res = await ctx.api.get(`/chat/${chatId}/messages`);
    expect(res.body.data.map((m: MessageBody) => m.text)).toEqual(['to bob']);
  });
});

describe('POST /chat/:chatId/message/:messageId/read', () => {
  it('records a read receipt for the reader', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'hello');

    const res = await ctx.api.post(`/chat/${chatId}/message/${messageId}/read`).send({ userId: bob });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.readBy)).toEqual([bob]);
    expect(Date.parse(res.body.data.readBy[bob])).not.toBeNaN();

    const list = await ctx.api.get(`/chat/${chatId}/messages`);
    expect(list.body.data[0].readBy).toEqual(res.body.data.readBy);
  });

  it('is idempotent and keeps the first read time', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'hello');

    const first = await ctx.api.post(`/chat/${chatId}/message/${messageId}/read`).send({ userId: bob });
    const second = await ctx.api.post(`/chat/${chatId}/message/${messageId}/read`).send({ userId: bob });

    expect(second.status).toBe(200);
    expect(second.body.data.readBy[bob]).toBe(first.body.data.readBy[bob]);
  });

  it('does not let the sender mark their own message as read', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'hello');
    const res = await ctx.api.post(`/chat/${chatId}/message/${messageId}/read`).send({ userId: alice });

    expect(res.status).toBe(400);
  });

  it('rejects non-members and unknown messages', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'hello');

    const outsider = await ctx.api
      .post(`/chat/${chatId}/message/${messageId}/read`)
      .send({ userId: mallory });
    const missing = await ctx.api.post(`/chat/${chatId}/message/unknownMessage1/read`).send({ userId: bob });

    expect(outsider.status).toBe(403);
    expect(missing.status).toBe(404);
  });
});

describe('POST /chat/:chatId/lastseen', () => {
  it('stores the last seen message per user and only moves forward', async () => {
    const m1 = await sendMessage(ctx.api, chatId, alice, 'one');
    const m2 = await sendMessage(ctx.api, chatId, alice, 'two');

    const toM2 = await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: bob, messageId: m2 });
    expect(toM2.status).toBe(200);
    expect(toM2.body.data).toMatchObject({ chatId, userId: bob, messageId: m2 });
    expect(toM2.body.meta).toEqual({ updated: true });

    const backToM1 = await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: bob, messageId: m1 });
    expect(backToM1.status).toBe(200);
    expect(backToM1.body.data.messageId).toBe(m2);
    expect(backToM1.body.meta).toEqual({ updated: false });

    const m3 = await sendMessage(ctx.api, chatId, alice, 'three');
    const toM3 = await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: bob, messageId: m3 });
    expect(toM3.body.data.messageId).toBe(m3);
    expect(toM3.body.meta).toEqual({ updated: true });
  });

  it('tracks each user independently', async () => {
    const m1 = await sendMessage(ctx.api, chatId, alice, 'one');
    const m2 = await sendMessage(ctx.api, chatId, bob, 'two');

    await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: alice, messageId: m2 });
    await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: bob, messageId: m1 });

    const res = await ctx.api.get(`/chat/${chatId}/lastseen`);
    expect(res.status).toBe(200);
    const byUser = Object.fromEntries(
      (res.body.data as { userId: string; messageId: string }[]).map((s) => [s.userId, s.messageId]),
    );
    expect(byUser).toEqual({ [alice]: m2, [bob]: m1 });
  });

  it('rejects unknown messages, non-members and invalid input', async () => {
    const m1 = await sendMessage(ctx.api, chatId, alice, 'one');

    const unknown = await ctx.api
      .post(`/chat/${chatId}/lastseen`)
      .send({ userId: bob, messageId: 'nope12345' });
    const outsider = await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: mallory, messageId: m1 });
    const invalid = await ctx.api.post(`/chat/${chatId}/lastseen`).send({ userId: bob });

    expect(unknown.status).toBe(404);
    expect(outsider.status).toBe(403);
    expect(invalid.status).toBe(400);
  });
});

describe('message edit and delete', () => {
  it('lets the sender edit a message', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'helo');
    const res = await ctx.api
      .post(`/chat/${chatId}/message/${messageId}/edit`)
      .send({ senderId: alice, text: 'hello' });

    expect(res.status).toBe(200);
    expect(res.body.data.text).toBe('hello');
    expect(res.body.data.editedAt).not.toBeNull();
  });

  it('does not let other users edit or delete a message', async () => {
    const messageId = await sendMessage(ctx.api, chatId, alice, 'mine');

    const edit = await ctx.api
      .post(`/chat/${chatId}/message/${messageId}/edit`)
      .send({ senderId: bob, text: 'x' });
    const del = await ctx.api.post(`/chat/${chatId}/message/${messageId}/delete`).send({ senderId: bob });

    expect(edit.status).toBe(403);
    expect(del.status).toBe(403);
  });

  it('soft-deletes a message, keeping its place in the history', async () => {
    const m1 = await sendMessage(ctx.api, chatId, alice, 'one');
    const m2 = await sendMessage(ctx.api, chatId, alice, 'two');

    const res = await ctx.api.post(`/chat/${chatId}/message/${m1}/delete`).send({ senderId: alice });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: m1, text: null });
    expect(res.body.data.deletedAt).not.toBeNull();

    const again = await ctx.api.post(`/chat/${chatId}/message/${m1}/delete`).send({ senderId: alice });
    expect(again.status).toBe(200);
    expect(again.body.data.deletedAt).toBe(res.body.data.deletedAt);

    const edit = await ctx.api
      .post(`/chat/${chatId}/message/${m1}/edit`)
      .send({ senderId: alice, text: 'back' });
    expect(edit.status).toBe(409);

    const list = await ctx.api.get(`/chat/${chatId}/messages`);
    expect(list.body.data.map((m: MessageBody) => [m.id, m.text])).toEqual([
      [m1, null],
      [m2, 'two'],
    ]);
  });
});
