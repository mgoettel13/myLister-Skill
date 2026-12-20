import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { STAGING_BASE_URL, PRODUCTION_BASE_URL } from './configuration.js';
import { loadOrCreateIdentity, loadSigningIdentity } from './identity.js';
import { pairSkill, skillStatus, type ApprovalPrompt } from './skill-pairing.js';

const key = 'mls2_' + 's'.repeat(43);
const endpoint = STAGING_BASE_URL + '/v1/integrations/skill/context';
const grant = {
  id: 'a'.repeat(24), listIds: ['b'.repeat(24)], permissions: ['add'],
  expiresAt: '2099-01-01T10:00:00.123+00:00', contentReady: false,
};
function isolated(t: TestContext) {
  const previous = process.env.LISTER_CONFIG_DIR;
  const directory = mkdtempSync(join(process.cwd(), 'dist', 'skill-pairing-'));
  process.env.LISTER_CONFIG_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.LISTER_CONFIG_DIR;
    else process.env.LISTER_CONFIG_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

test('public approval link matches the signing identity, fresh RFC 9449 proof and saved encrypted key', async t => {
  const directory = isolated(t);
  let link = '', installationId = '';
  const requests: {url: string; init: RequestInit}[] = [];
  const prompt: ApprovalPrompt = async request => {
    ({link, installationId} = request);
    return key;
  };
  const transport = async (url: string, init: RequestInit) => {
    requests.push({url, init});
    return Response.json({ ...grant, installationId });
  };
  const result = await pairSkill(STAGING_BASE_URL, prompt, transport);
  assert.match(result, /Installation paired/);
  assert.match(result, /add only on 1 list/);
  assert.doesNotMatch(result, /read/i);
  assert.ok(!result.includes(key));
  const publicJson = Buffer.from(link.split('#skill=')[1], 'base64url').toString();
  const publicKey = JSON.parse(publicJson);
  assert.deepEqual(Object.keys(publicKey), ['crv', 'kty', 'x', 'y']);
  assert.equal(publicKey.crv, 'P-256');
  assert.equal(publicKey.kty, 'EC');
  assert.equal(link, 'https://listerbeta.up.railway.app/settings?tab=integrations#skill=' + Buffer.from(JSON.stringify(publicKey)).toString('base64url'));
  assert.equal(installationId, createHash('sha256').update(publicJson).digest('hex'));
  assert.match(await skillStatus(STAGING_BASE_URL, key, transport), /still locked/);
  assert.equal(requests.length, 2);
  const seen = new Set<string>();
  for (const {url, init} of requests) {
    assert.equal(url, endpoint);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'DPoP ' + key);
    assert.equal(headers.has('x-api-key'), false);
    const [head, body, signature] = headers.get('dpop')!.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', typ: 'dpop+jwt', jwk: publicKey });
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    assert.deepEqual(Object.keys(claims).sort(), ['ath', 'htm', 'htu', 'iat', 'jti']);
    assert.equal(claims.ath, createHash('sha256').update(key).digest('base64url'));
    assert.equal(claims.htm, 'GET');
    assert.equal(claims.htu, endpoint);
    assert.ok(Number.isInteger(claims.iat) && Math.abs(claims.iat - Date.now() / 1000) < 60);
    assert.match(claims.jti, /^[A-Za-z0-9_-]{16,128}$/);
    assert.ok(!seen.has(claims.jti));
    seen.add(claims.jti);
    assert.ok(verify('sha256', Buffer.from(head + '.' + body),
      { key: createPublicKey({ format: 'jwk', key: publicKey }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')));
  }
  const identity = await loadSigningIdentity(key);
  assert.equal(identity?.privateKey.extractable, false);
  assert.equal(identity?.privateKey.algorithm.name, 'ECDSA');
  assert.deepEqual(identity?.privateKey.usages, ['sign']);
  await assert.rejects(loadOrCreateIdentity(STAGING_BASE_URL, key));
  assert.deepEqual(readdirSync(directory), ['signing-identities']);
  const folder = join(directory, 'signing-identities');
  assert.equal(readdirSync(folder).length, 1);
  const path = join(folder, readdirSync(folder)[0]);
  const stored = readFileSync(path, 'utf8');
  assert.ok(!stored.includes(key));
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ['ciphertext', 'installationId', 'iv', 'publicKey', 'salt', 'version']);
  assert.deepEqual(JSON.parse(stored).publicKey, publicKey);
  assert.match(await pairSkill(STAGING_BASE_URL, prompt, transport), /already paired/);
  assert.equal(readFileSync(path, 'utf8'), stored);
  assert.equal(requests.length, 2);

  // Start another process with the host's normal secret field and a mocked transport.
  const moduleUrl = new URL('./index.js', import.meta.url).href;
  const script = `
    globalThis.fetch = async (url, init) => {
      if (url !== ${JSON.stringify(endpoint)} || !init.headers.dpop) throw new Error();
      const {jwk} = JSON.parse(Buffer.from(init.headers.dpop.split('.')[0], 'base64url'));
      if (jwk.x !== ${JSON.stringify(publicKey.x)} || jwk.y !== ${JSON.stringify(publicKey.y)}) throw new Error();
      return Response.json(${JSON.stringify({...grant, installationId: identity!.installationId})});
    };
    const { handleCommand } = await import(${JSON.stringify(moduleUrl)});
    console.log(await handleCommand('am I connected?'));
    console.log(await handleCommand('setup encryption'));
    console.log(await handleCommand('get priority items'));
  `;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LISTER_')));
  const run = (config: string) => execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...env, LISTER_CONFIG_DIR: config, LISTER_ENVIRONMENT: 'staging', LISTER_STAGING_API_KEY: key }, encoding: 'utf8',
  });
  const output = run(directory);
  assert.match(output, /connection verified/);
  assert.match(output, /Existing tasks cannot be viewed or changed/);
  assert.equal(output.match(/lists stay locked/g)?.length, 2);
  assert.ok(!output.includes(key));
  const other = isolated(t);
  assert.match(run(other), /original installation/);
  assert.deepEqual(readdirSync(other), []);
  process.env.LISTER_CONFIG_DIR = directory;
  writeFileSync(path, '{broken');
  assert.match(await skillStatus(STAGING_BASE_URL, key, transport), /^❌/);
  assert.equal(readFileSync(path, 'utf8'), '{broken');
  assert.equal(requests.length, 2);
});

test('no enrollment, disclosure or persistence on denial, redirect, mismatch or missing signing identity', async t => {
  const directory = isolated(t);
  const prompt = async () => key;
  let sent = 0;
  const denied = async () => { sent++; throw new Error('test ' + key); };
  for (const host of [PRODUCTION_BASE_URL, 'https://other.invalid']) {
    assert.match(await pairSkill(host, prompt, denied), /staging/);
    assert.match(await skillStatus(host, key, denied), /staging/);
  }
  assert.match(await skillStatus(STAGING_BASE_URL, key, denied), /original installation/);
  assert.match(await pairSkill(STAGING_BASE_URL, async () => '', denied), /cancelled/);
  assert.match(await pairSkill(STAGING_BASE_URL, async () => key.replace('mls2_', 'mli2_'), denied), /^❌/);
  assert.equal(sent, 0);
  let id = '';
  const approve: ApprovalPrompt = async request => { id = request.installationId; return key; };
  for (const transport of [denied,
    async () => Response.json({ ...grant, installationId: '0'.repeat(64) }),
    async () => Response.json({ ...grant, installationId: id, contentReady: true }),
    async () => Response.json({ ...grant, installationId: id, expiresAt: '2021-01-01T10:00:00Z' }),
    async () => Response.json({ ...grant, installationId: id, secret: key }),
    async () => Response.json({ ...grant, installationId: id }, { status: 401 }),
    async () => Response.redirect('https://other.invalid'),
    async () => Response.json('a'.repeat(33_000)),
  ]) {
    const message = await pairSkill(STAGING_BASE_URL, approve, transport);
    assert.match(message, /^❌/);
    assert.ok(!message.includes(key));
  }
  assert.deepEqual(readdirSync(directory), []);
});
