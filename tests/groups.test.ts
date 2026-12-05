import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDirectChat, createTestContext, createUser, sendMessage, UNKNOWN_ID } from './helpers.js';

const ctx = createTestContext();

let alice: string;
let bob: string;
let carol: string;
let dave: string;

beforeEach(async () => {
  await ctx.reset();
  [alice, bob, carol, dave] = (await Promise.all(
    ['alice', 'bob', 'carol', 'dave'].map((name) => createUser(ctx.api, name)),
  )) as [string, string, string, string];
});

afterAll(() => ctx.close());

async function createGroup(memberIds: string[] = [bob, carol]): Promise<string> {
  const res = await ctx.api.post('/chat/group/create').send({ creatorId: alice, name: 'Team', memberIds });
  expect(res.status).toBe(201);
  return res.body.data.chatId as string;
}

describe('POST /chat/group/create', () => {
  it('creates a group with the creator as admin', async () => {
    const res = await ctx.api
      .post('/chat/group/create')
      .send({ creatorId: alice, name: '  Team  ', memberIds: [bob, carol, bob, alice] });

    expect(res.status).toBe(201);
    expect(res.body.data.chat).toMatchObject({
      type: 'group',
      name: 'Team',
      createdBy: alice,
      memberIds: expect.arrayContaining([alice, bob, carol]),
      adminIds: [alice],
    });
    expect(res.body.data.chat.memberIds).toHaveLength(3);
  });

  it('allows several groups with the same members', async () => {
    const first = await createGroup();
    const second = await createGroup();
    expect(first).not.toBe(second);
  });

  it('rejects groups without other members, unknown users and missing names', async () => {
    const alone = await ctx.api
      .post('/chat/group/create')
      .send({ creatorId: alice, name: 'Solo', memberIds: [alice] });
    const unknown = await ctx.api
      .post('/chat/group/create')
      .send({ creatorId: alice, name: 'Team', memberIds: [UNKNOWN_ID] });
    const noName = await ctx.api
      .post('/chat/group/create')
      .send({ creatorId: alice, name: ' ', memberIds: [bob] });

    expect(alone.status).toBe(400);
    expect(unknown.status).toBe(404);
    expect(noName.status).toBe(400);
  });
});

describe('group membership', () => {
  it('lets admins add members and lets new members send messages', async () => {
    const chatId = await createGroup();

    const res = await ctx.api
      .post(`/chat/${chatId}/members/add`)
      .send({ actorId: alice, userIds: [dave, bob] });
    expect(res.status).toBe(200);
    expect(res.body.data.memberIds).toHaveLength(4);
    expect(res.body.data.memberIds).toContain(dave);

    await sendMessage(ctx.api, chatId, dave, 'thanks for adding me');
    const chats = await ctx.api.get(`/user/${dave}/chats`);
    expect(chats.body.data.map((c: { id: string }) => c.id)).toEqual([chatId]);
  });

  it('forbids non-admins from adding or removing members', async () => {
    const chatId = await createGroup();

    const add = await ctx.api.post(`/chat/${chatId}/members/add`).send({ actorId: bob, userIds: [dave] });
    const remove = await ctx.api.post(`/chat/${chatId}/members/remove`).send({ actorId: bob, userId: carol });

    expect(add.status).toBe(403);
    expect(remove.status).toBe(403);
  });

  it('removes a member, who can then no longer send messages', async () => {
    const chatId = await createGroup();

    const res = await ctx.api.post(`/chat/${chatId}/members/remove`).send({ actorId: alice, userId: carol });
    expect(res.status).toBe(200);
    expect(res.body.data.memberIds).not.toContain(carol);

    const send = await ctx.api
      .post(`/chat/${chatId}/message/send`)
      .send({ senderId: carol, text: 'still here?' });
    expect(send.status).toBe(403);
  });

  it('lets a member leave and promotes the longest-standing member when the last admin leaves', async () => {
    const chatId = await createGroup([bob]);
    await ctx.api.post(`/chat/${chatId}/members/add`).send({ actorId: alice, userIds: [carol] });

    const leave = await ctx.api
      .post(`/chat/${chatId}/members/remove`)
      .send({ actorId: alice, userId: alice });

    expect(leave.status).toBe(200);
    expect(leave.body.data.memberIds).toEqual([bob, carol]);
    expect(leave.body.data.adminIds).toEqual([bob]);
  });

  it('returns 404 when removing someone who is not a member', async () => {
    const chatId = await createGroup();
    const res = await ctx.api.post(`/chat/${chatId}/members/remove`).send({ actorId: alice, userId: dave });
    expect(res.status).toBe(404);
  });

  it('does not allow managing direct chats', async () => {
    const chatId = await createDirectChat(ctx.api, alice, bob);
    const res = await ctx.api.post(`/chat/${chatId}/members/add`).send({ actorId: alice, userIds: [carol] });
    expect(res.status).toBe(400);
  });
});

describe('POST /chat/:chatId/rename', () => {
  it('lets admins rename the group', async () => {
    const chatId = await createGroup();

    const ok = await ctx.api.post(`/chat/${chatId}/rename`).send({ actorId: alice, name: 'Renamed' });
    const forbidden = await ctx.api.post(`/chat/${chatId}/rename`).send({ actorId: bob, name: 'Hijacked' });

    expect(ok.status).toBe(200);
    expect(ok.body.data.name).toBe('Renamed');
    expect(forbidden.status).toBe(403);
    expect((await ctx.api.get(`/chat/${chatId}`)).body.data.name).toBe('Renamed');
  });
});
