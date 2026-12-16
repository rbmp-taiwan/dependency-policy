// 在本機執行 composite action：讀 action.yml，照 GitHub runner 的方式代入 inputs 並執行每個步驟。
// 這是模擬，真正的 runner 由 .github/workflows/smoke.yml 的 uses 步驟確認；好處是拿得到完整輸出，也能在本機執行。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../../', import.meta.url));

/** 複製一份 repo，像 runner 下載 action 那樣：和專案目錄無關，也沒有 node_modules。 */
function downloadAction(dir) {
  cpSync(repo, dir, { recursive: true, filter: (path) => !['.git', 'node_modules'].includes(basename(path)) });
}

/** 只支援 ${{ inputs.<名稱> }}，action 用到其他運算式時要在這裡補上。 */
function evaluate(text, inputs) {
  return String(text).replace(/\$\{\{(.*?)\}\}/g, (_, expression) => {
    const name = /^ *inputs\.([\w-]+) *$/.exec(expression)?.[1];
    assert.ok(name !== undefined && Object.hasOwn(inputs, name), `不支援的運算式：${expression}`);
    return inputs[name];
  });
}

/** 經由 action 執行一個案例，回傳 { code, output }。workDir 是可以任意使用的空目錄，cwd 是專案目錄。 */
export function runAction({ entry, inputs: given = {} }, { workDir, cwd }) {
  const actions = join(workDir, 'actions');
  const runnerTemp = join(workDir, 'temp');
  downloadAction(actions);
  mkdirSync(runnerTemp);

  const { inputs: declared, runs } = parse(readFileSync(join(actions, entry, 'action.yml'), 'utf8'));
  for (const name of Object.keys(given)) assert.ok(Object.hasOwn(declared, name), `${entry} action 沒有 ${name} 這個 input`);
  const inputs = Object.fromEntries(Object.entries(declared).map(([name, { default: value = '' }]) => [name, given[name] ?? value]));

  // 步驟寫進這兩個檔案的內容，會改變呼叫端後續步驟的環境
  const exported = ['GITHUB_ENV', 'GITHUB_PATH'].map((name) => [name, join(mkdtempSync(join(workDir, 'exported-')), name)]);
  for (const [, path] of exported) writeFileSync(path, '');
  // 從 npm run 執行時，npm 會把自己的設定放進環境變數
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));

  let code = 0;
  let output = '';
  assert.equal(runs.using, 'composite');
  for (const step of runs.steps) {
    assert.equal(step.shell, 'bash', '只支援 shell: bash 的步驟');
    const script = join(workDir, 'step.sh');
    writeFileSync(script, evaluate(step.run, inputs));
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      env: {
        ...env,
        GITHUB_ACTION_PATH: join(actions, entry),
        RUNNER_TEMP: runnerTemp,
        ...Object.fromEntries(exported),
        ...Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, evaluate(value, inputs)])),
      },
    });
    if (result.error) throw result.error;
    code = result.status;
    output += result.stdout + result.stderr;
    if (code !== 0) break;
  }

  for (const [name, path] of exported) assert.equal(readFileSync(path, 'utf8'), '', `action 寫入了 ${name}，會影響呼叫端後續的步驟`);
  rmSync(actions, { recursive: true, force: true, maxRetries: 5 });
  return { code, output };
}
