// Optional local check via npm run test:package -- --codex. No sign-in or model turn.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

export async function verifyCodex(folder, skill) {
  const project = join(folder, 'workspace');
  const root = join(project, '.agents', 'skills');
  const home = join(folder, 'profile');
  const codex = join(home, '.codex');
  mkdirSync(root, {recursive:true});
  mkdirSync(codex, {recursive:true});
  symlinkSync(skill, join(root, 'lister'), process.platform === 'win32' ? 'junction' : 'dir');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(path|systemroot|windir|temp|tmp)$/i.test(k)));
  Object.assign(env, {HOME:home, USERPROFILE:home, CODEX_HOME:codex, LOCALAPPDATA:home, APPDATA:home});
  const child = spawn('codex', ['app-server', '--stdio'], {
    cwd:project, env, windowsHide:true, stdio:['pipe','pipe','ignore'], timeout:20000,
  });
  const closed = once(child, 'close');
  const lines = createInterface({input:child.stdout});
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  try {
    await once(child, 'spawn');
    send({id:1, method:'initialize', params:{clientInfo:{name:'mylister_install_test',version:'1.0.0'}}});
    for await (const line of lines) {
      const {id, result, error} = JSON.parse(line);
      if (id === 1) {
        assert(!error, 'Codex initialization failed');
        send({method:'initialized', params:{}});
        send({id:2, method:'skills/list', params:{cwds:[project],forceReload:true}});
      } else if (id === 2) {
        assert(!error, 'Codex discovery failed');
        const found = result.data[0].skills.filter(s => s.name === 'lister' && s.enabled);
        assert.equal(found.length, 1, 'Expected one active MyLister installation');
        const entry = found[0];
        assert.equal(realpathSync(entry.path), realpathSync(join(skill,'SKILL.md')));
        assert.match(entry.description, /reusable API key/);
        assert.equal(entry.interface?.displayName, 'MyLister');
        assert.match(entry.interface.defaultPrompt, /\$lister/);
        for (const [cwd, script] of [[dirname(entry.path), 'dist/index.js'],
          [project, join(root, 'lister', 'dist', 'index.js')]]) {
          const help = execFileSync(process.execPath, [script,'help'], {
            cwd, env, timeout:10000, encoding:'utf8',
          });
          assert.match(help, /Reusable API key/, 'Discovered client did not run');
        }
        console.log('PASS Codex discovery, prompt and offline help from the discovered package');
        return;
      }
    }
    throw Error('Codex ended before reporting its installed skills');
  } finally {
    lines.close();
    child.stdin.end();
    await closed;
  }
}
