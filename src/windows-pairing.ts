import { createHash, randomBytes } from 'node:crypto';
import nodeFetch from 'node-fetch';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { configurationDirectory, STAGING_BASE_URL } from './configuration.js';
import { connectWithKey, integrationStatus, selectedCommand, validTaskKey } from './integration.js';
import { pairSkill, skillStatus, type ApprovalPrompt, type Transport } from './skill-pairing.js';

// A credential for this preview never enters the general API client or process environment.
interface Entry {
  getPassword(): Promise<string | null>;
  setPassword(key: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}
type Store = (target: string) => Entry;
type Provider = () => Promise<Store>;
const unavailable = '❌ Windows storage is unavailable. Use a private Windows profile with the original folder and default staging API. Remove conflicting key settings.';
const missing = '❌ No saved Skill connection. Run "node dist/index.js connect skill" in a private terminal to save a reusable key.';
const conflict = '❌ A Windows connection already exists. Use "update skill" for a reusable task key. Use "forget skill" to remove a local connection.';
const invalid = '❌ Could not verify the saved Windows connection. Check the original profile and installation folder.';
const keyPattern = /^mls2_[A-Za-z0-9_-]{43}$/;

async function nativeProvider(): Promise<Store> {
  if (process.platform !== 'win32' || process.env.NAPI_RS_NATIVE_LIBRARY_PATH || process.env.NAPI_RS_FORCE_WASI) {
    throw new Error();
  }
  // Optional native package. Builds without optional dependencies retain host-managed keys.
  const name = '@napi-rs/keyring';
  const { AsyncEntry } = await import(name);
  return target => AsyncEntry.withTarget(target, 'MyLister Skill staging', 'MyLister');
}

function allowed(baseUrl: string) {
  return process.env.LISTER_SKILL_STORAGE === 'windows' && process.env.LISTER_ENVIRONMENT === 'staging'
    && baseUrl === STAGING_BASE_URL && !!process.env.LISTER_CONFIG_DIR && isAbsolute(configurationDirectory())
    && !process.env.LISTER_STAGING_BASE_URL && !process.env.LISTER_STAGING_URL && !process.env.LISTER_BASE_URL
    && !process.env.LISTER_STAGING_API_KEY && !process.env.LISTER_API_KEY;
}

async function location(create: boolean) {
  const path = configurationDirectory();
  if (process.platform === 'win32') {
    const root = process.env.LOCALAPPDATA;
    if (!root || !/^[a-z]:\\/i.test(root) || !/^[a-z]:\\/i.test(path)) throw new Error();
    const parts = relative(root, path).split(sep);
    if (parts.some(part => !part || part === '..' || /[.: ]$|[:]/.test(part))) throw new Error();
    // Validate each ancestor before creating its child. Do not follow junctions.
    let current = resolve(root);
    async function localDirectory(folder: string) {
      const info = await lstat(folder);
      if (!info.isDirectory() || info.isSymbolicLink() || await realpath(folder) !== folder) throw new Error();
    }
    await localDirectory(current);
    for (const part of parts) {
      current = join(current, part);
      if (create) {
        try { await mkdir(current, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      await localDirectory(current);
    }
    if (current !== resolve(path)) throw new Error();
  } else if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const status = await lstat(path);
  if (!status.isDirectory() || status.isSymbolicLink()) throw new Error();
  const directory = await realpath(path);
  if (process.platform === 'win32' && !/^[a-z]:\\/i.test(directory)) throw new Error();
  return { directory, marker: join(directory, 'windows-skill.id') };
}

// A legacy paired key uses its installation fingerprint. A reusable key gets a random
// local storage reference, never sent to the server or derived from the credential.
async function storageId(marker: string): Promise<string | undefined> {
  let status;
  try { status = await lstat(marker); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!status.isFile() || status.isSymbolicLink() || ![64, 68].includes(status.size) || status.nlink !== 1) throw new Error();
  const file = await open(marker, 'r');
  try {
    const data = Buffer.alloc(status.size + 1);
    if ((await file.read(data)).bytesRead !== status.size) throw new Error();
    const id = data.subarray(0, status.size).toString('utf8');
    if (!/^(?:(?:api|rdr)-)?[0-9a-f]{64}$/.test(id)) throw new Error();
    return id;
  } finally { await file.close(); }
}

function entry(store: Store, directory: string, id: string) {
  const scope = createHash('sha256').update(JSON.stringify([STAGING_BASE_URL, directory, id])).digest('hex');
  return store('MyLister-Skill-Staging-' + scope);
}

// Only serialize the final local write. A pending prompt or an API request
// must never prevent somebody else from forgetting the saved connection.
async function changeSavedKey<T>(baseUrl: string, directory: string, marker: string, id: string | undefined,
                                 change: (unchanged: () => Promise<boolean>) => Promise<T>): Promise<T> {
  const unchanged = async () => allowed(baseUrl) && directory === (await location(false)).directory
    && await storageId(marker) === id;
  if (!await unchanged()) throw new Error();
  const lock = marker + '.busy';
  const handle = await open(lock, 'wx', 0o600);
  try {
    if (!await unchanged()) throw new Error();
    return await change(unchanged);
  } finally {
    try {
      const owner = await handle.stat({ bigint: true });
      const current = await lstat(lock, { bigint: true });
      if (current.isFile() && current.ino === owner.ino && current.dev === owner.dev) await unlink(lock);
    } finally { await handle.close(); }
  }
}

export async function pairWindows(baseUrl: string, prompt: ApprovalPrompt, transport: Transport = fetch,
                                  provider: Provider = nativeProvider): Promise<string> {
  return saveWindowsConnection(baseUrl, provider, remember => pairSkill(baseUrl, prompt, transport, remember));
}

export async function connectWindows(baseUrl: string, prompt: () => Promise<string>, transport = nodeFetch,
                                     provider: Provider = nativeProvider): Promise<string> {
  return saveWindowsConnection(baseUrl, provider, remember =>
    connectWithKey(baseUrl, prompt, transport, key => remember(key,
      (key.startsWith('mlr2_') ? 'rdr-' : 'api-') + randomBytes(32).toString('hex'))));
}

/** Update this Windows copy only. The previous key can already be revoked. */
export async function updateWindows(baseUrl: string, prompt: () => Promise<string>, transport = nodeFetch,
                                    provider: Provider = nativeProvider): Promise<string> {
  if (!allowed(baseUrl)) return unavailable;
  try {
    const { directory, marker } = await location(false);
    const id = await storageId(marker);
    if (!id) return missing;
    if (!id.startsWith('rdr-')) return '❌ Only a saved reusable task key can be updated here.';
    const credential = entry(await provider(), directory, id);
    const prior = await credential.getPassword();
    if (!prior || !validTaskKey(prior)) return invalid;
    const next = await prompt();
    if (!next) return 'Update cancelled. No changes made.';
    if (!next.startsWith('mlr2_')) return '❌ Enter a reusable staging task key. No changes made.';
    if (!allowed(baseUrl) || (await location(false)).directory !== directory || await storageId(marker) !== id) return invalid;
    return await connectWithKey(baseUrl, async () => next, transport, key =>
      changeSavedKey(baseUrl, directory, marker, id, async unchanged => {
        if (await credential.getPassword() !== prior || !await unchanged()) throw new Error();
        if (key !== prior) await credential.setPassword(key);
        if (await credential.getPassword() !== key || !await unchanged()) throw new Error();
      }));
  } catch { return invalid; }
}

async function saveWindowsConnection(baseUrl: string, provider: Provider,
    connect: (remember: (key: string, id: string) => Promise<void>) => Promise<string>): Promise<string> {
  if (!allowed(baseUrl)) return unavailable;
  try {
    const store = await provider();
    const { directory, marker } = await location(true);
    if (await storageId(marker)) return conflict;
    return await connect((key, id) => changeSavedKey(baseUrl, directory, marker, undefined, async () => {
      const credential = entry(store, directory, id);
      if (await credential.getPassword() !== null) throw new Error();
      // Only a verified key can claim this folder. Never replace a concurrent winner.
      const file = await open(marker, 'wx', 0o600);
      try {
        await file.writeFile(id);
        await file.sync();
      } finally { await file.close(); }
      try {
        await credential.setPassword(key);
        if (await credential.getPassword() !== key || await storageId(marker) !== id) throw new Error();
      } catch {
        // Keep the marker if removal cannot be confirmed so the owner can retry forget.
        const saved = await credential.getPassword();
        if (saved === key) await credential.deleteCredential();
        if (await credential.getPassword() === null && await storageId(marker) === id) await unlink(marker);
        throw new Error();
      }
    }));
  } catch { return unavailable; }
}

export async function windowsStatus(baseUrl: string, transport: Transport = fetch,
                                    provider: Provider = nativeProvider, apiTransport = nodeFetch): Promise<string> {
  return windowsRequest(baseUrl, provider, apiTransport, { transport });
}

export async function windowsTasks(baseUrl: string, listId?: string, apiTransport = nodeFetch,
                                   provider: Provider = nativeProvider): Promise<string> {
  return windowsSelectedCommand(baseUrl, 'show selected tasks' + (listId === undefined ? '' : ' for ' + listId), apiTransport, provider);
}

export async function windowsSelectedCommand(baseUrl: string, input: string, apiTransport = nodeFetch,
                                             provider: Provider = nativeProvider): Promise<string> {
  return windowsRequest(baseUrl, provider, apiTransport, { input });
}

async function windowsRequest(baseUrl: string, provider: Provider, apiTransport: typeof nodeFetch,
                              request: { transport: Transport } | { input: string }): Promise<string> {
  if (!allowed(baseUrl)) return unavailable;
  try {
    const { directory, marker } = await location(false);
    const id = await storageId(marker);
    if (!id) return missing;
    const key = await entry(await provider(), directory, id).getPassword();
    if (!key) return invalid;
    if (id.startsWith('rdr-') && key.startsWith('mlr2_')) return 'transport' in request
      ? await integrationStatus(baseUrl, key, apiTransport)
      : await selectedCommand(baseUrl, key, request.input, apiTransport);
    if (!('transport' in request)) return '❌ This command needs a selected task key.';
    if (id.startsWith('api-') && key.startsWith('mli2_')) return await integrationStatus(baseUrl, key, apiTransport);
    if (id.includes('-')) return invalid;
    if (!keyPattern.test(key)) return invalid;
    return await skillStatus(baseUrl, key, request.transport, id);
  } catch { return invalid; }
}

export async function forgetWindows(baseUrl: string, confirm: (id: string) => Promise<boolean>,
                                    provider: Provider = nativeProvider): Promise<string> {
  if (!allowed(baseUrl)) return unavailable;
  try {
    const { directory, marker } = await location(false);
    const id = await storageId(marker);
    if (!id) return missing;
    const credential = entry(await provider(), directory, id);
    const prior = await credential.getPassword();
    if (!await confirm(id)) return 'Cancelled. No changes made.';
    return await changeSavedKey(baseUrl, directory, marker, id, async unchanged => {
      if (await credential.getPassword() !== prior || !await unchanged()) return invalid;
      const removed = await credential.deleteCredential();
      // Only reusable keys have disposable references. Keep paired installation markers.
      if (removed !== true && !(removed === false && /^(?:api|rdr)-/.test(id))) return invalid;
      if (await credential.getPassword() !== null || !await unchanged()) return invalid;
      await unlink(marker);
      if (!removed) return '✅ No matching Windows key was found. Removed its local reference. Revoke access separately in Settings → Integrations.';
      return '✅ Windows no longer remembers this Skill key. Revoke the connection separately in Settings → Integrations.';
    });
  } catch { return '❌ Could not confirm removal. Revoke the connection in Settings → Integrations.'; }
}
