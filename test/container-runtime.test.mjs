import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { advisory, distrolessImage, imageWithoutNode, nodeImage, securityWg, serveNodeData } from './helpers/node-runtime.mjs';
import { bypassRecord, utcDay, yamlRecords } from './helpers/records.mjs';
import { trivy } from './helpers/trivy-tool.mjs';

const cve = 'CVE-2026-143941';

/** 執行 gate 並帶 --runtime node。data 是官方資料的回應，docker 是映像，tool 是 Trivy 的覆寫。 */
async function run(t, { data, docker = nodeImage('v24.23.0'), tool, args = ['--runtime', 'node'], files = {}, env } = {}) {
  const server = await serveNodeData(t, data);
  const result = runGate(t, {
    args: ['container', '--image', 'app:latest', ...args],
    cwd: createProject(t, files),
    tools: { trivy: trivy(tool), docker },
    env: { ...server.env, ...env },
  });
  return { ...result, requests: server.requests, dockerCalls: result.calls.filter((call) => call.tool === 'docker') };
}

const vulnerable = { advisories: [securityWg({ 226: advisory([cve]) })] };

function assertPassed(result) {
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /TypeError|Cannot read/);
}

/** 擋下，而且擋下的訊息符合每一個 pattern。 */
function assertBlocked(result, ...patterns) {
  assert.equal(result.code, 1, result.output);
  const start = result.output.indexOf('擋下：');
  assert.notEqual(start, -1, result.output);
  for (const pattern of patterns) assert.match(result.output.slice(start), pattern);
  assert.doesNotMatch(result.output, /TypeError|Cannot read/);
}

test('受影響的 Node 版本擋下，並指出漏洞、嚴重度、版本與修補版本', async (t) => {
  assertBlocked(await run(t, { data: vulnerable }), new RegExp(`${cve}.*high.*node 24\\.23\\.0.*\\^24\\.24\\.0`));
});

test('已修補的 Node 版本通過', async (t) => {
  const result = await run(t, { data: vulnerable, docker: nodeImage('v24.24.0') });

  assertPassed(result);
  assert.doesNotMatch(result.output, new RegExp(cve));
});

for (const args of [[], ['--runtime', ''], ['--runtime=']]) {
  test(`沒有指定 runtime（${args.join(' ') || '沒有參數'}）時不檢查`, async (t) => {
    const result = await run(t, { data: vulnerable, args });

    assertPassed(result);
    assert.equal(result.dockerCalls.length, 0);
    assert.equal(result.requests().length, 0);
  });
}

for (const runtime of ['python', 'Node', 'toString']) {
  test(`runtime 是不支援的「${runtime}」時失敗，尚未開始檢查`, async (t) => {
    const result = await run(t, { args: ['--runtime', runtime] });

    assert.equal(result.code, 2, result.output);
    assert.match(result.output, new RegExp(`--runtime.*${runtime}.*node`));
    assert.equal(result.calls.length, 0);
  });
}

test('distroless 沒有 shell，node 也不在 PATH 上，仍然讀得到版本', async (t) => {
  assertBlocked(await run(t, { data: vulnerable, docker: distrolessImage('v24.23.0') }), new RegExp(cve));
  assertPassed(await run(t, { data: vulnerable, docker: distrolessImage('v24.24.0') }));
});

test('讀取版本時不拉取映像、不連網、不寫入，也不受映像的 NODE_OPTIONS 影響', async (t) => {
  const { dockerCalls } = await run(t, { docker: distrolessImage('v24.24.0') });

  assert.equal(dockerCalls.length, 2);
  for (const { args } of dockerCalls) {
    const options = args.slice(0, args.indexOf('app:latest'));
    for (const option of ['--rm', '--read-only']) assert.ok(options.includes(option), option);
    for (const [name, value] of [['--pull', 'never'], ['--network', 'none'], ['--env', 'NODE_OPTIONS=']]) {
      assert.equal(options[options.indexOf(name) + 1], value, name);
    }
  }
});

for (const [name, docker, pattern] of [
  ['映像裡找不到 Node', imageWithoutNode, /找不到 Node/],
  ['映像不存在', [{ args: ['run'], code: 125, stderr: 'docker: Error response from daemon: No such image: app:latest\n' }], /No such image/],
  ['Node 執行失敗', [{ args: ['run'], code: 1, stderr: 'illegal instruction\n' }], /illegal instruction/],
  ['沒有輸出', [{ args: ['run'] }], /版本/],
  ['輸出不是版本', [{ args: ['run'], stdout: 'hello\n' }], /hello/],
  // 測試版不符合 24.x 這種範圍，會變成 0 筆漏洞
  ['是測試版', nodeImage('v24.23.0-nightly20261101abcdef'), /v24\.23\.0-nightly/],
]) {
  test(`${name}時擋下，有繞過紀錄也一樣`, async (t) => {
    const result = await run(t, { docker, files: { 'gate-bypass.yaml': yamlRecords(bypassRecord('node-security-wg')) } });

    assertBlocked(result, /app:latest/, pattern);
  });
}

test('只有第一個位置找不到 Node 時才試下一個，其他失敗直接擋下', async (t) => {
  const result = await run(t, { docker: [{ args: ['run'], includes: ['node'], code: 1, stderr: 'boom\n' }, ...nodeImage('v24.24.0'), { args: ['run'], stdout: 'v24.24.0\n' }] });

  assertBlocked(result, /boom/);
  assert.equal(result.dockerCalls.length, 1);
});

test('docker 卡住時中止並擋下', async (t) => {
  assertBlocked(await run(t, { docker: [{ args: ['run'], hang: true }], env: { GATE_TEST_DOCKER_TIMEOUT_MS: '1500' } }), /app:latest.*中止/);
});

// 嚴重度與平台的值取自真實資料
for (const [name, overrides] of [
  ['嚴重度是 medium', { severity: 'medium' }],
  ['嚴重度是 low', { severity: 'low' }],
  ['只影響 Windows', { affectedEnvironments: ['win32'] }],
  ['只影響 macOS 與 Windows', { affectedEnvironments: ['darwin', 'win32'] }],
  ['只影響其他 major', { vulnerable: '22.x', patched: '^22.24.0' }],
]) {
  test(`${name}的漏洞不擋`, async (t) => {
    const result = await run(t, { data: { advisories: [securityWg({ 226: advisory([cve], overrides) })] } });

    assertPassed(result);
    assert.doesNotMatch(result.output, new RegExp(cve));
  });
}

for (const [name, overrides, severity] of [
  ['嚴重度是 critical', { severity: 'critical' }, 'critical'],
  // 無法判斷嚴重度時當成 high，不默默放行
  ['嚴重度是 unknown', { severity: 'unknown' }, 'high'],
  ['嚴重度是不認得的值', { severity: 'severe' }, 'high'],
  ['平台包含 Linux', { affectedEnvironments: ['darwin', 'linux'] }, 'high'],
  ['範圍開頭有空白', { vulnerable: ' ^24.22.2' }, 'high'],
  ['沒有寫修補版本', { patched: undefined }, 'high'],
  ['沒有說明', { overview: undefined, ref: undefined }, 'high'],
]) {
  test(`${name}的漏洞擋下`, async (t) => {
    const result = await run(t, { data: { advisories: [securityWg({ 226: advisory([cve], overrides) })] } });

    assertBlocked(result, new RegExp(`${cve}（${severity}）`));
    assert.doesNotMatch(result.output, /undefined/);
  });
}

test('一筆資料有多個 CVE 時各列一筆，重複的 CVE 只列一次並採用較高的嚴重度', async (t) => {
  const result = await run(t, {
    data: { advisories: [securityWg({ 226: advisory([cve, 'CVE-2026-143942']), 227: advisory([cve], { severity: 'critical' }) })] },
  });

  assertBlocked(result, /2 筆/, new RegExp(`${cve}（critical）`), /CVE-2026-143942（high）/);
});

const allow = (overrides = {}) => ({
  '.trivyignore.yaml': `vulnerabilities:\n${yamlRecords({
    id: cve, statement: '等基底映像更新', severity: 'high', added: utcDay(0), expired_at: utcDay(30), purls: '[pkg:generic/node]', ...overrides,
  })}`,
});

test('標明 pkg:generic/node 的有效例外放行，並印出放行了什麼', async (t) => {
  const result = await run(t, { data: vulnerable, files: allow() });

  assertPassed(result);
  assert.match(result.output, new RegExp(`例外放行 ${cve}.*node 24\\.23\\.0.*${utcDay(30)}`));
});

test('例外可以只放行指定的 Node 版本', async (t) => {
  assertPassed(await run(t, { data: vulnerable, files: allow({ purls: '[pkg:generic/node@24.23.0]' }) }));
  assertBlocked(await run(t, { data: vulnerable, files: allow({ purls: '[pkg:generic/node@24.22.0]' }) }), new RegExp(cve));
});

for (const purls of [undefined, '[pkg:deb/debian/node]', '[pkg:npm/node]']) {
  test(`purls 是 ${purls} 的條目只用在 OS 套件，不放行 runtime`, async (t) => {
    const result = await run(t, { data: vulnerable, files: allow({ purls }) });

    assertBlocked(result, new RegExp(`${cve}.*node 24\\.23\\.0`));
  });
}

test('沒有 CVE 的漏洞以 NSWG-COR-<n> 為 ID，可以檢出也可以列入例外', async (t) => {
  const data = { advisories: [securityWg({ 230: advisory([]) })] };

  assertBlocked(await run(t, { data }), /NSWG-COR-230.*high/);
  assertPassed(await run(t, { data, files: allow({ id: 'NSWG-COR-230' }) }));
  assertBlocked(await run(t, { data, files: allow({ id: 'NSWG-COR-23' }) }), /NSWG-COR-230/);
});
