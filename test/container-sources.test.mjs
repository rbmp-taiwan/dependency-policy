import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { bypassRecord, utcDay, yamlRecords } from './helpers/records.mjs';
import { downloads, scanned, scans, trivy, vulnerability } from './helpers/trivy-tool.mjs';

// 輸出取自真實的 Trivy 0.77.0
const failed = (reason) => ({
  code: 1,
  stderr: `2026-12-16T02:12:29Z\tFATAL\tFatal error\trun error: init error: DB error: failed to download vulnerability DB: OCI artifact error: failed to download vulnerability DB: failed to download artifact from mirror.gcr.io/aquasec/trivy-db:2: ${reason}\n`,
});
const repositoryError = (reason) => failed(`OCI repository error: 1 error occurred:\n\t* ${reason}\n\n`);
// 5xx 與 429 這類暫時的錯誤，Trivy 會多包一層
const temporaryError = (...reasons) => ({
  code: 1,
  stderr: `2026-12-16T07:19:39Z\tFATAL\tFatal error\trun error: init error: DB error: failed to download vulnerability DB: OCI artifact error: failed to download vulnerability DB: failed to download artifact from any source: ${reasons.length} error occurred:\n${reasons.map((reason) => `\t* OCI repository error: 1 error occurred:\n\t* ${reason}\n`).join('')}\n\n\n\n`,
});
const manifest = 'GET https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2:';
const outage = temporaryError('GET https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2: unexpected status code 503 Service Unavailable');

const run = (t, { tool, bypass, args = [], files = {}, env }) => runGate(t, {
  args: ['container', '--image', 'app:latest', ...args],
  cwd: createProject(t, { ...(bypass === undefined ? {} : { 'gate-bypass.yaml': bypass }), ...files }),
  tools: { trivy: trivy(tool) },
  env,
});

const bypassed = yamlRecords(bypassRecord('trivy-db', { reason: '官方公告中斷' }));
const vulnerable = scanned(vulnerability('CVE-2026-1001', 'apt'));

test('trivy-db：短暫中斷時重試，成功後照常掃描', (t) => {
  const result = run(t, { tool: { download: [{ ...outage, times: 2 }] } });

  assert.equal(result.code, 0, result.output);
  assert.equal(downloads(result).length, 3);
  assert.equal(scans(result).length, 1);
});

test('trivy-db：重試時換一個來源優先', (t) => {
  const result = run(t, { tool: { download: [outage] } });
  const repositories = downloads(result).map(({ args }) => args[args.indexOf('--db-repository') + 1]);

  // Trivy 遇到 DNS 失敗或連線被拒時不會自己換下一個來源
  assert.deepEqual(repositories.map((value) => value.split(',')[0]), [
    'mirror.gcr.io/aquasec/trivy-db:2',
    'ghcr.io/aquasecurity/trivy-db:2',
    'mirror.gcr.io/aquasec/trivy-db:2',
    'ghcr.io/aquasecurity/trivy-db:2',
  ]);
});

test('trivy-db：重試後仍讀不到時擋下，並指出資料源與原因', (t) => {
  const result = run(t, { tool: { download: [outage] } });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*trivy-db/);
  assert.match(result.output, /503 Service Unavailable/);
  assert.equal(downloads(result).length, 4);
  assert.equal(scans(result).length, 0);
});

test('trivy-db：有相符的繞過紀錄時放行，並印出套用的那一筆', (t) => {
  const result = run(t, { tool: { download: [outage] }, bypass: bypassed });

  assert.equal(result.code, 0, result.output);
  for (const text of ['trivy-db', '官方公告中斷', 'maintainer', utcDay(0), utcDay(3)]) assert.ok(result.output.includes(text), result.output);
  assert.equal(downloads(result).length, 4);
});

test('trivy-db：有繞過紀錄但讀得到漏洞時仍然擋下', (t) => {
  for (const download of [[], [{ ...outage, times: 3 }]]) {
    const result = run(t, { tool: { download, scan: [vulnerable] }, bypass: bypassed });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /CVE-2026-1001/);
  }
});

test('trivy-db：繞過紀錄的 source 不相符時不放行', (t) => {
  const result = run(t, {
    tool: { download: [outage] },
    bypass: yamlRecords(...['npm-advisories', 'npm-signatures', 'node-security-wg'].map((source) => bypassRecord(source))),
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*trivy-db/);
});

test('trivy-db：bypass-file 可以指向其他檔案，空值則完全不理會繞過紀錄', (t) => {
  const tool = { download: [outage] };

  assert.equal(run(t, { tool, files: { 'ops/bypass.yaml': bypassed }, args: ['--bypass-file', 'ops/bypass.yaml'] }).code, 0);
  assert.equal(run(t, { tool, bypass: bypassed, args: ['--bypass-file='] }).code, 1);
});

test('繞過紀錄有問題時，在執行 Trivy 之前擋下', (t) => {
  const result = run(t, { bypass: yamlRecords(bypassRecord('trivy-db', { expires: utcDay(4) })) });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*gate-bypass\.yaml/);
  assert.equal(result.calls.length, 0);
});

for (const [name, response] of Object.entries({
  'HTTP 500': temporaryError(`${manifest} unexpected status code 500 Internal Server Error`),
  'HTTP 503，內容是網頁': temporaryError(`${manifest} unexpected status code 503 Service Unavailable: <html>\n<h1>503</h1>\n</html>`),
  'registry 回報暫停服務': temporaryError(`${manifest} UNAVAILABLE: service unavailable`),
  'HTTP 429': temporaryError(`${manifest} TOOMANYREQUESTS: rate limited`),
  兩個來源都中斷: temporaryError(`${manifest} TOOMANYREQUESTS: rate limited`, `${manifest} unexpected status code 502 Bad Gateway`),
  'DNS 逾時': repositoryError('Get "https://mirror.gcr.io/v2/": dial tcp: lookup mirror.gcr.io on 127.0.0.11:53: read udp 10.0.0.1:5000->127.0.0.11:53: i/o timeout'),
  連線後立刻中斷: repositoryError('Get "https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2": EOF'),
  回應到一半中斷: repositoryError('unexpected EOF'),
  'DNS 失敗': repositoryError('Get "https://mirror.gcr.io/v2/": dial tcp: lookup mirror.gcr.io on 127.0.0.11:53: no such host'),
  連線被拒: repositoryError('Get "https://mirror.gcr.io/v2/": dial tcp [::1]:443: connect: connection refused'),
  下載到一半斷線: failed('oci download error: copy error: read tcp 10.0.0.1:5000->10.0.0.2:443: read: connection reset by peer'),
  傳送請求時斷線: repositoryError('Get "https://mirror.gcr.io/v2/": write tcp 10.0.0.1:5000->10.0.0.2:443: write: broken pipe'),
  回應不是預期的格式: failed("OCI layer error: invalid character 'x' looking for beginning of value"),
})) {
  test(`trivy-db：${name}算讀不到，可以繞過`, (t) => {
    const result = run(t, { tool: { download: [response] }, bypass: bypassed });

    assert.equal(result.code, 0, result.output);
  });
}

const layer = 'oci download error: download error: failed to download /tmp/trivy-1/oci-download-2/db.tar.gz';
for (const [name, response] of Object.entries({
  'HTTP 401': repositoryError(`${manifest} UNAUTHORIZED: authentication required`),
  'HTTP 401，沒有內容': repositoryError(`${manifest} unexpected status code 401 Unauthorized`),
  'HTTP 403': repositoryError(`${manifest} DENIED: denied`),
  'HTTP 404': repositoryError(`${manifest} MANIFEST_UNKNOWN: manifest unknown`),
  'HTTP 404，沒有內容': repositoryError(`${manifest} unexpected status code 404 Not Found`),
  'registry 的未知錯誤': temporaryError(`${manifest} UNKNOWN: internal error`),
  一個來源中斷而另一個拒絕: temporaryError(`${manifest} TOOMANYREQUESTS: rate limited`, `${manifest} UNKNOWN: denied`),
  錯誤內容裡提到中斷: repositoryError(`${manifest} DENIED: connection refused by policy`),
  沒看過的錯誤: failed('something new happened'),
  只說下載失敗: { code: 1, stderr: 'FATAL\tfailed to download vulnerability DB\n' },
  參數錯誤: { code: 1, stderr: 'FATAL\tFatal error\tflag error: unknown flag\n' },
  沒有輸出: { code: 1 },
  快取目錄不能寫: failed(`${layer}: mkdir /.cache: permission denied`),
  快取目錄不存在: failed(`${layer}: mkdir /proc/x: no such file or directory`),
  暫存空間已滿: failed('oci download error: copy error: write /tmp/trivy-1/oci-download-2/db.tar.gz: no space left on device'),
  憑證錯誤: repositoryError('Get "https://mirror.gcr.io/v2/": tls: failed to verify certificate: x509: certificate signed by unknown authority'),
})) {
  test(`trivy-db：${name}不算讀不到，有繞過紀錄也擋下`, (t) => {
    const result = run(t, { tool: { download: [response] }, bypass: bypassed });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /不能繞過/);
    assert.equal(downloads(result).length, 1);
  });
}

const shortTimeout = { GATE_TEST_TRIVY_TIMEOUT_MS: '2000' };

// 連上但不回應時，Trivy 自己的 --timeout 與 SIGTERM 都停不下來
test('trivy-db：下載卡住時中止並重試，成功後照常掃描', (t) => {
  const result = run(t, { env: shortTimeout, tool: { download: [{ hang: true, times: 1 }] } });

  assert.equal(result.code, 0, result.output);
  assert.equal(downloads(result).length, 2);
  assert.match(result.output, /GATE_TEST_TRIVY_TIMEOUT_MS/);
});

// 正式的逾時，只是讓計時器走得比較快
const realTimeout = { NODE_OPTIONS: `--import=${new URL('./helpers/fast-timers.mjs', import.meta.url).href}` };

test('trivy-db：下載卡住算讀不到，可以繞過；沒有繞過紀錄時擋下', (t) => {
  // 前三次是一般的中斷，只讓最後一次卡住，測試才不會太慢
  const tool = { download: [{ ...outage, times: 3 }, { hang: true }] };
  const blocked = run(t, { env: realTimeout, tool });

  assert.equal(blocked.code, 1, blocked.output);
  assert.match(blocked.output, /擋下：.*trivy-db.*中止/);
  const result = run(t, { env: realTimeout, tool, bypass: bypassed });
  assert.equal(result.code, 0, result.output);
});

test('trivy-db：任何一次因為縮短逾時而讀不到時，有繞過紀錄也擋下', (t) => {
  for (const download of [[{ ...outage, times: 3 }, { hang: true }], [{ hang: true, times: 1 }, outage]]) {
    const result = run(t, { env: shortTimeout, tool: { download }, bypass: bypassed });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*trivy-db.*GATE_TEST_TRIVY_TIMEOUT_MS.*不能繞過/);
  }
});

test('trivy-db：縮短逾時但讀不到的原因和逾時無關時，照樣可以繞過', (t) => {
  const result = run(t, { env: { GATE_TEST_TRIVY_TIMEOUT_MS: '60000' }, tool: { download: [outage] }, bypass: bypassed });

  assert.equal(result.code, 0, result.output);
});

test('掃描卡住時中止並擋下，不能繞過', (t) => {
  const result = run(t, { env: shortTimeout, tool: { scan: [{ args: ['image'], hang: true }] }, bypass: bypassed });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*app:latest.*中止/);
});
