// Run via npm after building. Optional --keep leaves a clean consumer for the Windows rehearsal.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = realpathSync(tmpdir());
const folder = mkdtempSync(join(root, 'mylister-consumer-'));
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {cwd, encoding: 'utf8'});
try {
  const [pkg] = JSON.parse(npm(process.cwd(), 'pack', '--ignore-scripts', '--json', '--pack-destination', folder));
  const names = pkg.files.map(f => f.path);
  for (const name of ['dist/index.js', 'dist/windows-pairing.js', 'dist/integration.js',
    'skill.json', 'SKILL.md', 'README.md', 'references/agent-installation.md']) assert(names.includes(name), name);
  assert(!names.some(n => /(^|\/)(src|node_modules|\.env[^/]*)\/?|\.test\./.test(n)));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  npm(folder, 'install', '--ignore-scripts', '--include=optional', '--no-audit', '--no-fund', './' + pkg.filename);
  const skill = join(folder, 'node_modules', 'lister-skill');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(path|systemroot|windir|temp|tmp|userprofile|localappdata|home)$/i.test(k)));
  Object.assign(env, {LISTER_ENVIRONMENT:'staging', LISTER_CONFIG_DIR:folder, LISTER_SKILL_STORAGE:'windows'});
  for (const [command, match] of [['connect skill', 'interactive local terminal'], ['show all lists', 'locked'],
    ['show connection status', 'No saved Skill connection']]) {
    const run = spawnSync(process.execPath, [resolve(skill, 'dist/index.js'), command],
      {env, cwd: folder, encoding:'utf8', timeout:15000});
    assert.equal(run.status, 1, command);
    assert(run.stdout.includes(match) || (process.platform === 'win32' && command === 'show connection status'
      && run.stdout.includes('Windows connection')), command);
  }
  console.log('PASS packaged files, isolated install, noninteractive setup and failure status');
  if (process.argv.includes('--keep')) console.log(skill);
} finally {
  if (!process.argv.includes('--keep') && dirname(folder) === root && realpathSync(folder) === folder)
    rmSync(folder, {recursive:true});
}
