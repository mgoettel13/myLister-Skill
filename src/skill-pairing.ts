import * as oauth from 'oauth4webapi';
import { STAGING_BASE_URL } from './configuration.js';
import { canonicalPublicKey, installationFingerprint } from './crypto/p256.js';
import { loadSigningIdentity, saveSigningIdentity } from './identity.js';
import { describeConnection } from './integration.js';

const endpoint = STAGING_BASE_URL + '/v1/integrations/skill/context';
const approval = 'https://listerbeta.up.railway.app/settings?tab=integrations#skill=';
const tokenPattern = /^mls2_[A-Za-z0-9_-]{43}$/;
const wrongHost = '❌ Pairing requires the default staging API. Pin LISTER_ENVIRONMENT to staging and remove URL overrides.';
const invalidKey = '❌ Use the Skill key issued for this installation in Settings → Integrations.';
const unavailable = '❌ Could not verify this installation. Check your staging connection, clock and app permissions.';
const missing = '❌ This key needs its original installation. Restore the original private configuration or revoke the key and pair again.';
export const PAIRED_LOCKED = 'This preview checks the installation only. Encrypted lists stay locked. Run "show connection status" to verify the connection.';

export type ApprovalPrompt = (request: { link: string; installationId: string }) => Promise<string>;
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
type Remember = (key: string, installationId: string) => Promise<void>;

async function check(key: string, pair: CryptoKeyPair, installationId: string, transport: Transport) {
  const response = await oauth.protectedResourceRequest(
    key, 'GET', new URL(endpoint), new Headers({ Accept: 'application/json', 'Cache-Control': 'no-store' }), undefined, {
      DPoP: oauth.DPoP({}, pair), signal: AbortSignal.timeout(20_000),
      [oauth.customFetch]: (url, { method, headers, signal }) => {
        if (url !== endpoint || method !== 'GET' || !headers.dpop || headers.authorization !== `DPoP ${key}`) {
          throw new Error('Invalid proof request');
        }
        return transport(url, { method, headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
      },
    },
  );
  const denied = { verified: false, message: unavailable };
  if (response.status !== 200 || response.redirected || !response.body ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    return response.status === 401 ? { verified: false, message: invalidKey } : denied;
  }
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(32 * 1024);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) return denied;
      bytes.set(value, length);
      length += value.byteLength;
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    if (data?.installationId !== installationId) return denied;
    const { installationId: _, ...context } = data;
    return describeConnection(context);
  } finally {
    await reader.cancel();
  }
}

/** Generate before approval. Never save an identity for a mismatched or unverified grant. */
export async function pairSkill(baseUrl: string, prompt: ApprovalPrompt, transport: Transport = fetch, remember?: Remember): Promise<string> {
  if (baseUrl !== STAGING_BASE_URL) return wrongHost;
  try {
    const pair = await oauth.generateKeyPair('ES256', { extractable: true });
    const { crv, kty, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const jwk = canonicalPublicKey({ crv, kty, x, y });
    const installationId = await installationFingerprint(jwk);
    const link = approval + Buffer.from(JSON.stringify(jwk)).toString('base64url');
    const key = await prompt({ link, installationId });
    if (!key) return 'Pairing cancelled. No installation was saved.';
    if (!tokenPattern.test(key)) return invalidKey;
    if (await loadSigningIdentity(key)) return '❌ This key is already paired. Run "show connection status" on its original installation.';
    const status = await check(key, pair, installationId, transport);
    if (!status.verified) return status.message;
    try { await saveSigningIdentity(key, pair); }
    catch { return '❌ Could not safely save the signing key. Check private storage. Revoke the issued key before pairing again.'; }
    if (remember) {
      try { await remember(key, installationId); }
      catch { return '❌ Could not confirm secure storage. Revoke the issued key in Settings → Integrations and check Windows Credential Manager before pairing again.'; }
      return status.message + '\nInstallation paired. Windows Credential Manager saved the key for this profile. No second paste is needed.';
    }
    return status.message + '\nInstallation paired. Keep the same key in the host’s LISTER_STAGING_API_KEY secret setting.';
  } catch {
    return unavailable;
  }
}

/** Status never creates or replaces signing keys. */
export async function skillStatus(baseUrl: string, key: string, transport: Transport = fetch, expectedId?: string): Promise<string> {
  if (baseUrl !== STAGING_BASE_URL) return wrongHost;
  if (!tokenPattern.test(key)) return invalidKey;
  try {
    const identity = await loadSigningIdentity(key);
    if (!identity || (expectedId !== undefined && expectedId !== identity.installationId)) return missing;
    const publicKey = await crypto.subtle.importKey('jwk', identity.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
    return (await check(key, { publicKey, privateKey: identity.privateKey }, identity.installationId, transport)).message;
  } catch {
    return unavailable;
  }
}
