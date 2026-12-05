import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDirectChat, createTestContext, createUser, sendMessage, UNKNOWN_ID } from './helpers.js';

const ctx = createTestContext();

beforeEach(() => ctx.reset());
afterAll(() => ctx.close());

describe('POST /chat/create', () => {
  it('creates a direct chat and returns its id', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);

    const res = await ctx.api.post('/chat/create').send({ userAId: alice, userBId: bob });

    expect(res.status).toBe(201);
    expect(res.body.data.created).toBe(true);
    expect(res.body.data.chatId).toBe(res.body.data.chat.id);
    expect(res.body.data.chat).toMatchObject({ type: 'direct', name: null, createdBy: alice });
    expect([...res.body.data.chat.memberIds].sort()).toEqual([alice, bob].sort());
  });

  it('returns the existing chat for the same pair in either order', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);

    const first = await ctx.api.post('/chat/create').send({ userAId: alice, userBId: bob });
    const again = await ctx.api.post('/chat/create').send({ userAId: alice, userBId: bob });
    const reversed = await ctx.api.post('/chat/create').send({ userAId: bob, userBId: alice });

    expect(again.status).toBe(200);
    expect(again.body.data.created).toBe(false);
    expect(again.body.data.chatId).toBe(first.body.data.chatId);
    expect(reversed.status).toBe(200);
    expect(reversed.body.data.chatId).toBe(first.body.data.chatId);
  });

  it('treats differently-cased UUIDs as the same user', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);

    const first = await createDirectChat(ctx.api, alice, bob);
    const res = await ctx.api
      .post('/chat/create')
      .send({ userAId: alice.toUpperCase(), userBId: bob.toUpperCase() });

    expect(res.status).toBe(200);
    expect(res.body.data.chatId).toBe(first);
  });

  it('never creates duplicate chats under concurrent requests', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        ctx.api
          .post('/chat/create')
          .send(i % 2 === 0 ? { userAId: alice, userBId: bob } : { userAId: bob, userBId: alice }),
      ),
    );

    const chatIds = new Set(responses.map((res) => res.body.data.chatId as string));
    expect(chatIds.size).toBe(1);
    expect(responses.filter((res) => res.status === 201)).toHaveLength(1);

    const { rows } = await ctx.db.query<{ count: string }>(
      "SELECT count(*) FROM chats WHERE type = 'direct'",
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('rejects a chat with yourself', async () => {
    const alice = await createUser(ctx.api);
    const res = await ctx.api.post('/chat/create').send({ userAId: alice, userBId: alice });

    expect(res.status).toBe(400);
  });

  it('returns 404 when a user does not exist', async () => {
    const alice = await createUser(ctx.api);
    const res = await ctx.api.post('/chat/create').send({ userAId: alice, userBId: UNKNOWN_ID });

    expect(res.status).toBe(404);
    expect(res.body.error.message).toContain(UNKNOWN_ID);
  });

  it('validates the request body', async () => {
    const res = await ctx.api.post('/chat/create').send({ userAId: 'not-a-uuid' });

    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual([
      'body.userAId',
      'body.userBId',
    ]);
  });

  it('enforces direct chat uniqueness at the database level', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);
    await createDirectChat(ctx.api, alice, bob);

    await expect(
      ctx.db.query(
        `INSERT INTO chats (type, created_by, direct_user_low, direct_user_high)
         VALUES ('direct', $1, least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid))`,
        [alice, bob],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});

describe('GET /user/:userId/chats', () => {
  it('lists the chats of a user with member ids, most recently active first', async () => {
    const alice = await createUser(ctx.api);
    const bob = await createUser(ctx.api);
    const carol = await createUser(ctx.api);
    const dave = await createUser(ctx.api);

    const withBob = await createDirectChat(ctx.api, alice, bob);
    const withCarol = await createDirectChat(ctx.api, alice, carol);
    await createDirectChat(ctx.api, bob, dave);
    await sendMessage(ctx.api, withBob, bob, 'ping');

    const res = await ctx.api.get(`/user/${alice}/chats`);

    expect(res.status).toBe(200);
    expect(res.body.data.map((chat: { id: string }) => chat.id)).toEqual([withBob, withCarol]);
    expect([...res.body.data[0].memberIds].sort()).toEqual([alice, bob].sort());
    expect([...res.body.data[1].memberIds].sort()).toEqual([alice, carol].sort());
    expect(res.body.data[0].lastMessageAt).not.toBeNull();
    expect(res.body.data[1].lastMessageAt).toBeNull();
  });

  it('returns an empty list for a user without chats', async () => {
    const alice = await createUser(ctx.api);
    const res = await ctx.api.get(`/user/${alice}/chats`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('returns 404 for an unknown user and 400 for an invalid id', async () => {
    expect((await ctx.api.get(`/user/${UNKNOWN_ID}/chats`)).status).toBe(404);
    expect((await ctx.api.get('/user/abc/chats')).status).toBe(400);
  });
});
