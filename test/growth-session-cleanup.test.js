'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanupGrowthActivitySessions, normalizeGrowthSessionIds } = require('../scripts/growth-session-cleanup');

test('growth cleanup validates and de-duplicates session ids', () => {
  assert.deepEqual(normalizeGrowthSessionIds(['a-1', 'a-1', ' ', '../x', 'b\\c', 'ok_2']), ['a-1', 'ok_2']);
  assert.deepEqual(normalizeGrowthSessionIds('not-an-array'), []);
});

test('growth cleanup deletes only the ids created by this run', async () => {
  const requests = [];
  const result = await cleanupGrowthActivitySessions({
    ids: ['conv-1', 'conv-2'],
    request: async (url, method, body, headers) => {
      requests.push({ url, method, body, headers });
      return { ok: true, deleted: 1 };
    },
    token: 'token',
    baseUrl: 'http://127.0.0.1:47832',
  });
  assert.equal(result.deleted, 2);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(requests.map((item) => item.body.ids[0]), ['conv-1', 'conv-2']);
  assert.equal(requests[0].url, 'http://127.0.0.1:47832/api/sessions/delete');
  assert.equal(requests[0].headers['X-WorkDaddy-Token'], 'token');
});

test('growth cleanup honours the opt-out and reports failures without throwing', async () => {
  let called = 0;
  const disabled = await cleanupGrowthActivitySessions({
    ids: ['conv-1'], removeActivitySessions: false,
    request: async () => { called++; return { ok: true, deleted: 1 }; },
    token: 'token', baseUrl: 'http://127.0.0.1:47832',
  });
  assert.equal(disabled.attempted, false);
  assert.equal(called, 0);

  const logs = [];
  const result = await cleanupGrowthActivitySessions({
    ids: ['conv-1', 'conv-2'],
    request: async (url, method, body) => {
      if (body.ids[0] === 'conv-1') throw new Error('删除接口未确认成功');
      return { ok: false, error: '会话不存在或已删除' };
    },
    token: 'token', baseUrl: 'http://127.0.0.1:47832', log: (line) => logs.push(line),
  });
  assert.equal(result.deleted, 0);
  assert.deepEqual(result.failed, ['conv-1', 'conv-2']);
  assert.equal(logs.some((line) => line.includes('cleanup:deleted=0:failed=2')), true);
});

test('growth cleanup refuses non-local endpoints', async () => {
  await assert.rejects(
    cleanupGrowthActivitySessions({
      ids: ['conv-1'], request: async () => ({ ok: true, deleted: 1 }),
      token: 'token', baseUrl: 'https://example.com',
    }),
    /非本机地址/
  );
});
