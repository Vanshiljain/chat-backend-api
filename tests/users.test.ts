import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, UNKNOWN_ID } from './helpers.js';

const ctx = createTestContext();

beforeEach(() => ctx.reset());
afterAll(() => ctx.close());

describe('health', () => {
  it('reports ok when the database is reachable', async () => {
    const res = await ctx.api.get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { status: 'ok' } });
  });
});

describe('POST /users', () => {
  it('creates a user', async () => {
    const res = await ctx.api.post('/users').send({ username: 'alice' });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ username: 'alice' });
    expect(res.body.data.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects a username that is already taken, case-insensitively', async () => {
    await ctx.api.post('/users').send({ username: 'alice' });
    const res = await ctx.api.post('/users').send({ username: 'ALICE' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it.each([{}, { username: 'a' }, { username: 'has spaces' }, { username: 42 }])(
    'rejects invalid input %j',
    async (body) => {
      const res = await ctx.api.post('/users').send(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details[0].path).toBe('body.username');
    },
  );

  it('rejects malformed JSON', async () => {
    const res = await ctx.api.post('/users').set('Content-Type', 'application/json').send('{"username":');

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Request body is not valid JSON');
  });
});

describe('GET /user/:userId', () => {
  it('returns 404 for an unknown user', async () => {
    const res = await ctx.api.get(`/user/${UNKNOWN_ID}`);
    expect(res.status).toBe(404);
  });
});

describe('unknown routes', () => {
  it('returns a 404 in the standard error shape', async () => {
    const res = await ctx.api.get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route GET /nope not found' } });
  });
});
