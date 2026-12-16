import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { auditCi, auditReport, npm, npmProject, steps } from './helpers/npm-tools.mjs';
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

/** responses 是 npm 替身的覆寫；bypass 是 gate-bypass.yaml 的內容，undefined 表示沒有這個檔案。 */
function run(t, { responses = [], auditCiResponses = [], bypass, args = [], files = {}, env }) {
  return runGate(t, {
    args: ['npm', ...args],
    cwd: createProject(t, { ...npmProject, ...(bypass === undefined ? {} : { 'gate-bypass.yaml': bypass }), ...files }),
    tools: { npm: npm(...responses), 'audit-ci': auditCi(...auditCiResponses) },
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

const pack = ['pack', '--json'];

// npm-signatures 的另一半：registry 上每個套件的內容
test('讀不到 registry 上的套件內容時重試，仍讀不到就擋下，可以用 npm-signatures 的紀錄繞過', (t) => {
  const outage = { args: pack, ...sources['npm-signatures'].outage };
  const recovered = run(t, { responses: [{ ...outage, times: 2 }] });
  assert.equal(recovered.code, 0, recovered.output);
  assert.equal(callsTo(recovered, pack).length, 3);

  const blocked = run(t, { responses: [outage] });
  assert.equal(blocked.code, 1, blocked.output);
  assert.match(blocked.output, /擋下：.*npm-signatures.*503/);
  assert.equal(callsTo(blocked, pack).length, 4);

  const bypassed = run(t, { responses: [outage], bypass: bypassYaml(record('npm-signatures')) });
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
  test(`查詢 registry 上的套件內容：${name}時擋下並指出套件，不能繞過`, (t) => {
    const result = run(t, { responses: [{ args: pack, ...response }], bypass: bypassYaml(record('npm-signatures')) });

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
