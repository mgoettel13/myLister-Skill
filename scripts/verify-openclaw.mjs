// Use a trusted local OpenClaw installation. Never run setup, a Gateway or an agent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

export function verifyOpenClaw(folder, skill) {
  const cli = process.env.MYLISTER_TEST_OPENCLAW;
  assert(cli && isAbsolute(cli), 'Set MYLISTER_TEST_OPENCLAW to the absolute path of openclaw.mjs');
  const home = join(folder, 'openclaw profile');
  const state = join(home, '.openclaw');
  const config = join(state, 'openclaw.json');
  const workspace = join(state, 'workspace');
  const installed = join(workspace, 'skills', 'lister');
  mkdirSync(dirname(installed), {recursive:true});
  const settings = {agents:{defaults:{workspace}}, skills:{load:{extraDirs:[skill]}}};
  writeFileSync(config, JSON.stringify(settings), {flag:'wx'});
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(path|systemroot|windir|comspec)$/i.test(k)));
  Object.assign(env, {
    HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, TEMP:home, TMP:home,
    OPENCLAW_HOME:home, OPENCLAW_STATE_DIR:state, OPENCLAW_CONFIG_PATH:config,
    NO_COLOR:'1', CI:'1',
  });
  const run = (...args) => {
    const result = spawnSync(process.execPath, args, {
      cwd:workspace, env, windowsHide:true, timeout:60000, encoding:'utf8', maxBuffer:4 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'OpenClaw test command failed: ' + result.stderr.slice(-500));
    return result.stdout;
  };
  const lookup = () => JSON.parse(run(cli, 'skills', 'info', 'lister', '--json'));
  const entry = lookup();
  assert.equal(entry.name, 'lister');
  assert.equal(entry.source, 'openclaw-extra');
  assert.equal(entry.eligible, true);
  assert.equal(entry.modelVisible, true);
  assert.equal(entry.userInvocable, true);
  assert.equal(entry.commandVisible, true);
  assert.match(entry.description, /reusable API key/);
  assert.equal(realpathSync(entry.filePath), realpathSync(join(skill, 'SKILL.md')));
  assert.equal(realpathSync(entry.baseDir), realpathSync(skill));
  const help = run(join(entry.baseDir, 'dist', 'index.js'), 'help');
  assert.match(help, /Reusable API key/);
  assert.match(help, /retry selected task/);
  console.log('PASS OpenClaw loaded the installed package directly and ran offline help');
  // A stale workspace skill can shadow the package. Check its path without executing it.
  mkdirSync(installed);
  writeFileSync(join(installed, 'SKILL.md'), '---\nname: lister\ndescription: Older local copy\n---\n# Old copy\n', {flag:'wx'});
  const shadow = lookup();
  assert.equal(shadow.source, 'openclaw-workspace');
  assert.equal(realpathSync(shadow.filePath), realpathSync(join(installed, 'SKILL.md')));
  assert.equal(shadow.description, 'Older local copy');
  console.log('PASS OpenClaw detected an older workspace copy shadowing the package');
  writeFileSync(config, JSON.stringify({...settings, skills:{...settings.skills, entries:{lister:{enabled:false}}}}));
  const disabled = lookup();
  assert.equal(disabled.name, 'lister');
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.eligible, false);
  assert.equal(disabled.modelVisible, false);
  console.log('PASS OpenClaw disabled setting respected');
}
