import nodeFetch from 'node-fetch';
import { configuredApiKey, STAGING_BASE_URL } from './configuration.js';

// Recognize malformed and duplicate credentials too. Never try enrollment as a fallback.
export function isIntegrationKey(value: string): boolean {
  return /(?:^|[\s,"'])ml[is]2_/i.test(value);
}

export const INTEGRATION_LOCKED = 'This staging preview checks the connection only. Encrypted lists stay locked. Run "show connection status" to check the key.';
const INVALID_CONTEXT = '❌ Could not verify the connection. Check that the Skill and staging API support the same integration preview.';
const INVALID_KEY = '❌ The connection key is invalid, expired or revoked. Check Settings → Integrations in staging and replace the saved key.';
const WRONG_HOST = '❌ Integration keys require the default staging API. Select staging and remove any staging URL override.';
const rejected = (message: string) => ({ verified: false, message });

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
}

// Match the exact ordered grant. Never infer permissions from the number of actions.
const choices = [
  [['read'], 'read only'],
  [['add'], 'add only'],
  [['read', 'add'], 'read and add tasks'],
  [['read', 'complete'], 'read and complete tasks'],
  [['read', 'add', 'complete'], 'read, add and complete tasks'],
] as const;

export function describeConnection(value: unknown): { verified: boolean; message: string } {
  const invalid = { verified: false, message: INVALID_CONTEXT };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid;
  const { id, listIds, permissions, expiresAt, contentReady } = value as Record<string, unknown>;
  if (!Array.isArray(permissions)) return invalid;
  const choice = choices.find(([actions]) => actions.length === permissions.length &&
    actions.every((action, index) => action === permissions[index]));
  if (!choice) return invalid;
  if (Object.keys(value).length !== 5 || contentReady !== false || !isId(id) ||
      !Array.isArray(listIds) || !listIds.length || listIds.length > 20 || !listIds.every(isId) ||
      new Set(listIds).size !== listIds.length ||
      typeof expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(expiresAt) ||
      !Number.isFinite(Date.parse(expiresAt))) return invalid;
  const expiry = new Date(expiresAt);
  if (!expiry.toISOString().startsWith(expiresAt.slice(0, 19))) return invalid;
  if (expiry.getTime() <= Date.now()) return { verified: false, message: INVALID_KEY };

  const [actions, access] = choice;
  const message = [
    '✅ Staging connection verified.',
    `Selected permissions: ${access} on ${listIds.length} ${listIds.length === 1 ? 'list' : 'lists'}.`,
    ...(actions[0] === 'add' ? ['Existing tasks cannot be viewed or changed.'] : []),
    `Expires: ${expiry.toISOString()}`,
    'Encrypted lists are still locked. This preview verifies the key only.',
  ].join('\n');
  return { verified: true, message };
}

/** Separate from legacy account enrollment. Never return response bodies or transport errors. */
async function checkIntegration(baseUrl: string, key: string, transport: typeof nodeFetch) {
  if (baseUrl !== STAGING_BASE_URL) return rejected(WRONG_HOST);
  if (!/^mli2_[A-Za-z0-9_-]{43}$/.test(key)) return rejected(INVALID_KEY);

  try {
    const response = await transport(`${STAGING_BASE_URL}/v1/integrations/context`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000), size: 32 * 1024,
      headers: { 'X-API-Key': key, Accept: 'application/json', 'Cache-Control': 'no-store' },
    });
    if (response.status === 401) return rejected(INVALID_KEY);
    if (response.status === 403) return rejected('❌ Connection denied. Check the key’s permissions and status in Settings → Integrations.');
    if (response.status === 404) return rejected('❌ The integration preview is unavailable on staging. Check that it is enabled before retrying.');
    if (response.status === 429 || response.status >= 500) return rejected('❌ Staging is busy or unavailable. Try checking the connection again later.');
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return rejected(INVALID_CONTEXT);
    return describeConnection(await response.json());
  } catch {
    return rejected('❌ Could not verify the staging connection. Check the network and try again.');
  }
}

export async function integrationStatus(baseUrl: string, key: string, transport = nodeFetch): Promise<string> {
  return (await checkIntegration(baseUrl, key, transport)).message;
}

export async function connectWithKey(baseUrl: string, prompt: () => Promise<string>, transport = nodeFetch,
                                    remember?: (key: string) => Promise<void>): Promise<string> {
  if (baseUrl !== STAGING_BASE_URL || process.env.LISTER_ENVIRONMENT !== 'staging') return WRONG_HOST;
  if (configuredApiKey(baseUrl)) return '❌ A host key is already configured. Run "show connection status" to check it.';
  const key = await prompt();
  if (!key) return 'Connection cancelled.';
  const result = await checkIntegration(baseUrl, key, transport);
  if (!result.verified) return result.message;
  if (!remember) return result.message + '\nChecked once. No key saved. For future commands use the host’s private LISTER_STAGING_API_KEY setting.';
  try { await remember(key); }
  catch { return '❌ Could not confirm saving this key. Check Windows Credential Manager before retrying.'; }
  return result.message + '\nWindows Credential Manager saved the key. Run "show connection status" to check it again.';
}
