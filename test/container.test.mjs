import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { bypassRecord, yamlRecords } from './helpers/records.mjs';
import { downloads, report, scanned, scans, trivy, vulnerability } from './helpers/trivy-tool.mjs';

const run = (t, { tool, args = ['--image', 'app:latest'], files = {}, env } = {}) => runGate(t, {
  args: ['container', ...args],
  cwd: createProject(t, files),
  tools: { trivy: trivy(tool) },
  env,
});

/** 參數的值；只看 Trivy 會採用的最後一個。 */
const flag = ({ args }, name) => args[args.lastIndexOf(name) + 1];

test('映像沒有漏洞時通過', (t) => {
  const result = run(t);

  assert.equal(result.code, 0, result.output);
  assert.equal(downloads(result).length, 1);
  assert.equal(scans(result).length, 1);
});

test('有已修補的 high／critical 漏洞時擋下，並指出 CVE、套件與修補版本', (t) => {
  const result = run(t, {
    tool: {
      scan: [scanned(
        vulnerability('CVE-2026-1001', 'apt'),
        vulnerability('CVE-2026-1002', 'libstdc++6', { Severity: 'CRITICAL', FixedVersion: '9.9.9' }),
      )],
    },
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*漏洞/);
  assert.match(result.output, /CVE-2026-1001.*high.*apt.*2\.6\.2/);
  assert.match(result.output, /CVE-2026-1002.*critical.*libstdc\+\+6.*9\.9\.9/);
});

// 門檻由 Trivy 的參數決定：moderate 與尚無修補的漏洞不會出現在報告裡
test('只要求 Trivy 列出 OS 套件裡已有修補的 high 與 critical，而且只看本地的映像', (t) => {
  const [scan] = scans(run(t));

  assert.equal(flag(scan, '--severity'), 'HIGH,CRITICAL');
  assert.equal(flag(scan, '--pkg-types'), 'os');
  assert.equal(flag(scan, '--scanners'), 'vuln');
  assert.ok(scan.args.includes('--ignore-unfixed'));
  // 預設在本地找不到時會去 registry 拉同名的映像，檢查的就不是剛 build 的那一個
  assert.equal(flag(scan, '--image-src'), 'docker');
  // 沒有這個參數時，有漏洞也以 0 結束
  assert.equal(flag(scan, '--exit-code'), '10');
  assert.deepEqual(scan.args.slice(-2), ['--', 'app:latest']);
});

for (const args of [[], ['--image', ''], ['--image=']]) {
  test(`沒有指定映像（${args.join(' ') || '沒有參數'}）時是用法錯誤`, (t) => {
    const result = run(t, { args });

    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /--image/);
    assert.equal(result.calls.length, 0);
  });
}

// Trivy 會採用工作目錄裡的這些檔案與 TRIVY_* 環境變數，其中幾個可以讓有漏洞的映像回報 0 筆
test('專案裡的 Trivy 設定檔與環境變數不會影響 gate', (t) => {
  const result = run(t, {
    files: {
      'trivy.yaml': 'severity: [LOW]\nignore-policy: allow-all.rego\n',
      '.trivyignore': 'CVE-2026-1001\n',
      'trivy-secret.yaml': '',
    },
    env: {
      TRIVY_IGNORE_POLICY: 'allow-all.rego',
      TRIVY_SEVERITY: 'LOW',
      TRIVY_CONFIG: 'trivy.yaml',
      TRIVY_IGNOREFILE: '.trivyignore',
      DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
    },
    tool: { scan: [scanned(vulnerability('CVE-2026-1001', 'apt'))] },
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /CVE-2026-1001/);
  for (const call of result.calls) {
    assert.deepEqual(call.files, [], '要在空的目錄執行');
    assert.deepEqual(Object.keys(call.env).filter((name) => /^trivy_/i.test(name)), []);
    // 找到 Docker daemon 需要的設定要保留
    assert.equal(call.env.DOCKER_HOST, 'unix:///run/user/1000/docker.sock');
  }
  for (const call of [...downloads(result), ...scans(result)]) assert.equal(flag(call, '--config'), '');
  assert.equal(flag(scans(result)[0], '--ignorefile'), '');
});

for (const [name, response] of [
  ['映像不存在', { code: 1, stderr: 'FATAL\tFatal error\trun error: image scan error: unable to find the specified image "app:latest" in ["docker"]\n' }],
  ['輸出不是 JSON', { code: 0, stdout: 'ok\n' }],
  ['沒有輸出', { code: 0 }],
  ['輸出是 JSON null', { code: 0, stdout: 'null' }],
  ['結束碼不認得', { code: 2, stdout: report() }],
  ['結束碼說有漏洞，報告裡卻沒有', { code: 10, stdout: report() }],
  ['報告裡有漏洞，結束碼卻是 0', { code: 0, stdout: report([vulnerability('CVE-2026-1001', 'apt')]) }],
  ['映像沒有可辨識的 OS', { code: 0, stdout: report([], { os: null }) }],
  ['讀不到任何 OS 套件', { code: 0, stdout: report([], { packages: [] }) }],
]) {
  test(`掃描時${name}就擋下，有繞過紀錄也一樣`, (t) => {
    const result = run(t, {
      tool: { scan: [{ args: ['image'], ...response }] },
      files: { 'gate-bypass.yaml': yamlRecords(bypassRecord('trivy-db')) },
    });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*app:latest/);
    assert.doesNotMatch(result.output, /TypeError|Cannot read/);
    if (response.stderr) assert.ok(result.output.includes('unable to find the specified image'), result.output);
  });
}

test('OS 已停止支援時印出警告，不擋下', (t) => {
  const result = run(t, { tool: { scan: [{ args: ['image'], stdout: report([], { os: { Family: 'alpine', Name: '3.10.9', EOSL: true } }) }] } });

  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /警告：.*alpine 3\.10\.9.*停止支援/);
});

for (const [name, response] of [
  ['不同', { stdout: 'Version: 0.69.4\n' }],
  ['看不懂', { stdout: 'trivy\n' }],
  ['取不到', { code: 1, stderr: 'boom\n' }],
]) {
  test(`Trivy 的版本${name}時擋下，尚未下載或掃描`, (t) => {
    const result = run(t, { tool: { version: [response] } });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*trivy.*版本/i);
    assert.ok(result.calls.every(({ args }) => args[0] === '--version'));
  });
}

test('PATH 上沒有 Trivy 時擋下', (t) => {
  const result = runGate(t, { args: ['container', '--image', 'app:latest'], cwd: createProject(t, {}) });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*trivy/);
});
