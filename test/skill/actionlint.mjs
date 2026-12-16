// 用 actionlint 檢查 skill 範本組合出的 workflow。需要 Docker：
//   node --test test/skill/actionlint.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { composedWorkflows } from '../helpers/skill.mjs';

const IMAGE = 'rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667';

for (const { name, text } of composedWorkflows()) {
  test(name, () => {
    const { error, status, stdout, stderr } = spawnSync('docker', ['run', '--rm', '-i', '--network', 'none', IMAGE, '-no-color', '-'], { input: text, encoding: 'utf8' });
    if (error) throw error;
    assert.equal(status, 0, stdout + stderr);
  });
}
