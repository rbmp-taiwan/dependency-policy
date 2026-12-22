import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { auditCi, auditReport, lockedLodash, lodash, lodashDist, npm, npmProject, packument, registry, steps } from './helpers/npm-tools.mjs';
import { serveRegistry } from './helpers/registry.mjs';
import { bypassRecord as record, utcDay, yamlRecords as bypassYaml } from './helpers/records.mjs';

const json = (value) => ({ stdout: JSON.stringify(value), code: 1 });

// 輸出取自真實的 npm 12.2.3
const sources = {
  'npm-advisories': {
    args: ['audit', '--json'],
    outage: json({ message: '503 Service Unavailable - POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', statusCode: 503 }),
    finding: json(JSON.parse(auditReport({ lodash: { severity: 'critical' } }))),
    failure: /擋下：漏洞檢查未通過/,
    unavailable: {
      'HTTP 500': json({ message: '500 Internal Server Error - POST https://registry.npmjs.org/', statusCode: 500 }),
      'HTTP 429': json({ message: '429 Too Many Requests - POST https://registry.npmjs.org/', statusCode: 429 }),
      逾時: json({ message: 'network timeout at: https://registry.npmjs.org/', error: { summary: '', detail: '' } }),
      斷線: json({ message: 'request to https://registry.npmjs.org/ failed, reason: socket hang up', error: {} }),
      'DNS 失敗': json({ message: 'request to https://registry.npmjs.org/ failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org', error: {} }),
      連線被拒: json({ message: 'request to https://registry.npmjs.org/ failed, reason: connect ECONNREFUSED 127.0.0.1:443', error: {} }),
      '內容不是 JSON': json({ message: 'invalid json response body at https://registry.npmjs.org/ reason: Unexpected token', error: {} }),
    },
    undetermined: {
      'HTTP 401': json({ message: '401 Unauthorized - POST https://registry.npmjs.org/', statusCode: 401 }),
      'HTTP 404': json({ message: '404 Not Found - POST https://registry.npmjs.org/', statusCode: 404 }),
      憑證錯誤: json({ message: 'request to https://registry.npmjs.org/ failed, reason: self-signed certificate', error: {} }),
      'npm 版本不符': json({ error: { code: 'EBADDEVENGINES', summary: 'The developer of this package has specified the following through devEngines' } }),
      沒有輸出: { code: 1 },
      看不懂的輸出: { stdout: '503 Service Unavailable', code: 1 },
      '格式不同的 JSON': { stdout: '{}', code: 0 },
      'JSON null': { stdout: 'null', code: 1 },
    },
  },
  'npm-signatures': {
    args: ['audit', 'signatures'],
    outage: json({ error: { code: 'E503', summary: '503 Service Unavailable - GET https://registry.npmjs.org/lodash', detail: '' } }),
    finding: json({ invalid: [{ name: 'lodash', version: '4.17.11', code: 'EINTEGRITYSIGNATURE' }], missing: [] }),
    failure: /擋下：簽章驗證未通過/,
    unavailable: {
      'HTTP 429': json({ error: { code: 'E429', summary: '429 Too Many Requests' } }),
      逾時: json({ error: { code: 'FETCH_ERROR', summary: 'network timeout at: https://registry.npmjs.org/lodash' } }),
      斷線: json({ error: { code: 'ECONNRESET', summary: 'socket hang up' } }),
      'DNS 失敗': json({ error: { code: 'ENOTFOUND', summary: 'getaddrinfo ENOTFOUND registry.npmjs.org' } }),
      'Sigstore 連不上': json({ error: { summary: 'fetch failed', detail: 'connect ECONNREFUSED 127.0.0.1:443' } }),
      'Sigstore 回 HTTP 錯誤': json({ error: { summary: 'Failed to download', detail: '' } }),
      'Sigstore 逾時': { stderr: 'npm error code 23\nnpm error The operation was aborted due to timeout\n', code: 1 },
    },
    undetermined: {
      'HTTP 404': json({ error: { code: 'E404', summary: '404 Not Found' } }),
      找不到公鑰: json({ error: { code: 'EMISSINGSIGNATUREKEY', summary: 'lodash@4.17.11 has a registry signature but no corresponding public key can be found' } }),
      'Sigstore 憑證錯誤': json({ error: { summary: 'fetch failed', detail: 'self-signed certificate' } }),
      沒有安裝依賴: json({ error: { summary: 'found no dependencies to audit that were installed from a supported registry', detail: '' } }),
      沒有輸出: { code: 1 },
      看不懂的輸出: { stdout: 'fetch failed', code: 1 },
      '沒有問題卻以失敗結束': json({ invalid: [], missing: [] }),
    },
  },
};

/** responses 是 npm 替身的覆寫；bypass 是 gate-bypass.yaml 的內容，undefined 表示沒有這個檔案；registry 見 runGate。 */
function run(t, { responses = [], auditCiResponses = [], bypass, args = [], files = {}, env, registry: registryReplies }) {
  return runGate(t, {
    args: ['npm', ...args],
    cwd: createProject(t, { ...npmProject, ...(bypass === undefined ? {} : { 'gate-bypass.yaml': bypass }), ...files }),
    tools: { npm: npm(...responses), 'audit-ci': auditCi(...auditCiResponses) },
    registry: registryReplies,
    env,
  });
}

const callsTo = ({ calls }, prefix) => calls.filter(({ tool, args }) => tool === 'npm' && prefix.every((arg, i) => arg === args[i]));

for (const [source, { args, outage, finding, failure, unavailable, undetermined }] of Object.entries(sources)) {
  const other = Object.keys(sources).find((name) => name !== source);
  // audit-ci 自己會再讀一次，所以漏洞的情境要兩邊一致
  const auditCiFinding = source === 'npm-advisories'
    ? [{ args: ['--high'], stderr: 'Failed security audit due to critical vulnerabilities.\n', code: 1 }]
    : [];

  test(`${source}：短暫中斷時重試，成功後照常通過`, (t) => {
    const result = run(t, { responses: [{ args, ...outage, times: 2 }] });

    assert.equal(result.code, 0, result.output);
    assert.equal(callsTo(result, args).length, 3);
  });

  test(`${source}：重試後仍讀不到時擋下，並指出資料源與原因`, (t) => {
    const result = run(t, { responses: [{ args, ...outage }] });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, new RegExp(`擋下：.*${source}`));
    assert.match(result.output, /503 Service Unavailable/);
    assert.equal(callsTo(result, args).length, 4);
    assert.doesNotMatch(result.output, failure);
  });

  test(`${source}：有相符的繞過紀錄時放行，並印出套用的那一筆`, (t) => {
    const result = run(t, { responses: [{ args, ...outage }], bypass: bypassYaml(record(other), record(source, { reason: '官方公告中斷' })) });

    assert.equal(result.code, 0, result.output);
    for (const text of [source, '官方公告中斷', 'maintainer', utcDay(0), utcDay(3)]) assert.ok(result.output.includes(text), result.output);
    assert.equal(callsTo(result, args).length, 4);
  });

  test(`${source}：有繞過紀錄但讀得到問題時仍然擋下`, (t) => {
    for (const before of [[], [{ args, ...outage, times: 3 }]]) {
      const result = run(t, {
        responses: [...before, { args, ...finding }],
        auditCiResponses: auditCiFinding,
        bypass: bypassYaml(record(source)),
      });

      assert.equal(result.code, 1, result.output);
      assert.match(result.output, failure);
    }
  });

  test(`${source}：繞過紀錄的 source 不相符時不放行`, (t) => {
    const result = run(t, { responses: [{ args, ...outage }], bypass: bypassYaml(record(other), record('trivy-db')) });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, new RegExp(`擋下：.*${source}`));
  });

  for (const [name, response] of Object.entries(unavailable)) {
    test(`${source}：${name}算讀不到，可以繞過`, (t) => {
      const result = run(t, { responses: [{ args, ...response }], bypass: bypassYaml(record(source)) });

      assert.equal(result.code, 0, result.output);
    });
  }

  for (const [name, response] of Object.entries(undetermined)) {
    test(`${source}：${name}不算讀不到，有繞過紀錄也擋下`, (t) => {
      const result = run(t, { responses: [{ args, ...response }], bypass: bypassYaml(record(source)) });

      assert.equal(result.code, 1, result.output);
      assert.doesNotMatch(result.output, /TypeError|Cannot read/);
    });
  }
}

// npm-signatures 的另一半：registry 上每個套件的內容，讀的是該版本的 metadata

/** fixture 專案的 package.json 與 lockfile，另外依賴 name@version（內容和 lodash 相同，resolved 依 resolvedFrom）。 */
function withDependency(name, version, resolvedFrom = 'https://registry.npmjs.org/') {
  const lockfile = JSON.parse(JSON.stringify(npmProject['package-lock.json']));
  const dependencies = { ...npmProject['package.json'].dependencies, [name]: version };
  lockfile.packages[`node_modules/${name}`] = { ...lockedLodash, version, resolved: `${resolvedFrom}${name}/-/${name.split('/').at(-1)}-${version}.tgz` };
  lockfile.packages[''].dependencies = dependencies;
  return { 'package.json': { ...npmProject['package.json'], dependencies }, 'package-lock.json': lockfile };
}
const registryOutages = {
  'HTTP 503': { status: 503 },
  'HTTP 500': { status: 500 },
  'HTTP 429': { status: 429 },
  斷線: { disconnect: true },
  '內容不是 JSON': { body: '<html>' },
};

test('讀不到 registry 上的套件內容時重試，只查還沒讀到的，仍讀不到就擋下，可以用 npm-signatures 的紀錄繞過', (t) => {
  const files = withDependency('a', '1.0.0');
  const a = packument('a', { '1.0.0': lodashDist });

  const recovered = run(t, { files, registry: registry(a, { path: 'lodash', status: 503, times: 2 }) });
  assert.equal(recovered.code, 0, recovered.output);
  assert.equal(recovered.registryRequests.filter(({ path }) => path === 'lodash').length, 3);
  assert.equal(recovered.registryRequests.filter(({ path }) => path === 'a').length, 1);

  const blocked = run(t, { registry: registry({ path: 'lodash', status: 503 }) });
  assert.equal(blocked.code, 1, blocked.output);
  assert.match(blocked.output, /擋下：.*npm-signatures.*503/);
  assert.equal(blocked.registryRequests.length, 4);

  const bypassed = run(t, { registry: registry({ path: 'lodash', status: 503 }), bypass: bypassYaml(record('npm-signatures')) });
  assert.equal(bypassed.code, 0, bypassed.output);
  assert.match(bypassed.output, /繞過資料源 npm-signatures/);
});

for (const [name, reply] of Object.entries(registryOutages)) {
  test(`查詢 registry 上的套件內容：${name}算讀不到，可以繞過`, (t) => {
    const result = run(t, { registry: registry({ path: 'lodash', ...reply }), bypass: bypassYaml(record('npm-signatures')) });

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /繞過資料源 npm-signatures/);
    assert.equal(result.registryRequests.length, 4);
  });
}

test('查詢 registry 上的套件內容：連不上算讀不到，可以繞過', (t) => {
  // 沒有人在聽的 port
  const result = run(t, { env: { npm_config_registry: 'http://127.0.0.1:9/' }, bypass: bypassYaml(record('npm-signatures')) });

  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /ECONNREFUSED/);
  assert.match(result.output, /繞過資料源 npm-signatures/);
});

test('查詢 registry 上的套件內容：逾時算讀不到；逾時被縮短時不能繞過', (t) => {
  const result = run(t, {
    registry: registry({ path: 'lodash', hang: true }),
    env: { GATE_TEST_REGISTRY_TIMEOUT_MS: '200' },
    bypass: bypassYaml(record('npm-signatures')),
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /network timeout/);
  assert.match(result.output, /擋下：讀不到資料源 npm-signatures，但逾時被環境變數 GATE_TEST_REGISTRY_TIMEOUT_MS 縮短/);
  assert.equal(result.registryRequests.length, 4);
});

for (const [name, reply] of Object.entries({
  'HTTP 404': { status: 404, body: '{"error":"Not found"}' },
  'HTTP 401': { status: 401, body: '{"error":"Unauthorized"}' },
  沒有這個版本: packument('lodash', { '4.17.10': lodashDist }),
  'integrity 沒有 sha512': packument('lodash', { '4.17.11': { ...lodashDist, integrity: `sha1-${Buffer.from(lodash.shasum, 'hex').toString('base64')}` } }),
  '沒有 shasum': packument('lodash', { '4.17.11': { ...lodashDist, shasum: undefined } }),
})) {
  test(`查詢 registry 上的套件內容：${name}時擋下並指出套件，不能繞過`, (t) => {
    const result = run(t, { registry: registry({ ...reply, path: 'lodash' }), bypass: bypassYaml(record('npm-signatures')) });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*lodash@4\.17\.11/);
    assert.doesNotMatch(result.output, /TypeError|Cannot read/);
    // gate 不重試。pacote 遇到 404 或找不到版本時，會再讀一次完整的 metadata
    assert.doesNotMatch(result.output, /讀不到/);
    assert.equal(callsTo(result, pack).length, 0);
  });
}

test('registry 位址、scope 對應與認證都照專案的 .npmrc', (t) => {
  const scoped = serveRegistry(t, [packument('@private/lib', { '1.0.0': lodashDist })]);
  const result = run(t, {
    files: {
      ...withDependency('@private/lib', '1.0.0', scoped.url),
      '.npmrc': `@private:registry=${scoped.url}\n${scoped.url.replace(/^http:/, '')}:_authToken=private-token\n`,
    },
  });

  assert.equal(result.code, 0, result.output);
  assert.deepEqual(scoped.requests(), [{ path: '@private%2flib', authorization: 'Bearer private-token' }]);
  // 其他套件照樣查預設的 registry，不帶這個 token
  assert.deepEqual(result.registryRequests, [{ path: 'lodash' }]);
});

test('用的是 gate 釘住的 npm 附帶的 pacote 與 @npmcli/config，npmjs 上的套件不執行 npm pack', (t) => {
  // npm 升級後附帶的函式庫換了位置時，gate 會找不到它們而擋下，這個測試就會失敗
  const result = run(t, {});

  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /找不到 gate 釘住的 npm/);
  assert.deepEqual(result.registryRequests, [{ path: 'lodash' }]);
  assert.equal(callsTo(result, pack).length, 0);
});

// 某些私有 registry 的 metadata 沒有 dist.integrity，只有這些套件改用 npm pack 下載後自己算
const pack = ['pack', '--json'];
const { integrity: _, ...distWithoutIntegrity } = lodashDist;
const withoutIntegrity = registry(packument('lodash', { '4.17.11': distWithoutIntegrity }));

test('registry 的 metadata 沒有 integrity 的套件改用 npm pack，其他套件不用', (t) => {
  const files = withDependency('a', '1.0.0');

  const result = run(t, { files, registry: registry(packument('a', { '1.0.0': lodashDist }), ...withoutIntegrity) });

  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /1 個套件在 registry 上的 metadata 沒有 integrity，改用 npm pack/);
  assert.deepEqual(callsTo(result, pack).map(({ args }) => args.slice(args.indexOf('--') + 1)), [['lodash@4.17.11']]);

  const tampered = run(t, { files, registry: registry(packument('a', { '1.0.0': lodashDist }), ...withoutIntegrity), responses: [{ args: pack, stdout: JSON.stringify([{ ...lodash, integrity: 'sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==' }]) }] });
  assert.equal(tampered.code, 1, tampered.output);
  assert.match(tampered.output, /擋下：lockfile 的內容和 registry 上的套件不同/);
});

test('npm pack 讀不到時重試，只重新執行 npm pack，仍讀不到就擋下，可以用 npm-signatures 的紀錄繞過', (t) => {
  const outage = { args: pack, ...sources['npm-signatures'].outage };
  const recovered = run(t, { registry: withoutIntegrity, responses: [{ ...outage, times: 2 }] });
  assert.equal(recovered.code, 0, recovered.output);
  assert.equal(callsTo(recovered, pack).length, 3);
  assert.equal(recovered.registryRequests.length, 1);

  const blocked = run(t, { registry: withoutIntegrity, responses: [outage] });
  assert.equal(blocked.code, 1, blocked.output);
  assert.match(blocked.output, /擋下：.*npm-signatures.*503/);
  assert.equal(callsTo(blocked, pack).length, 4);

  const bypassed = run(t, { registry: withoutIntegrity, responses: [outage], bypass: bypassYaml(record('npm-signatures')) });
  assert.equal(bypassed.code, 0, bypassed.output);
  assert.match(bypassed.output, /繞過資料源 npm-signatures/);
});

for (const [name, response] of Object.entries({
  'HTTP 404': json({ error: { code: 'E404', summary: 'Not Found - GET https://registry.npmjs.org/lodash' } }),
  沒有這個版本: json({ error: { code: 'ETARGET', summary: 'No matching version found for lodash@4.17.11.' } }),
  沒有輸出: { code: 1 },
  結果少了套件: { stdout: '[]' },
  格式不同: { stdout: '[{"id":"lodash@4.17.11","integrity":"md5-x","shasum":"x"}]' },
  'JSON null': { stdout: 'null' },
})) {
  test(`改用 npm pack 查詢套件內容：${name}時擋下並指出套件，不能繞過`, (t) => {
    const result = run(t, { registry: withoutIntegrity, responses: [{ args: pack, ...response }], bypass: bypassYaml(record('npm-signatures')) });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*lodash/);
    assert.doesNotMatch(result.output, /TypeError|Cannot read/);
    assert.equal(callsTo(result, pack).length, 1);
  });
}

test('繞過簽章驗證後，漏洞檢查照常執行', (t) => {
  const result = run(t, {
    responses: [{ args: ['audit', 'signatures'], ...sources['npm-signatures'].outage }],
    auditCiResponses: [{ args: ['--high'], stderr: 'Failed security audit due to critical vulnerabilities.\n', code: 1 }],
    bypass: bypassYaml(record('npm-signatures')),
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：漏洞檢查未通過/);
});

// gate 已經讀到 advisory，這時 audit-ci 讀不到不能再當成資料源中斷來繞過，否則剛才讀到的漏洞會被放行
const auditCiOutage = { args: ['--high'], stderr: 'code undefined: \nExiting...\n', code: 1 };

test('audit-ci 自己讀不到時重試', (t) => {
  const result = run(t, { auditCiResponses: [{ ...auditCiOutage, times: 2 }] });

  assert.equal(result.code, 0, result.output);
});

test('audit-ci 一直無法完成時擋下，有繞過紀錄也一樣', (t) => {
  const result = run(t, { auditCiResponses: [auditCiOutage], bypass: bypassYaml(record('npm-advisories')) });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：漏洞檢查無法完成/);
});

test('安裝失敗不能繞過', (t) => {
  const result = run(t, {
    responses: [{ args: ['ci'], stderr: 'npm error code E503\nnpm error 503 Service Unavailable\n', code: 1 }],
    bypass: bypassYaml(...['npm-advisories', 'npm-signatures', 'trivy-db', 'node-security-wg'].map((source) => record(source))),
  });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：安裝失敗/);
  assert.equal(steps(result.calls).length, 1);
});

/** 資料源正常，紀錄本身有問題：安裝之前就擋下。 */
function assertRecordRejected(t, bypass, ...patterns) {
  const result = run(t, { bypass });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*gate-bypass\.yaml/);
  for (const pattern of patterns) assert.match(result.output, pattern);
  assert.doesNotMatch(result.output, /TypeError|Cannot read/);
  assert.equal(steps(result.calls).length, 0);
}

for (const field of ['source', 'reason', 'owner', 'added', 'expires']) {
  test(`繞過紀錄缺少 ${field} 時擋下，並指出是哪一筆`, (t) => {
    assertRecordRejected(t, bypassYaml(record('trivy-db'), { note: 'x', ...record('npm-advisories', { [field]: undefined }) }), new RegExp(`第 2 筆.*${field}`));
  });
}

test('繞過紀錄超過 3 天時擋下', (t) => {
  assertRecordRejected(t, bypassYaml(record('npm-advisories', { expires: utcDay(4) })), /3 天/);
});

test('繞過紀錄過期時擋下，即使資料源正常', (t) => {
  assertRecordRejected(t, bypassYaml(record('npm-advisories', { added: utcDay(-3), expires: utcDay(0) })), /過期/);
});

test('繞過紀錄的起算日在未來時擋下', (t) => {
  assertRecordRejected(t, bypassYaml(record('npm-advisories', { added: utcDay(2), expires: utcDay(4) })), /added.*未來/);
});

for (const source of ['npm-advisory', 'NPM-ADVISORIES', 'constructor', 'toString']) {
  test(`繞過紀錄的 source 是 ${source} 時擋下，並列出可用的名稱`, (t) => {
    assertRecordRejected(t, bypassYaml(record(source)), new RegExp(source), /npm-advisories.*npm-signatures.*trivy-db.*node-security-wg/);
  });
}

for (const [name, content] of [
  ['不是合法的 YAML', '- source: [\n'],
  ['是空的', ''],
  ['最外層不是清單', 'source: npm-advisories\n'],
  ['有重複的欄位', `${bypassYaml(record('npm-advisories'))}  source: trivy-db\n`],
  ['其中一筆不是物件', '- npm-advisories\n'],
]) {
  test(`繞過紀錄檔${name}時擋下`, (t) => assertRecordRejected(t, content));
}

test('bypass-file 可以指向其他檔案', (t) => {
  const result = run(t, {
    responses: [{ args: ['audit', '--json'], ...sources['npm-advisories'].outage }],
    files: { 'ops/bypass.yaml': bypassYaml(record('npm-advisories')) },
    args: ['--bypass-file', 'ops/bypass.yaml'],
  });

  assert.equal(result.code, 0, result.output);
});

test('繞過紀錄在執行 gate 的目錄找，不在 lockfile-dir', (t) => {
  const files = { 'api/package.json': npmProject['package.json'], 'api/package-lock.json': npmProject['package-lock.json'] };
  const responses = [{ args: ['audit', '--json'], ...sources['npm-advisories'].outage }];
  const bypass = bypassYaml(record('npm-advisories'));
  const args = ['--lockfile-dir', 'api'];

  assert.equal(run(t, { responses, files, args, bypass }).code, 0);
  assert.equal(run(t, { responses, args, files: { ...files, 'api/gate-bypass.yaml': bypass } }).code, 1);
});

test('bypass-file 是空值時完全不理會繞過紀錄', (t) => {
  const ignored = run(t, { bypass: '不合法: [', args: ['--bypass-file', ''] });
  assert.equal(ignored.code, 0, ignored.output);

  const outage = run(t, {
    responses: [{ args: ['audit', '--json'], ...sources['npm-advisories'].outage }],
    bypass: bypassYaml(record('npm-advisories')),
    args: ['--bypass-file='],
  });
  assert.equal(outage.code, 1, outage.output);
});

test('縮短重試等待只影響等待時間，而且會印在 log', (t) => {
  const result = run(t, { env: { GATE_TEST_RETRY_DELAY_MS: '0' }, responses: [{ args: ['audit', '--json'], ...sources['npm-advisories'].outage }] });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /GATE_TEST_RETRY_DELAY_MS/);
  assert.equal(callsTo(result, ['audit', '--json']).length, 4);

  const normal = run(t, { env: { GATE_TEST_RETRY_DELAY_MS: undefined } });
  assert.equal(normal.code, 0, normal.output);
  assert.doesNotMatch(normal.output, /GATE_TEST/);
});
