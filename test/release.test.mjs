// 發布前的版本檢查：以子行程執行，只看結束碼與輸出。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../release/check-version.mjs', import.meta.url));

function checkVersion(t, tag, skillVersion) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = join(dir, 'SKILL.md');
  writeFileSync(skill, `---\nname: dependency-policy\nmetadata:\n  version: ${skillVersion}\n---\n\n# 內文\n`);
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, tag, skill], { encoding: 'utf8' });
  return { code: status, output: stdout + stderr };
}

for (const version of ['1.0.0', '1.2.3-rc.1']) {
  test(`tag 與 skill 都是 ${version} 時可以發布`, (t) => {
    const { code, output } = checkVersion(t, `v${version}`, version);
    assert.equal(code, 0, output);
  });
}

for (const [tag, skillVersion] of [['v1.0.1', '1.0.0'], ['v1.0.0', '1.0.0-rc.1'], ['v1.0.0-rc.2', '1.0.0-rc.1'], ['v1.0.0', '']]) {
  test(`tag ${tag} 與 skill 的「${skillVersion}」不一致時擋下，並指出兩邊的版本`, (t) => {
    const { code, output } = checkVersion(t, tag, skillVersion);
    assert.equal(code, 1, output);
    assert.ok(output.includes(tag) && output.includes('SKILL.md'), output);
  });
}

// skill 寫成同樣的內容，確認擋下的原因是格式而不是不一致
for (const tag of ['1.0.0', 'v1.0', 'v01.0.0', 'v1.0.0+build', 'v1.0.0-', 'vnext', 'v']) {
  test(`tag ${tag} 的格式不對時擋下`, (t) => {
    const { code, output } = checkVersion(t, tag, tag.replace(/^v/, ''));
    assert.equal(code, 1, output);
    assert.match(output, /格式/);
  });
}

test('repo 裡的 SKILL.md 讀得到版本', () => {
  const { status, stderr } = spawnSync(process.execPath, [script, 'v0.0.0'], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stderr, /記載的是 v\d+\.\d+\.\d+/);
});
