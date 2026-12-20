import { pairSkill, type ApprovalPrompt } from './skill-pairing.js';
import { connectWithKey } from './integration.js';
import { connectWindows, forgetWindows, pairWindows } from './windows-pairing.js';
import { createInterface } from 'node:readline/promises';

// Only the interactive CLI may prompt. Never use a chat message, arguments or a redirected stream.
async function readSecret(instructions: string[]): Promise<string> {
  const { stdin, stdout } = process;
  const priorMode = stdin.isRaw;
  const buffer = Buffer.alloc(48);
  let length = 0;
  let invalid = false;
  try {
    stdin.setRawMode(true);
    stdout.write([...instructions, '> '].join('\n'));
    return await new Promise<string>(resolve => {
      function finish(value = '') {
        stdin.pause();
        stdin.off('data', onData);
        stdin.off('end', cancel);
        stdin.off('error', cancel);
        clearTimeout(timeout);
        resolve(value);
      }
      const cancel = () => finish();
      const timeout = setTimeout(cancel, 10 * 60_000);
      function onData(chunk: Buffer) {
        try {
          for (const byte of chunk) {
            if (byte === 3 || byte === 4 || byte === 27) return cancel();
            if (byte === 13 || byte === 10) return finish(invalid ? 'invalid' : buffer.toString('ascii', 0, length));
            if (byte === 8 || byte === 127) {
              if (length) buffer[--length] = 0;
            } else if (byte < 33 || byte > 126 || length === buffer.length) invalid = true;
            else buffer[length++] = byte;
          }
        } finally { chunk.fill(0); }
      }
      stdin.once('error', cancel);
      stdin.once('end', cancel);
      stdin.on('data', onData);
    });
  } finally {
    buffer.fill(0);
    stdin.pause();
    // Let Node finish pausing the raw console before restoring line input on Windows.
    await new Promise<void>(resolve => setImmediate(resolve));
    stdin.setRawMode(priorMode);
    stdin.unref();
    stdout.write('\n');
  }
}

const windowsNotice = 'Personal Windows profiles only. Pasting will save this key in Windows Credential Manager. It may sync with your profile. Press Ctrl+C to cancel.';
const readApproval: ApprovalPrompt = ({ link, installationId }) => readSecret([
  'Open this link in your own browser. Check the account, compare the first eight fingerprint characters and enter the last eight in Settings.',
  link, 'Installation fingerprint', installationId,
  'After approval, paste the Skill key here and press Enter. Input is hidden. Ctrl+C cancels.',
]);

export async function connectInTerminal(baseUrl: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return '❌ Connecting requires an interactive local terminal with hidden input.';
  const prompt = 'Paste your reusable staging API key and press Enter. Input is hidden. Ctrl+C cancels.';
  if (process.env.LISTER_SKILL_STORAGE) return connectWindows(baseUrl, () => readSecret([windowsNotice, prompt]));
  return connectWithKey(baseUrl, () => readSecret(['One-time check only. No key will be saved.', prompt]));
}

export async function pairInTerminal(baseUrl: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return '❌ Pairing requires an interactive local terminal with hidden input.';
  if (process.env.LISTER_SKILL_STORAGE) {
    return pairWindows(baseUrl, request => {
      process.stdout.write(windowsNotice + '\n');
      return readApproval(request);
    });
  }
  return pairSkill(baseUrl, readApproval);
}

export async function forgetInTerminal(baseUrl: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return '❌ Forget requires an interactive local terminal.';
  return forgetWindows(baseUrl, async id => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const label = id.startsWith('api-') ? 'reusable key in this Windows profile' : 'Windows key for installation ' + id.slice(0, 8);
      const answer = await terminal.question('Forget the saved ' + label
        + '? This leaves the key active in MyLister. Type FORGET to confirm: ', { signal: AbortSignal.timeout(60000) });
      return answer === 'FORGET';
    } finally { terminal.close(); }
  });
}
