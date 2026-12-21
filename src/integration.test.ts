import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Headers, Response, type RequestInit } from 'node-fetch';
import { STAGING_BASE_URL, PRODUCTION_BASE_URL } from './configuration.js';
import { createSkillFetch } from './encrypted-client.js';
import { integrationStatus } from './integration.js';

const key = 'mli2_' + 'a'.repeat(41) + '-_';
const context = {
  id: 'a'.repeat(24), listIds: ['b'.repeat(24)], permissions: ['read'],
  expiresAt: '2099-01-01T10:00:00Z', contentReady: false,
};
function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

test('one staging status request, no body, no redirects and no private identifiers in output', async () => {
  let url: string | undefined, options: RequestInit | undefined, calls = 0;
  const result = await integrationStatus(STAGING_BASE_URL, key, async (input, init) => {
    calls++;
    url = String(input); options = init;
    return response(context);
  });
  assert.equal(calls, 1);
  assert.equal(url, STAGING_BASE_URL + '/v1/integrations/context');
  assert.equal(options?.method, 'GET');
  assert.equal(options?.redirect, 'error');
  assert.equal(options?.body, undefined);
  assert.ok(options?.signal);
  assert.equal(new Headers(options?.headers).get('x-api-key'), key);
  assert.match(result, /verified/);
  assert.match(result, /read only on 1 list/);
  assert.match(result, /still locked/);
  for (const secret of [key, context.id, ...context.listIds]) assert.ok(!result.includes(secret));

  const second = await integrationStatus(STAGING_BASE_URL, key, async () => response({
    ...context, permissions: ['read', 'add', 'complete'], listIds: [...context.listIds, 'c'.repeat(24)],
    expiresAt: '2099-04-04T11:00:00.123456+00:00',
  }));
  assert.match(second, /read, add and complete tasks on 2 lists/);
});

test('all five canonical permission choices are exact and keep content locked', async () => {
  for (const [permissions, description] of [
    [['read'], 'read only'],
    [['add'], 'add only'],
    [['read', 'add'], 'read and add tasks'],
    [['read', 'complete'], 'read and complete tasks'],
    [['read', 'add', 'complete'], 'read, add and complete tasks'],
  ] as const) {
    const result = await integrationStatus(STAGING_BASE_URL, key, async () => response({ ...context, permissions }));
    assert.equal(result.split('\n')[1], `Selected permissions: ${description} on 1 list.`);
    assert.match(result, /Encrypted lists are still locked/);
    if (permissions[0] === 'add') {
      assert.match(result, /Existing tasks cannot be viewed or changed/);
      assert.doesNotMatch(result, /read/i);
    }
    const unlocked = await integrationStatus(STAGING_BASE_URL, key,
      async () => response({ ...context, permissions, contentReady: true }));
    assert.match(unlocked, /^❌/);
  }
});

test('invalid keys and non-staging hosts cannot send an integration request', async () => {
  let sent = 0;
  const transport = async () => { sent++; return response(context); };
  for (const origin of [PRODUCTION_BASE_URL, 'https://other.invalid', STAGING_BASE_URL + '.invalid', 'http://localhost']) {
    assert.match(await integrationStatus(origin, key, transport), /default staging API/);
  }
  for (const bad of [key + 'x', key.slice(0, -1), 'mli2_x', key.toUpperCase(), key + '\n', 'ordinary']) {
    assert.match(await integrationStatus(STAGING_BASE_URL, bad, transport), /invalid/);
  }
  assert.equal(sent, 0);
});

test('incomplete or unexpected permissions, identity and expiry fail closed', async () => {
  for (const changes of [
    { listIds: [] }, { listIds: ['bad'] }, { listIds: [context.id, context.id] }, { id: null },
    { listIds: Array.from({ length: 21 }, (_, i) => String(i).padStart(24, '0')) },
    { permissions: ['read', 'delete'] }, { permissions: ['add', 'read'] }, { permissions: [] },
    { permissions: ['complete'] }, { permissions: ['add', 'complete'] }, { permissions: ['complete', 'read'] },
    { permissions: ['read', 'complete', 'add'] }, { permissions: ['read', 'read'] }, { permissions: ['add', 'add'] },
    { permissions: ['read', 'add', 'add'] }, { permissions: ['read,add'] }, { permissions: [['add']] },
    { permissions: ['Add'] }, { permissions: ['read', null] },
    { permissions: ['read', 'add', 'complete', 'share'] }, { permissions: 'read' },
    { expiresAt: 'invalid' }, { expiresAt: '2099-01-01T00:00:00' }, { expiresAt: '2000-01-01T00:00:00Z' },
    { expiresAt: '2099-02-31T12:00:00Z' }, { contentReady: true }, { contentReady: undefined },
    { accountKeyEnvelope: 'unexpected' },
  ]) {
    const result = await integrationStatus(STAGING_BASE_URL, key, async () => response({ ...context, ...changes }));
    assert.match(result, /^❌/);
  }
});

test('errors and redirects never echo server-controlled content, retry, or fall back', async () => {
  const detail = 'private-message-' + key;
  for (const status of [301, 302, 307, 308, 401, 403, 404, 429, 500]) {
    let calls = 0;
    const result = await integrationStatus(STAGING_BASE_URL, key, async () => {
      calls++;
      return response({ detail }, status);
    });
    assert.equal(calls, 1);
    assert.match(result, /^❌/);
    assert.ok(!result.includes(key));
  }
  for (const transport of [
    async () => { throw new Error(detail); },
    async () => new Response(detail, { headers: { 'Content-Type': 'application/json' } }),
    async () => new Response(JSON.stringify(context), { headers: { 'Content-Type': 'text/html' } }),
  ]) {
    const result = await integrationStatus(STAGING_BASE_URL, key, transport);
    assert.match(result, /^❌/);
    assert.ok(!result.includes(key));
  }
});

test('legacy transport blocks even public health checks for integration keys', async () => {
  let sent = 0;
  const transport = createSkillFetch(async () => { sent++; return response(context); });
  for (const path of ['health', 'version', 'skill/context', 'skill/enrollment', 'lists', 'contacts']) {
    for (const value of [key, 'mli2_bad', 'legacy, ' + key, key.replace('mli2_', 'mls2_'), 'mls2_bad']) {
      const result = await transport(STAGING_BASE_URL + '/v1/' + path, { headers: { 'X-API-Key': value } });
      assert.equal(result.status, 423);
    }
  }
  assert.equal(sent, 0);
});

test('real command handler never enrolls, writes identity files, or sends a content request with a V2 key', async t => {
  const env = { ...process.env };
  const directory = mkdtempSync(join(process.cwd(), 'dist', 'integration-check-'));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
    for (const name of Object.keys(process.env)) if (name.startsWith('LISTER_')) delete process.env[name];
    Object.assign(process.env, env);
  });
  for (const name of Object.keys(process.env)) if (name.startsWith('LISTER_')) delete process.env[name];
  process.env.LISTER_ENVIRONMENT = 'staging';
  process.env.LISTER_STAGING_API_KEY = key;
  process.env.LISTER_CONFIG_DIR = directory;
  const requests: string[] = [];
  t.mock.method(https, 'request', (url: string) => {
    requests.push(url);
    throw new Error('Simulated network failure ' + key);
  });
  const { handleCommand } = await import('./index.js');
  for (const instruction of ['setup encryption', 'setup', 'list summary', 'get priority items', 'api health',
    'add "Milk" to my Shopping list', 'send my list to Mom', 'share my Work list', 'export priority items']) {
    const result = await handleCommand(instruction);
    assert.match(result, /locked/);
    assert.ok(!result.includes(key));
  }
  assert.match(await handleCommand('set staging API key to ' + key), /Rotate/);
  assert.match(await handleCommand('add "' + key + '" to my list'), /Rotate/);
  assert.deepEqual(requests, []);
  const checks = ['show connection status', 'am I connected?', 'check my connection', 'is MyLister connected?'];
  for (const command of checks) {
    const result = await handleCommand(command);
    assert.match(result, /network/);
    assert.ok(!result.includes(key));
  }
  assert.deepEqual(requests, checks.map(() => STAGING_BASE_URL + '/v1/integrations/context'));
  assert.deepEqual(readdirSync(directory), []);
});
