// 部署到 VM 的範本：用替身執行 SSH 那一步，確認 VM 上的腳本完整執行，失敗時也會讓部署失敗。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { createProject, installStubs, readCalls } from '../helpers/gate.mjs';
import { readSkillFile, render } from '../helpers/skill.mjs';

const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';

// 和真正的 ssh 一樣：其餘的參數接成一個字串交給 VM 的 shell，stdin 原樣轉過去
const ssh = '#!/bin/sh\nwhile [ "$1" = -i ]; do shift 2; done\nshift\nexec sh -c "$*"\n';

/** 執行範本的 SSH 步驟。release 是代入 __RELEASE_COMMANDS__ 的指令。 */
function deploy(t, release, { checkoutCode = 0 } = {}) {
  const [, indent] = /^( *)__RELEASE_COMMANDS__$/m.exec(readSkillFile('templates/common/deploy-vm.yml'));
  const text = readSkillFile('templates/common/deploy-vm.yml')
    .replace('__RELEASE_COMMANDS__', () => release.join(`\n${indent}`))
    .replace('__APP_DIR__', '.');
  const { run } = parse(render(text)).jobs.deploy.steps.find((step) => step.run?.includes('ssh '));
  const stubs = installStubs(t, { git: [{ args: ['fetch'] }, { args: ['checkout'], code: checkoutCode }], install: [{}], ssh: [] });
  writeFileSync(join(stubs, 'ssh'), ssh);
  // Git Bash 會把自己的 git 與 ssh 排到 PATH 最前面，所以在腳本裡再加一次替身。
  // install 換成替身：Windows 的暫存目錄不能改權限
  const cwd = createProject(t, { 'step.sh': `PATH="$(cd "$STUBS" && pwd):$PATH"\n${run}`, '.ssh/known_hosts': '' });
  const env = { ...process.env, STUBS: stubs, HOME: cwd, GITHUB_SHA: 'abc123', SSH_PRIVATE_KEY: 'key', SSH_KNOWN_HOSTS: 'hosts', SSH_TARGET: 'deploy@vm' };
  const { error, status, stdout, stderr } = spawnSync(bash, ['-e', 'step.sh'], { cwd, env, encoding: 'utf8' });
  if (error) throw error;
  const read = (name) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : undefined);
  return { status, output: stdout + stderr, read, git: readCalls(stubs).filter(({ tool }) => tool === 'git').map(({ args }) => args) };
}

describe('部署到 VM 的步驟', () => {
  test('取出 gate 檢查過的 commit，再執行部署指令', (t) => {
    const { status, output, read, git } = deploy(t, ['echo done > finished']);
    assert.equal(status, 0, output);
    assert.deepEqual(git, [['fetch', 'origin', 'abc123'], ['checkout', '--detach', 'abc123']]);
    assert.equal(read('finished'), 'done\n');
  });

  // docker run -i、docker compose exec、ssh 都會讀 stdin
  test('部署指令讀取 stdin 時，後面的指令照常執行', (t) => {
    const { status, output, read } = deploy(t, ['cat > received', 'echo done > finished']);
    assert.equal(status, 0, output);
    assert.equal(read('received'), '');
    assert.equal(read('finished'), 'done\n');
  });

  test('取不出 commit 或部署指令失敗時，步驟失敗，不再往下執行', (t) => {
    for (const { status, read } of [deploy(t, ['echo done > finished'], { checkoutCode: 1 }), deploy(t, ['false', 'echo done > finished'])]) {
      assert.notEqual(status, 0);
      assert.equal(read('finished'), undefined);
    }
  });
});
