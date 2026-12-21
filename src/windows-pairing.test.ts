import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Headers as ApiHeaders, Response as ApiResponse, type RequestInit as ApiInit } from 'node-fetch';
import { PRODUCTION_BASE_URL, STAGING_BASE_URL as api } from './configuration.js';
import { connectWithKey } from './integration.js';
import { connectWindows, forgetWindows, pairWindows, updateWindows, windowsSelectedCommand, windowsStatus, windowsTasks } from './windows-pairing.js';

function fixture(t: TestContext) {
  const saved = process.env;
  const root = mkdtempSync(join(process.platform === 'win32' ? process.env.LOCALAPPDATA! : join(process.cwd(), 'dist'), 'qa-windows-'));
  const folder = join(root, 'installation');
  process.env = {
    ...Object.fromEntries(Object.entries(saved).filter(([name]) => !name.toUpperCase().startsWith('LISTER_'))),
    LISTER_ENVIRONMENT: 'staging', LISTER_CONFIG_DIR: folder, LISTER_SKILL_STORAGE: 'windows',
  };
  t.after(() => { process.env = saved; rmSync(root, { recursive: true, force: true }); });
  const key = 'mls2_' + randomBytes(32).toString('base64url');
  const credentials = new Map<string, string>();
  const state = { id: '', prompts: 0, requests: 0, writes: 0, revoked: false };
  const prompt = async ({ installationId }: { installationId: string }) => {
    state.id = installationId;
    state.prompts++;
    return key;
  };
  const grant = () => ({
    installationId: state.id, id: 'a'.repeat(24), listIds: ['b'.repeat(24)], permissions: ['read'],
    expiresAt: '2099-01-01T10:00:00.123+00:00', contentReady: false,
  });
  const transport = async (url: string, init: RequestInit) => {
    state.requests++;
    const headers = new Headers(init.headers);
    assert.equal(url, api + '/v1/integrations/skill/context');
    assert.equal(init.redirect, 'error');
    assert.ok(headers.has('dpop') && headers.get('authorization') === 'DPoP ' + key);
    return Response.json(grant(), { status: state.revoked ? 401 : 200 });
  };
  const provider = async () => (target: string) => ({
    async getPassword() { return credentials.get(target) ?? null; },
    async setPassword(value: string) { state.writes++; credentials.set(target, value); },
    async deleteCredential() { return credentials.delete(target); },
  });
  return { key, state, credentials, provider, transport, prompt, root, folder, marker: join(folder, 'windows-skill.id'), grant };
}

function reusable(t: TestContext) {
  const h = fixture(t);
  const key = 'mli2_' + randomBytes(32).toString('base64url');
  const prompt = async (...args: unknown[]) => {
    assert.deepEqual(args, []);
    h.state.prompts++;
    return key;
  };
  const transport = async (url: unknown, init?: ApiInit) => {
    h.state.requests++;
    assert.equal(url, api + '/v1/integrations/context');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.body, undefined);
    const headers = new ApiHeaders(init?.headers);
    assert.equal(headers.get('x-api-key'), key);
    assert.ok(!headers.has('dpop') && !headers.has('authorization'));
    const { installationId, ...grant } = h.grant();
    return new ApiResponse(JSON.stringify({ ...grant, permissions: ['add'] }), {
      status: h.state.revoked ? 401 : 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  const connect = () => connectWindows(api, prompt, transport, h.provider);
  const status = () => windowsStatus(api, h.transport, h.provider, transport);
  return { h, key, prompt, transport, connect, status };
}

const taskKey = () => 'mlr2_' + randomBytes(32).toString('base64url');
const saved = /Windows Credential Manager saved the key/;

async function connected(t: TestContext) {
  const h = fixture(t);
  const old = taskKey(), next = taskKey();
  const { installationId, ...grant } = h.grant();
  const context = { ...grant, taskActions: true, contentReady: true };
  const calls: string[] = [];
  const active = new Set([old]);
  const transport = async (url: unknown, init?: ApiInit) => {
    const headers = new ApiHeaders(init?.headers);
    const key = headers.get('x-api-key');
    const valid = url === api + '/v1/integrations/context' && init?.method === 'GET' && init.body === undefined
      && init.redirect === 'error' && !headers.has('authorization') && !headers.has('dpop');
    calls.push(!valid ? 'unexpected request' : key === old ? 'old' : key === next ? 'new' : 'unknown key');
    return new ApiResponse(JSON.stringify(context), {
      status: valid && key && active.has(key) ? 200 : 403, headers: { 'Content-Type': 'application/json' },
    });
  };
  assert.match(await connectWindows(api, async () => old, transport, h.provider), saved);
  const marker = readFileSync(h.marker, 'utf8');
  const [target] = h.credentials.keys();
  active.delete(old); // MyLister has already stopped accepting the old credential.
  active.add(next);
  calls.length = 0;
  const prompt = async () => { h.state.prompts++; return next; };
  const update = () => updateWindows(api, prompt, transport, h.provider);
  function unchanged() {
    assert.equal(h.state.writes, 1);
    assert.equal(h.credentials.size, 1);
    assert.ok(h.credentials.get(target) === old);
    assert.equal(readFileSync(h.marker, 'utf8'), marker);
    assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
  }
  return { h, old, next, marker, target, active, calls, transport, prompt, update, unchanged };
}

test('update verifies only the replacement key and writes the same local entry once', async t => {
  const { h, old, next, marker, target, calls, transport, prompt, update } = await connected(t);
  const store = await h.provider();
  const entry = store(target);
  let removed = false, verifiedBeforeWrite = false;
  const watched = async () => (name: string) => ({
    ...entry,
    async setPassword(value: string) {
      verifiedBeforeWrite = name === target && calls.length === 1 && calls[0] === 'new';
      await entry.setPassword(value);
    },
    async deleteCredential() { removed = true; return false; },
  });
  const result = await updateWindows(api, prompt, transport, watched);
  assert.match(result, saved);
  assert.ok(!result.includes(old) && !result.includes(next));
  assert.ok(verifiedBeforeWrite && !removed);
  assert.equal(h.state.prompts, 1);
  assert.equal(h.state.writes, 2);
  assert.equal(h.credentials.size, 1);
  assert.ok(h.credentials.get(target) === next);
  assert.equal(readFileSync(h.marker, 'utf8'), marker);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
  assert.deepEqual(calls, ['new']);
  assert.match(await windowsStatus(api, h.transport, h.provider, transport), /connection verified/);
  assert.match(await update(), saved);
  assert.deepEqual(calls, ['new', 'new', 'new']);
  assert.equal(h.state.writes, 2);
  assert.equal(h.state.requests, 0);
  assert.equal(process.env.LISTER_STAGING_API_KEY, undefined);
});

test('update cancellation, invalid types, rejection and network failures leave the original intact', async t => {
  const { h, old, next, calls, transport, prompt, unchanged } = await connected(t);
  for (const bad of ['', h.key, next.replace('mlr2_', 'mli2_'), 'mlr2_bad', next + ' ' + old]) {
    const message = await updateWindows(api, async () => bad, transport, h.provider);
    assert.doesNotMatch(message, /^✅|ml[irs]2_/);
    unchanged();
  }
  assert.deepEqual(calls, []);
  const rejected = await updateWindows(api, async () => taskKey(), transport, h.provider);
  assert.match(rejected, /^❌/);
  assert.deepEqual(calls, ['unknown key']);
  for (const verify of [
    async () => { throw new Error('network ' + next); },
    async () => new ApiResponse(JSON.stringify({ ...h.grant(), key: next }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  ]) {
    const message = await updateWindows(api, prompt, verify, h.provider);
    assert.match(message, /^❌/);
    assert.doesNotMatch(message, /ml[irs]2_/);
    unchanged();
  }
});

test('update cannot create a marker or change paired or check-only keys', async t => {
  const { h, connect } = reusable(t);
  let prompts = 0, requests = 0;
  const refused = async (url = api) => {
    const result = await updateWindows(url, async () => { prompts++; return taskKey(); },
      async () => { requests++; throw new Error(); }, h.provider);
    assert.match(result, /^❌/);
    assert.equal(prompts + requests, 0);
  };
  await refused();
  assert.deepEqual(readdirSync(h.root), []);
  assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), saved);
  await refused();
  process.env.LISTER_CONFIG_DIR = join(h.root, 'second');
  assert.match(await connect(), saved);
  await refused();
  assert.equal(h.credentials.size, 2);
  assert.equal(h.state.writes, 2);
});

test('update rejects another host, a conflicting host key, or a missing or invalid saved value before prompting', async t => {
  const c = await connected(t);
  for (const url of [PRODUCTION_BASE_URL, 'https://other.invalid']) {
    assert.match(await updateWindows(url, c.prompt, c.transport, c.h.provider), /^❌/);
  }
  process.env.LISTER_STAGING_API_KEY = taskKey();
  assert.match(await c.update(), /^❌/);
  delete process.env.LISTER_STAGING_API_KEY;
  c.unchanged();
  for (const bad of [c.h.key, 'mlr2_bad', 'mlr2_' + 'B'.repeat(43), null]) {
    if (bad) c.h.credentials.set(c.target, bad);
    else c.h.credentials.clear();
    assert.match(await c.update(), /^❌/);
  }
  assert.equal(c.h.state.prompts, 0);
  assert.deepEqual(c.calls, []);
  assert.equal(c.h.state.writes, 1);
  assert.equal(readFileSync(c.h.marker, 'utf8'), c.marker);
});

test('update rechecks the marker and configuration after prompting and verification', async t => {
  const { h, next, marker, transport, prompt, unchanged } = await connected(t);
  const other = 'rdr-' + 'e'.repeat(64);
  const changed = await updateWindows(api, async () => { writeFileSync(h.marker, other); return next; },
    transport, h.provider);
  assert.match(changed, /^❌/);
  assert.equal(readFileSync(h.marker, 'utf8'), other);
  writeFileSync(h.marker, marker);
  unchanged();
  const moved = await updateWindows(api, prompt, async (url, init) => {
    const reply = await transport(url, init);
    process.env.LISTER_CONFIG_DIR = join(h.root, 'different');
    return reply;
  }, h.provider);
  assert.match(moved, /^❌/);
  process.env.LISTER_CONFIG_DIR = h.folder;
  unchanged();
});

test('update requires matching readback and never deletes after an uncertain native write', async t => {
  const { h, next, target, marker, prompt, transport } = await connected(t);
  const entry = (await h.provider())(target);
  let removed = false;
  for (const fail of ['mismatch', 'exception']) {
    let writing = false;
    const uncertain = async () => () => ({
      async getPassword() { return writing ? null : entry.getPassword(); },
      async setPassword(value: string) {
        writing = true;
        if (fail === 'exception') {
          await entry.setPassword(value);
          throw new Error('native ' + value);
        }
      },
      async deleteCredential() { removed = true; return true; },
    });
    const result = await updateWindows(api, prompt, transport, uncertain);
    assert.ok(writing && !removed);
    assert.match(result, /^❌/);
    assert.doesNotMatch(result, /native|mlr2_/);
    assert.equal(readFileSync(h.marker, 'utf8'), marker);
  }
  assert.ok(h.credentials.get(target) === next);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
});

test('a later update wins over a stale prompt even with the same marker', async t => {
  const { h, marker, target, active, next, update, transport } = await connected(t);
  const stale = taskKey();
  active.add(stale);
  let winner = '';
  const result = await updateWindows(api, async () => { winner = await update(); return stale; }, transport, h.provider);
  assert.match(winner, saved);
  assert.match(result, /^❌/);
  assert.ok(h.credentials.get(target) === next);
  assert.equal(h.state.writes, 2);
  assert.equal(readFileSync(h.marker, 'utf8'), marker);
});

test('a concurrent update or forget cannot interrupt the final write', async t => {
  const { h, target, next, active, prompt, transport } = await connected(t);
  const other = taskKey();
  active.add(other);
  const entry = (await h.provider())(target);
  let overwrite = '', remove = '';
  const watched = async () => () => ({
    ...entry,
    async setPassword(value: string) {
      overwrite = await updateWindows(api, async () => other, transport, h.provider);
      remove = await forgetWindows(api, async () => true, h.provider);
      await entry.setPassword(value);
    },
  });
  assert.match(await updateWindows(api, prompt, transport, watched), saved);
  assert.match(overwrite, /^❌/);
  assert.match(remove, /^❌/);
  assert.ok(h.credentials.get(target) === next);
  assert.equal(h.state.writes, 2);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
});

test('an update cannot revive a forgotten entry and a stale forget cannot erase a new key', async t => {
  const { h, marker, target, next, update } = await connected(t);
  let winner = '';
  const stale = await forgetWindows(api, async () => { winner = await update(); return true; }, h.provider);
  assert.match(winner, saved);
  assert.match(stale, /^❌/);
  assert.ok(h.credentials.get(target) === next);
  assert.equal(readFileSync(h.marker, 'utf8'), marker);
  let forgotten = '';
  const result = await updateWindows(api, async () => {
    forgotten = await forgetWindows(api, async () => true, h.provider);
    return taskKey();
  }, async () => {
    const { installationId, ...grant } = h.grant();
    return new ApiResponse(JSON.stringify({ ...grant, contentReady: true }),
      { headers: { 'Content-Type': 'application/json' } });
  }, h.provider);
  assert.match(forgotten, /^✅/);
  assert.match(result, /^❌/);
  assert.equal(h.credentials.size, 0);
  assert.equal(h.state.writes, 2);
  assert.deepEqual(readdirSync(h.folder), []);
});

test('Windows remembers a readable key once, rechecks before every read and keeps status-only storage separate', async t => {
  const h = fixture(t);
  const key = 'mlr2_' + randomBytes(32).toString('base64url');
  const prompt = async () => { h.state.prompts++; return key; };
  const { installationId, ...grant } = h.grant();
  const listId = grant.listIds[0];
  const transport = async (url: unknown, init?: ApiInit) => {
    h.state.requests++;
    assert.ok(new ApiHeaders(init?.headers).get('x-api-key') === key);
    const data = url === api + '/v1/integrations/context' ? { ...grant, contentReady: true } :
      url === api + '/v1/integrations/lists/' + listId + '/tasks' ?
        { listId, tasks: [{ id: '1'.repeat(24), content: 'Synthetic task' }], hasMore: false } : null;
    return new ApiResponse(JSON.stringify(data), {
      status: h.state.revoked ? 401 : 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  const read = () => windowsTasks(api, undefined, transport, h.provider);
  const status = () => windowsStatus(api, h.transport, h.provider, transport);
  assert.match(await connectWindows(api, prompt, transport, h.provider), /Windows Credential Manager saved/);
  assert.match(readFileSync(h.marker, 'utf8'), /^rdr-[0-9a-f]{64}$/);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
  assert.match(await status(), /show selected tasks/);
  assert.match(await read(), /Synthetic task/);
  assert.match(await windowsSelectedCommand(api, 'add selected task: test', transport, h.provider), /does not allow/);
  h.state.revoked = true;
  assert.match(await read(), /revoked/);
  h.credentials.set([...h.credentials.keys()][0], key.replace('mlr2_', 'mli2_'));
  assert.match(await status(), /^❌/);
  assert.match(await read(), /^❌/);
  assert.equal(h.state.requests, 6);
  assert.equal(h.state.prompts, 1);
  assert.equal(h.state.writes, 1);
});

test('one saved scoped key supports a priority view and one explicit add without further prompts or storage changes', async t => {
  const h = fixture(t);
  const key = 'mlr2_' + randomBytes(32).toString('base64url');
  const { installationId, ...grant } = h.grant();
  const listId = grant.listIds[0];
  const id = '1'.repeat(24);
  const prefix = api + '/v1/integrations/';
  const list = prefix + 'lists/' + listId + '/';
  const requests: string[] = [];
  const transport = async (url: unknown, init?: ApiInit) => {
    assert.ok(new ApiHeaders(init?.headers).get('x-api-key') === key);
    requests.push(init?.method + ' ' + url);
    const data = url === prefix + 'context' ? { ...grant, contentReady: true, taskActions: true, permissions: ['read', 'add'] }
      : url === list + 'priorities' ? { listId, tasks: [{ id, content: 'Synthetic priority' }], hasMore: false }
      : url === list + 'tasks' ? { listId, id, added: true } : null;
    return new ApiResponse(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  };
  const result = await connectWindows(api, async () => { h.state.prompts++; return key; }, transport, h.provider);
  assert.match(result, /Windows Credential Manager saved/);
  const command = (input: string) => windowsSelectedCommand(api, input, transport, h.provider);
  assert.match(await command('show my priorities'), /Synthetic priority/);
  assert.match(await command('read my priorities for list 1'), /Synthetic priority/);
  assert.match(await command('add selected task: Sample'), /added/);
  assert.deepEqual(requests, ['GET ' + prefix + 'context', 'GET ' + prefix + 'context', 'GET ' + list + 'priorities',
    'GET ' + prefix + 'context', 'GET ' + list + 'priorities',
    'GET ' + prefix + 'context', 'POST ' + list + 'tasks']);
  assert.equal(h.state.prompts, 1);
  assert.equal(h.state.writes, 1);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
});

test('Windows refuses invalid add-only scopes and rechecks the saved destination before every command', async t => {
  const h = fixture(t);
  const key = 'mlr2_' + randomBytes(32).toString('base64url');
  const { installationId, ...grant } = h.grant();
  const listId = grant.listIds[0], id = '1'.repeat(24);
  const prefix = api + '/v1/integrations/';
  const destination = prefix + 'lists/' + listId + '/tasks';
  const requests: string[] = [];
  let listIds = [listId, 'd'.repeat(24)];
  const bodies: string[] = [];
  const transport = async (url: unknown, init?: ApiInit) => {
    requests.push(init?.method + ' ' + url);
    assert.ok(new ApiHeaders(init?.headers).get('x-api-key') === key);
    if (url === destination) {
      bodies.push(String(init?.body));
      if (bodies.length === 1) throw new Error('Lost receipt');
    }
    const data = url === prefix + 'context' ? { ...grant, listIds, contentReady: true, taskActions: true, permissions: ['add'] }
      : url === destination ? { listId, id, added: true } : null;
    return new ApiResponse(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  };
  const connect = () => connectWindows(api, async () => key, transport, h.provider);
  assert.match(await connect(), /^❌/);
  assert.equal(h.credentials.size, 0);
  assert.deepEqual(readdirSync(h.folder), []);
  listIds = [listId];
  assert.match(await connect(), /Windows Credential Manager saved/);
  const status = await windowsStatus(api, h.transport, h.provider, transport);
  assert.match(status, /add only on 1 list/);
  assert.doesNotMatch(status, /show selected tasks|show my priorities/);
  const command = (input: string) => windowsSelectedCommand(api, input, transport, h.provider);
  const failed = await command('add selected task: Synthetic');
  const reference = /Retry reference: (\S+)$/.exec(failed)?.[1];
  assert.ok(reference);
  assert.equal(bodies.length, 1);
  assert.match(await command('retry selected task ' + reference + ': Synthetic'), /confirmed in list/);
  assert.equal(bodies[1], bodies[0]);
  assert.match(await windowsTasks(api, listId, transport, h.provider), /can only add/);
  assert.match(await command('show my priorities'), /can only add/);
  assert.match(await command('complete selected task ' + id + ' in ' + listId + ' revision 0'), /does not allow/);
  listIds = [listId, 'd'.repeat(24)];
  assert.match(await command('add selected task: Synthetic'), /^❌/);
  assert.deepEqual(requests.filter(path => path !== 'GET ' + prefix + 'context'), Array(2).fill('POST ' + destination));
  assert.equal(h.state.writes, 1);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
  assert.ok(!readFileSync(h.marker).includes(key));
});

test('one reusable paste works across independent folders without pairing or a signing identity', async t => {
  const { h, key, connect, status } = reusable(t);
  const result = await connect();
  assert.match(result, /add only on 1 list/);
  assert.match(result, /Windows Credential Manager saved/);
  assert.ok(!result.includes(key));
  assert.doesNotMatch(result, /fingerprint|installation|https:|passkey/i);
  assert.deepEqual(readdirSync(h.folder), ['windows-skill.id']);
  const first = readFileSync(h.marker, 'utf8');
  assert.match(first, /^api-[0-9a-f]{64}$/);
  assert.match(await connect(), /already exists/);
  assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), /already exists/);
  assert.match(await status(), /still locked/);
  assert.equal(h.state.prompts, 1);
  assert.equal(h.state.writes, 1);
  assert.equal(process.env.LISTER_STAGING_API_KEY, undefined);
  const second = join(h.root, 'second');
  process.env.LISTER_CONFIG_DIR = second;
  assert.match(await connect(), /Windows Credential Manager saved/);
  assert.notEqual(readFileSync(join(second, 'windows-skill.id'), 'utf8'), first);
  assert.equal(h.credentials.size, 2);
  assert.match(await status(), /connection verified/);
  assert.match(await forgetWindows(api, async () => true, h.provider), /Revoke.*separately/);
  assert.equal(h.credentials.size, 1);
  assert.match(await status(), /No saved Skill/);
  process.env.LISTER_CONFIG_DIR = h.folder;
  assert.match(await status(), /connection verified/);
  h.state.revoked = true;
  assert.match(await status(), /revoked/);
  const [target] = h.credentials.keys();
  h.credentials.set(target, h.key);
  assert.match(await status(), /^❌/);
  assert.equal(h.state.requests, 6);
});

test('only confirmed forget clears a missing reusable Windows credential and allows reconnect', async t => {
  const { h, connect, status } = reusable(t);
  assert.match(await connect(), /Windows Credential Manager saved/);
  h.credentials.clear();
  const id = readFileSync(h.marker, 'utf8');
  assert.match(await status(), /^❌/);
  assert.match(await connect(), /already exists/);
  assert.match(await forgetWindows(api, async () => false, h.provider), /Cancelled/);
  assert.equal(readFileSync(h.marker, 'utf8'), id);
  assert.match(await forgetWindows(api, async value => value === id, h.provider), /Removed its local reference/);
  assert.deepEqual(readdirSync(h.folder), []);
  assert.match(await connect(), /Windows Credential Manager saved/);
  assert.notEqual(readFileSync(h.marker, 'utf8'), id);
  assert.match(await status(), /connection verified/);
});

test('an absent selected task key needs an accessible store and unchanged reference through confirmation', async t => {
  const h = fixture(t);
  const key = 'mlr2_' + randomBytes(32).toString('base64url');
  const { installationId, ...grant } = h.grant();
  const transport = async () => new ApiResponse(JSON.stringify({ ...grant, contentReady: true }),
    { headers: { 'Content-Type': 'application/json' } });
  assert.match(await connectWindows(api, async () => key, transport, h.provider), /Windows Credential Manager saved/);
  const id = readFileSync(h.marker, 'utf8');
  h.credentials.clear();
  const confirm = async (value: string) => value === id;
  const store = await h.provider();
  const inaccessible = async () => (target: string) => ({ ...store(target),
    async deleteCredential() { throw new Error('Locked'); } });
  assert.match(await forgetWindows(api, confirm, inaccessible), /^❌/);
  const inconsistent = async () => (target: string) => ({ ...store(target), async getPassword() { return key; } });
  assert.match(await forgetWindows(api, confirm, inconsistent), /^❌/);
  assert.equal(readFileSync(h.marker, 'utf8'), id);
  const fresh = 'rdr-' + 'd'.repeat(64);
  const changed = async () => (target: string) => ({ ...store(target),
    async getPassword() { writeFileSync(h.marker, fresh); return null; } });
  assert.match(await forgetWindows(api, confirm, changed), /^❌/);
  assert.equal(readFileSync(h.marker, 'utf8'), fresh);
  writeFileSync(h.marker, id);
  assert.match(await forgetWindows(api, confirm, h.provider), /Removed its local reference/);
  assert.deepEqual(readdirSync(h.folder), []);
});

test('a reusable key is saved only after a successful check and never replaces an existing pairing', async t => {
  const { h, prompt, transport, connect } = reusable(t);
  assert.match(await connectWindows(PRODUCTION_BASE_URL, prompt, transport, h.provider), /^❌/);
  process.env.LISTER_STAGING_API_KEY = 'conflict';
  assert.match(await connect(), /^❌/);
  delete process.env.LISTER_STAGING_API_KEY;
  assert.equal(h.state.prompts, 0);
  for (const bad of ['', h.key, 'legacy', 'mli2_bad']) {
    assert.doesNotMatch(await connectWindows(api, async () => bad, transport, h.provider), /^✅/);
  }
  assert.equal(h.state.requests, 0);
  h.state.revoked = true;
  assert.match(await connect(), /revoked/);
  assert.match(await connectWindows(api, prompt, async () => new ApiResponse(JSON.stringify(h.grant()),
    { headers: { 'Content-Type': 'application/json' } }), h.provider), /Could not verify/);
  assert.equal(h.state.writes, 0);
  assert.deepEqual(readdirSync(h.folder), []);
  h.state.revoked = false;
  assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), /Windows Credential Manager saved/);
  assert.match(await connect(), /already exists/);
  assert.equal(h.state.writes, 1);
});

test('one-time checks require staging, avoid host conflicts and do not save credentials', async t => {
  const { h, key, prompt, transport } = reusable(t);
  delete process.env.LISTER_SKILL_STORAGE;
  assert.match(await connectWithKey(PRODUCTION_BASE_URL, prompt, transport), /default staging/);
  delete process.env.LISTER_ENVIRONMENT;
  assert.match(await connectWithKey(api, prompt, transport), /default staging/);
  process.env.LISTER_ENVIRONMENT = 'staging';
  process.env.LISTER_STAGING_API_KEY = key;
  assert.match(await connectWithKey(api, prompt, transport), /already configured/);
  delete process.env.LISTER_STAGING_API_KEY;
  assert.equal(h.state.prompts, 0);
  const result = await connectWithKey(api, prompt, transport);
  assert.match(result, /No key saved/);
  assert.ok(!result.includes(key));
  assert.deepEqual(readdirSync(h.root), []);
  assert.equal(h.state.writes, 0);
  assert.equal(h.state.requests, 1);
});

test('one paste, signed status, no clear key on disk, no replacement, explicit local forget', async t => {
  const h = fixture(t);
  const pair = () => pairWindows(api, h.prompt, h.transport, h.provider);
  const status = () => windowsStatus(api, h.transport, h.provider);
  const message = await pair();
  assert.match(message, /Windows Credential Manager saved/);
  assert.ok(!message.includes(h.key));
  assert.match(await pair(), /already exists/);
  assert.equal(h.state.prompts, 1);
  assert.equal(h.state.writes, 1);
  assert.equal(readFileSync(h.marker, 'utf8'), h.state.id);
  for (const file of readdirSync(h.folder, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.ok(!readFileSync(join(file.parentPath, file.name)).includes(h.key));
  }
  assert.match(await status(), /connection verified/);
  h.state.revoked = true;
  assert.match(await status(), /^❌/);
  assert.match(await forgetWindows(api, async () => false, h.provider), /Cancelled/);
  assert.equal(h.credentials.size, 1);
  assert.match(await forgetWindows(api, async id => id === h.state.id, h.provider), /Revoke.*separately/);
  assert.equal(h.credentials.size, 0);
  assert.match(await status(), /No saved Skill/);
  assert.equal(h.state.requests, 3);
});

test('missing, copied, mismatched and corrupt installation state cannot send a request', async t => {
  const h = fixture(t);
  await pairWindows(api, h.prompt, h.transport, h.provider);
  const status = () => windowsStatus(api, h.transport, h.provider);
  const copy = join(h.root, 'copied');
  cpSync(h.folder, copy, { recursive: true });
  process.env.LISTER_CONFIG_DIR = copy;
  assert.match(await status(), /^❌/);
  assert.match(await forgetWindows(api, async () => true, h.provider), /^❌/);
  assert.equal(readFileSync(join(copy, 'windows-skill.id'), 'utf8'), h.state.id);
  assert.equal(h.credentials.size, 1);
  process.env.LISTER_CONFIG_DIR = h.folder;
  const [target] = h.credentials.keys();
  assert.match(target, /^MyLister-Skill-Staging-[0-9a-f]{64}$/);
  h.credentials.clear();
  assert.match(await status(), /^❌/);
  h.credentials.set(target, h.key);
  writeFileSync(h.marker, '0'.repeat(64));
  const wrongEntry = async () => () => ({ getPassword: async () => h.key,
    setPassword: async () => {}, deleteCredential: async () => false });
  assert.match(await windowsStatus(api, h.transport, wrongEntry), /^❌/);
  writeFileSync(h.marker, '../other');
  assert.match(await status(), /^❌/);
  writeFileSync(h.marker, h.state.id);
  rmSync(join(h.folder, 'signing-identities'), { recursive: true });
  assert.match(await status(), /original installation/);
  assert.equal(h.state.requests, 1);
});

test('wrong host, ambiguous secrets and unverified approvals never save a key', async t => {
  const h = fixture(t);
  for (const url of [PRODUCTION_BASE_URL, 'https://other.invalid']) {
    assert.match(await pairWindows(url, h.prompt, h.transport, h.provider), /^❌/);
  }
  for (const name of ['LISTER_ENVIRONMENT', 'LISTER_SKILL_STORAGE', 'LISTER_STAGING_BASE_URL',
    'LISTER_STAGING_URL', 'LISTER_BASE_URL', 'LISTER_STAGING_API_KEY', 'LISTER_API_KEY', 'LISTER_CONFIG_DIR']) {
    const old = process.env[name];
    process.env[name] = 'conflict';
    assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), /^❌/);
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  }
  assert.equal(h.state.prompts, 0);
  if (process.platform === 'win32') {
    process.env.LISTER_CONFIG_DIR = 'C:\\';
    assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), /^❌/);
    assert.equal(h.state.prompts, 0);
    process.env.LISTER_CONFIG_DIR = h.folder;
  }
  assert.match(await pairWindows(api, async () => '', h.transport, h.provider), /cancelled/);
  h.state.revoked = true;
  assert.match(await pairWindows(api, h.prompt, h.transport, h.provider), /^❌/);
  assert.equal(h.credentials.size, 0);
  assert.deepEqual(readdirSync(h.folder), []);
});

test('a failed store write is cleaned up without leaking the key or native error', async t => {
  const h = fixture(t);
  const store = await h.provider();
  const failed = async () => (target: string) => {
    const entry = store(target);
    return { ...entry, async setPassword(key: string) {
      await entry.setPassword(key);
      throw new Error('native ' + key);
    } };
  };
  const result = await pairWindows(api, h.prompt, h.transport, failed);
  assert.match(result, /Revoke the issued key/);
  assert.ok(!result.includes(h.key) && !result.includes('native'));
  assert.equal(h.credentials.size, 0);
  assert.deepEqual(readdirSync(h.folder), ['signing-identities']);
});

test('terminal operations require a TTY, chat can only check status and never falls back to another key', async t => {
  fixture(t);
  const mod = new URL('./index.js', import.meta.url).href;
  for (const verb of ['connect', 'pair', 'forget', 'update']) {
    const res = spawnSync(process.execPath, ['dist/index.js', verb, 'skill'], { encoding: 'utf8', input: '' });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /interactive local terminal/);
    if (verb === 'update') assert.match(res.stdout, /hidden input/);
  }
  const code = `
    globalThis.fetch = () => { process.exit(9) };
    const { handleCommand } = await import(${JSON.stringify(mod)});
    for (const text of ['connect skill','pair skill','forget skill','update skill','show connection status','get priority items','setup encryption']) {
      console.log(await handleCommand(text));
    }`;
  const run = () => execFileSync(process.execPath, ['--input-type=module', '--eval', code], { encoding: 'utf8' });
  assert.equal(run().match(/lists stay locked/g)?.length, 2);
  process.env.LISTER_STAGING_API_KEY = 'conflicting-host-key';
  const output = run();
  assert.match(output, /connect skill.*private local terminal/);
  assert.match(output, /update skill.*private local terminal/);
  assert.equal(output.match(/conflicting Skill storage/g)?.length, 3);
  assert.ok(!output.includes('conflicting-host-key'));
});

test('Windows Credential Manager can reopen one synthetic connection after process restart', {
  skip: process.platform !== 'win32' || process.env.MYLISTER_TEST_WINDOWS_STORE !== '1',
}, async t => {
  const h = fixture(t);
  let paired = false;
  try {
    const result = await pairWindows(api, h.prompt, h.transport);
    paired = result.includes('Windows Credential Manager saved');
    assert.ok(paired, 'Windows did not confirm storage for the synthetic installation');
    const script = `
      let requests = 0;
      globalThis.fetch = async (url, init) => {
        if (url !== ${JSON.stringify(api + '/v1/integrations/skill/context')} || !init.headers.dpop) process.exit(2);
        requests++;
        return Response.json(${JSON.stringify(h.grant())});
      };
      const { handleCommand } = await import('./dist/index.js');
      const text = await handleCommand('Am I connected?');
      if (!text.includes('connection verified') || requests !== 1 || text.includes('mls2_')) process.exit(3);
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      env: process.env, timeout: 15000, windowsHide: true,
    });
    assert.equal(child.status, 0);
    assert.equal(h.state.prompts, 1);
    assert.equal(process.env.LISTER_STAGING_API_KEY, undefined);
  } finally {
    if (paired) {
      assert.match(await forgetWindows(api, async id => id === h.state.id), /^✅/);
      assert.match(await windowsStatus(api, h.transport), /No saved Skill/);
    }
  }
});
