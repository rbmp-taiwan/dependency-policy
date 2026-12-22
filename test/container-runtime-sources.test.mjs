import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { blockedLines, createProject, runGate } from './helpers/gate.mjs';
import { advisory, imageWithoutNode, nodeImage, releases, schedule, securityWg, serveNodeData, tarball } from './helpers/node-runtime.mjs';
import { bypassRecord, utcDay, yamlRecords } from './helpers/records.mjs';
import { scanned, trivy, vulnerability } from './helpers/trivy-tool.mjs';

const cve = 'CVE-2026-143941';
const outage = { status: 503 };
const vulnerable = securityWg({ 226: advisory([cve]) });
const bypassed = yamlRecords(bypassRecord('node-security-wg', { reason: 'GitHub 公告中斷' }));

async function run(t, { data, docker = nodeImage('v24.23.0'), tool, bypass, args = [], files = {}, env } = {}) {
  const server = await serveNodeData(t, data);
  const result = runGate(t, {
    args: ['container', '--image', 'app:latest', '--runtime', 'node', ...args],
    cwd: createProject(t, { ...(bypass === undefined ? {} : { 'gate-bypass.yaml': bypass }), ...files }),
    tools: { trivy: trivy(tool), docker },
    env: { ...server.env, ...env },
  });
  return { ...result, requests: server.requests };
}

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

test('node-security-wg：短暫中斷時重試，成功後照常檢查', async (t) => {
  const result = await run(t, { data: { advisories: [{ ...outage, times: 2 }] } });

  assertPassed(result);
  assert.equal(result.requests().length, 3);
});

test('node-security-wg：重試後仍讀不到時擋下，並指出資料源與原因', async (t) => {
  const result = await run(t, { data: { advisories: [outage] } });

  assertBlocked(result, /node-security-wg/, /503/);
  assert.equal(result.requests().length, 4);
});

test('node-security-wg：有相符的繞過紀錄時放行，並印出套用的那一筆', async (t) => {
  const result = await run(t, { data: { advisories: [outage] }, bypass: bypassed });

  assertPassed(result);
  for (const text of ['node-security-wg', 'GitHub 公告中斷', 'maintainer', utcDay(0), utcDay(3)]) assert.ok(result.output.includes(text), result.output);
  assert.equal(result.requests().length, 4);
});

test('node-security-wg：有繞過紀錄但讀得到漏洞時仍然擋下', async (t) => {
  for (const advisories of [[vulnerable], [{ ...outage, times: 3 }, vulnerable]]) {
    assertBlocked(await run(t, { data: { advisories }, bypass: bypassed }), new RegExp(cve));
  }
});

test('node-security-wg：繞過紀錄的 source 不相符時不放行', async (t) => {
  const bypass = yamlRecords(...['npm-advisories', 'npm-signatures', 'trivy-db'].map((source) => bypassRecord(source)));

  assertBlocked(await run(t, { data: { advisories: [outage] }, bypass }), /node-security-wg/);
});

test('node-security-wg：bypass-file 是空值時不理會繞過紀錄', async (t) => {
  assertBlocked(await run(t, { data: { advisories: [outage] }, bypass: bypassed, args: ['--bypass-file='] }), /node-security-wg/);
});

for (const [name, ...advisories] of [
  ['HTTP 429', { status: 429 }],
  ['下載到一半斷線', { disconnect: true }],
  // 只讓最後一次卡住，測試才不會太慢
  ['連上但不回應', { ...outage, times: 3 }, { hang: true }],
]) {
  test(`node-security-wg：${name}算讀不到，可以繞過`, async (t) => {
    // 正式的逾時，只是讓計時器走得比較快
    const env = { NODE_OPTIONS: `--import=${new URL('./helpers/fast-timers.mjs', import.meta.url).href}` };

    assertPassed(await run(t, { data: { advisories }, bypass: bypassed, env }));
  });
}

test('node-security-wg：任何一次因為縮短逾時而讀不到時，有繞過紀錄也擋下', async (t) => {
  const env = { GATE_TEST_DOWNLOAD_TIMEOUT_MS: '500' };
  for (const advisories of [[{ hang: true }], [{ hang: true, times: 1 }, outage]]) {
    assertBlocked(await run(t, { data: { advisories }, bypass: bypassed, env }), /node-security-wg.*GATE_TEST_DOWNLOAD_TIMEOUT_MS.*不能繞過/);
  }
  // 和逾時無關的中斷不受影響
  assertPassed(await run(t, { data: { advisories: [outage] }, bypass: bypassed, env: { GATE_TEST_DOWNLOAD_TIMEOUT_MS: '30000' } }));
});

test('node-security-wg：連線被拒算讀不到，可以繞過', async (t) => {
  // 取得一個剛關閉、沒有人在聽的 port
  const closed = createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const env = { GATE_TEST_NODE_DATA_ORIGIN: `http://127.0.0.1:${closed.address().port}` };
  closed.close();
  await once(closed, 'close');

  assertPassed(await run(t, { env, bypass: bypassed }));
  assertBlocked(await run(t, { env }), /node-security-wg/);
});

const broken = (overrides) => securityWg({ 226: advisory([cve], overrides) });
for (const [name, reply] of Object.entries({
  'HTTP 404': { status: 404 },
  '不是 gzip': { body: '<html>ok</html>' },
  'tar 不完整': { body: tarball({}).subarray(0, 60) },
  沒有漏洞資料: { body: tarball({ 'security-wg-main/README.md': 'hi' }) },
  漏洞資料太少: securityWg({}, { count: 150 }),
  其中一筆不是JSON: securityWg({ 226: '{' }),
  其中一筆是null: securityWg({ 226: 'null' }),
  '缺少 cve': broken({ cve: undefined }),
  'cve 不是陣列': broken({ cve: cve }),
  '缺少 vulnerable': broken({ vulnerable: undefined }),
  'vulnerable 無法解析': broken({ vulnerable: 'all versions' }),
  // semver 把空字串當成所有版本，等於全部都已修補
  'patched 是空字串': broken({ patched: '' }),
  'vulnerable 是空字串': broken({ vulnerable: ' ' }),
  'cve 裡不是字串': broken({ cve: [null] }),
  'affectedEnvironments 是空陣列': broken({ affectedEnvironments: [] }),
  'patched 無法解析': broken({ patched: 'none' }),
  '缺少 severity': broken({ severity: undefined }),
  '缺少 affectedEnvironments': broken({ affectedEnvironments: undefined }),
  'affectedEnvironments 不是陣列': broken({ affectedEnvironments: 'all' }),
})) {
  test(`node-security-wg：${name}時無法判斷，有繞過紀錄也擋下，而且不重試`, async (t) => {
    const result = await run(t, { data: { advisories: [reply] }, bypass: bypassed });

    assertBlocked(result, /不能繞過/);
    assert.equal(result.requests().length, 1);
  });
}

test('有問題的那一筆漏洞資料會指出編號', async (t) => {
  assertBlocked(await run(t, { data: { advisories: [broken({ vulnerable: 'all versions' })] } }), /226.*vulnerable/);
});

test('位址覆寫會印在 log，而且只接受本機', async (t) => {
  assert.match((await run(t)).output, /測試用的覆寫生效：GATE_TEST_NODE_DATA_ORIGIN=http:\/\/127\.0\.0\.1/);

  // 參數有誤，所以不會真的連到外部
  const rejected = await run(t, { args: ['--runtime', 'python'], env: { GATE_TEST_NODE_DATA_ORIGIN: 'http://example.com' } });
  assert.match(rejected.output, /GATE_TEST_NODE_DATA_ORIGIN=http:\/\/example\.com.*不採用/);
});

// OS 套件與 runtime 的結果一次列齊
const osVulnerable = { scan: [scanned(vulnerability('CVE-2026-1001', 'apt'))] };

test('OS 套件與 runtime 都有漏洞時一次列出', async (t) => {
  assertBlocked(await run(t, { tool: osVulnerable, data: { advisories: [vulnerable] } }), /CVE-2026-1001/, new RegExp(cve));
});

test('OS 套件與 runtime 都擋下時，兩段原因各自以 [gate] 開頭，明細不加', async (t) => {
  const result = await run(t, { tool: osVulnerable, data: { advisories: [vulnerable] } });

  assert.equal(result.code, 1, result.output);
  const lines = blockedLines(result, 'container');
  assert.equal(lines.length, 2, result.output);
  assert.match(lines[0], /映像 app:latest 的 OS 套件：1 筆/);
  assert.match(lines[1], /映像 app:latest 的 Node runtime：1 筆/);
  assert.match(result.output, /^  - CVE-2026-1001（high）/m);
  assert.match(result.output, new RegExp(`^  - ${cve}（high）`, 'm'));
});

test('一項檢查失敗、另一項有漏洞時，兩段原因各自以 [gate] 開頭', async (t) => {
  const result = await run(t, { tool: osVulnerable, data: { advisories: [outage] } });

  assert.equal(result.code, 1, result.output);
  const lines = blockedLines(result, 'container');
  assert.equal(lines.length, 2, result.output);
  assert.match(lines[0], /OS 套件：1 筆/);
  assert.match(lines[1], /node-security-wg/);
});

const noDatabase = { download: [{ code: 1, stderr: 'FATAL\tFatal error\trun error: init error: DB error: failed to download vulnerability DB: OCI artifact error: failed to download vulnerability DB: failed to download artifact from any source: 1 error occurred:\n\t* OCI repository error: 1 error occurred:\n\t* GET https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2: unexpected status code 503 Service Unavailable\n' }] };
for (const [name, tool, pattern] of [
  ['讀不到 trivy-db', noDatabase, /trivy-db/],
  ['Trivy 的版本不對', { version: [{ stdout: 'Version: 0.1.0\n' }] }, /0\.1\.0/],
  ['無法掃描 OS 套件', { scan: [{ args: ['image'], code: 1, stderr: 'boom\n' }] }, /boom/],
]) {
  test(`${name}時仍檢查 runtime，並列出查到的漏洞`, async (t) => {
    assertBlocked(await run(t, { tool, data: { advisories: [vulnerable] } }), pattern, new RegExp(cve));
    assertBlocked(await run(t, { tool }), pattern);
  });
}

test('繞過 trivy-db 時仍檢查 runtime', async (t) => {
  const bypass = yamlRecords(bypassRecord('trivy-db'));

  assertBlocked(await run(t, { tool: noDatabase, data: { advisories: [vulnerable] }, bypass }), new RegExp(cve));
  assertPassed(await run(t, { tool: noDatabase, bypass }));
});

for (const [name, overrides, pattern] of [
  ['讀不到 node-security-wg', { data: { advisories: [outage] } }, /node-security-wg/],
  ['映像裡找不到 Node', { docker: imageWithoutNode }, /找不到 Node/],
]) {
  test(`${name}時仍列出 OS 套件的漏洞`, async (t) => {
    assertBlocked(await run(t, { tool: osVulnerable, ...overrides }), /CVE-2026-1001/, pattern);
  });
}

// 以下只警告，不影響結束碼
const newer = releases(['v24.24.1', false], ['v24.24.0', true], ['v24.23.0', true], ['v26.15.0', true]);

test('同一 major 已有更新的安全版時警告，不擋下', async (t) => {
  const result = await run(t, { data: { releases: [newer] } });

  assertPassed(result);
  assert.match(result.output, /警告：.*24\.23\.0.*24\.24\.0.*2026-12-07/);
});

test('更新的版本不是安全版，或安全版屬於其他 major 時不警告', async (t) => {
  for (const version of ['v24.24.0', 'v24.24.1']) {
    const result = await run(t, { data: { releases: [newer] }, docker: nodeImage(version) });

    assertPassed(result);
    assert.doesNotMatch(result.output, /警告/);
  }
});

test('已停止支援的 major 只警告，不擋下；停止支援的前一天還不警告', async (t) => {
  const result = await run(t, { data: { schedule: [schedule({ 24: utcDay(0) })] } });

  assertPassed(result);
  assert.match(result.output, new RegExp(`警告：.*Node 24.*${utcDay(0)}.*停止支援`));
  assert.doesNotMatch((await run(t, { data: { schedule: [schedule({ 24: utcDay(1) })] } })).output, /警告/);
});

test('支援時程裡沒有這個 major 時警告，不擋下', async (t) => {
  const result = await run(t, { data: { schedule: [schedule({ 26: utcDay(900) })] } });

  assertPassed(result);
  assert.match(result.output, /警告：.*Node 24.*時程/);
});

test('有警告時，漏洞照樣擋下', async (t) => {
  const result = await run(t, { data: { advisories: [vulnerable], releases: [newer], schedule: [schedule({ 24: utcDay(0) })] } });

  assertBlocked(result, new RegExp(cve));
  assert.match(result.output, /警告：.*24\.24\.0/);
  assert.match(result.output, /警告：.*停止支援/);
});

test('繞過 node-security-wg 時仍印出警告', async (t) => {
  const result = await run(t, { data: { advisories: [outage], releases: [newer] }, bypass: bypassed });

  assertPassed(result);
  assert.match(result.output, /警告：.*24\.24\.0/);
});

for (const [name, reply] of Object.entries({
  'HTTP 503': outage,
  'HTTP 404': { status: 404 },
  連上但不回應: { hang: true },
  '不是 JSON': { body: '<html>' },
  'JSON null': { body: 'null' },
  格式不同: { body: '[{}, {"v24": 1}]' },
  欄位的型別不同: { body: '{"v24": {"end": 5}}' },
})) {
  test(`警告所需的資料${name}時不擋，並說明沒有確認`, async (t) => {
    const result = await run(t, { data: { releases: [reply], schedule: [reply] }, env: { GATE_TEST_DOWNLOAD_TIMEOUT_MS: '500' } });

    assertPassed(result);
    assert.match(result.output, /無法確認.*安全版/);
    assert.match(result.output, /無法確認.*停止支援/);
  });
}
