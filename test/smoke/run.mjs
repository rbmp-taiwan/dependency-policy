// 用真實工具執行 cases.mjs 的每個案例：node test/smoke/run.mjs <執行方式> [案例名稱…]
// 需要網路；container 案例另外需要 Docker。不在 npm test 裡，因為結果取決於外部服務，也比較慢。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cases } from './cases.mjs';
import { pullImage, writeProject } from './project.mjs';
import { runAction } from './run-action.mjs';
import { runImage } from './run-image.mjs';

/** 執行方式 → (案例, { workDir, cwd }) => { code, output }。每種方式都對照同一份預期結果，所以結論必定相同。 */
const runners = { action: runAction, image: runImage };

const [via, ...selected] = process.argv.slice(2);
const run = runners[via];
const unknown = selected.filter((name) => !Object.hasOwn(cases, name));
if (!run || unknown.length > 0) {
  console.error(`用法：node test/smoke/run.mjs <${Object.keys(runners).join('|')}> [${Object.keys(cases).join('|')}]…`);
  process.exit(2);
}

for (const [name, smokeCase] of Object.entries(cases)) {
  if (selected.length > 0 && !selected.includes(name)) continue;
  test(`${name}（經 ${via}）`, async (t) => {
    const workDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gate-smoke-')));
    t.after(() => rm(workDir, { recursive: true, force: true, maxRetries: 5 }));
    const cwd = join(workDir, 'project');
    mkdirSync(cwd);
    writeProject(cwd, smokeCase);
    pullImage(smokeCase);

    const { code, output } = run(smokeCase, { workDir, cwd });

    const { expected } = smokeCase;
    assert.equal(code, expected.code, `結束碼是 ${code}，預期 ${expected.code}。輸出：\n${output}`);
    for (const text of expected.output) assert.ok(output.includes(text), `輸出裡沒有「${text}」：\n${output}`);
  });
}
