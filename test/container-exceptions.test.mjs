import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { utcDay, yamlRecords } from './helpers/records.mjs';
import { scanned, trivy, vulnerability } from './helpers/trivy-tool.mjs';

const cve = 'CVE-2026-1001';

const exception = (overrides = {}) => ({
  id: cve,
  statement: '上游尚未修補',
  severity: 'high',
  added: utcDay(0),
  expired_at: utcDay(30),
  ...overrides,
});

const allow = (...records) => `vulnerabilities:\n${yamlRecords(...records)}`;

/** 以指定的清單內容執行 gate，undefined 表示沒有這個檔案。映像預設在兩個套件上有同一個漏洞。 */
const runWith = (t, list, { found = [vulnerability(cve, 'apt'), vulnerability(cve, 'libstdc++6')], args = [], files = {} } = {}) => runGate(t, {
  args: ['container', '--image', 'app:latest', ...args],
  cwd: createProject(t, { ...(list === undefined ? {} : { '.trivyignore.yaml': list }), ...files }),
  tools: { trivy: trivy({ scan: [scanned(...found)] }) },
});

function assertAccepted(result) {
  assert.equal(result.code, 0, result.output);
}

/** 執行 Trivy 之前就擋下，並指出檔案、哪一筆與原因。 */
function assertRejected(result, ...patterns) {
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*\.trivyignore\.yaml/);
  for (const pattern of patterns) assert.match(result.output, pattern);
  assert.doesNotMatch(result.output, /TypeError|Cannot read/);
  assert.equal(result.calls.length, 0);
}

/** 清單沒有問題，但漏洞沒有被放行。 */
function assertStillBlocked(result, ...packages) {
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*漏洞/);
  const blocked = result.output.slice(result.output.indexOf('擋下：'));
  for (const name of ['apt', 'libstdc++6']) assert.equal(blocked.includes(`：${name} `), packages.includes(name), result.output);
}

test('有效的例外放行所有受影響的 OS 套件，並印出放行了什麼', (t) => {
  const result = runWith(t, allow(exception()));

  assertAccepted(result);
  assert.match(result.output, new RegExp(`例外.*${cve}.*apt.*${utcDay(30)}`));
});

test('清單不存在時直接掃描', (t) => {
  assertAccepted(runWith(t, undefined, { found: [] }));
  assertStillBlocked(runWith(t, undefined), 'apt', 'libstdc++6');
});

test('例外只放行 ID 相同的漏洞', (t) => {
  const result = runWith(t, allow(exception({ id: 'CVE-2026-100' })));

  assertStillBlocked(result, 'apt', 'libstdc++6');
});

test('trivyignore 可以指向其他檔案', (t) => {
  assertAccepted(runWith(t, undefined, { files: { 'ops/ignore.yaml': allow(exception()) }, args: ['--trivyignore', 'ops/ignore.yaml'] }));
});

for (const [field, label] of [
  ['id', 'ID'],
  ['statement', '理由'],
  ['severity', '嚴重度'],
  ['added', '起算日'],
  ['expired_at', '到期日'],
]) {
  test(`缺少${label}（${field}）時擋下，並指出是哪一筆`, (t) => {
    const result = runWith(t, allow(exception({ id: 'CVE-2026-1002' }), { purls: '[pkg:deb/debian/apt]', ...exception({ [field]: undefined }) }));

    assertRejected(result, new RegExp(`第 2 筆.*${field}`));
    assert.doesNotMatch(result.output, /第 1 筆/);
  });
}

test('理由空白時擋下', (t) => {
  assertRejected(runWith(t, allow(exception({ statement: '"  "' }))), /statement/);
});

test('嚴重度不是 high 或 critical 時擋下', (t) => {
  assertRejected(runWith(t, allow(exception({ severity: 'medium' }))), /severity.*medium/);
});

for (const field of ['added', 'expired_at']) {
  for (const value of ['next week', '2026-02-30', `${utcDay(1)}T00:00:00Z`]) {
    test(`${field} 是「${value}」時擋下：日期無法解析`, (t) => {
      assertRejected(runWith(t, allow(exception({ [field]: value }))), new RegExp(field));
    });
  }
}

for (const [severity, days] of [['critical', 7], ['high', 30]]) {
  test(`${severity} 的期限剛好 ${days} 天時放行，超過就擋下`, (t) => {
    assertAccepted(runWith(t, allow(exception({ severity, expired_at: utcDay(days) }))));
    assertRejected(runWith(t, allow(exception({ severity, expired_at: utcDay(days + 1) }))), new RegExp(`${severity}.*${days} 天`));
  });
}

test('到期日當天（UTC）起視為過期，擋下', (t) => {
  assertAccepted(runWith(t, allow(exception({ added: utcDay(-29), expired_at: utcDay(1) }))));
  assertRejected(runWith(t, allow(exception({ added: utcDay(-30), expired_at: utcDay(0) }))), new RegExp(cve), /過期/);
});

test('起算日在未來時擋下', (t) => {
  assertRejected(runWith(t, allow(exception({ added: utcDay(2), expired_at: utcDay(5) }))), /added.*未來/);
});

// Trivy 把加了引號的日期當成字串，讀這份檔案時會整個中止
for (const [name, value] of [
  ['雙引號', `"${utcDay(30)}"`],
  ['單引號', `'${utcDay(30)}'`],
  ['明確標成字串', `!!str ${utcDay(30)}`],
  ['多行字串', `|-\n    ${utcDay(30)}`],
]) {
  test(`expired_at 寫成${name}時擋下，並說明原因`, (t) => {
    assertRejected(runWith(t, allow(exception({ expired_at: value }))), new RegExp(`第 1 筆.*${cve}.*expired_at.*引號.*Trivy`));
  });
}

test('expired_at 以外的欄位可以加引號', (t) => {
  assertAccepted(runWith(t, allow(exception({ id: `"${cve}"`, added: `"${utcDay(0)}"`, severity: '"high"' }))));
});

for (const [purls, ...blocked] of [
  ['[pkg:deb/debian/apt]', 'libstdc++6'],
  ['[pkg:deb/debian/libstdc%2B%2B6]', 'apt'],
  ['[pkg:deb/debian/apt@2.6.1]', 'libstdc++6'],
  ['[pkg:deb/debian/apt?arch=amd64]', 'libstdc++6'],
  ['[pkg:deb/debian/apt@9.9.9]', 'apt', 'libstdc++6'],
  ['[pkg:deb/debian/apt?arch=arm64]', 'apt', 'libstdc++6'],
  ['[pkg:deb/ubuntu/apt]', 'apt', 'libstdc++6'],
  ['[pkg:deb/debian/ap]', 'apt', 'libstdc++6'],
]) {
  test(`purls 是 ${purls} 時只放行相符的套件`, (t) => {
    assertStillBlocked(runWith(t, allow(exception({ purls }))), ...blocked);
  });
}

test('purls 可以列出多個套件，任何一個相符就放行', (t) => {
  assertAccepted(runWith(t, allow(exception({ purls: '[pkg:deb/debian/apt, pkg:deb/debian/libstdc%2B%2B6]' }))));
});

test('標明 pkg:generic 的條目屬於 runtime，不會放行 OS 套件', (t) => {
  for (const purl of ['pkg:generic/node', 'pkg:Generic/node', 'pkg:generic/node@24.23.0']) {
    assertStillBlocked(runWith(t, allow(exception({ purls: `[${purl}]` }))), 'apt', 'libstdc++6');
  }
});

for (const [name, overrides, pattern] of [
  ['同時標明 runtime 與 OS 套件', { purls: '[pkg:generic/node, pkg:deb/debian/apt]' }, /分成兩筆/],
  ['purls 不是陣列', { purls: 'pkg:generic/node' }, /purls.*陣列/],
  ['purls 是空陣列', { purls: '[]' }, /purls.*陣列/],
  ['purls 是空值', { purls: '' }, /purls.*陣列/],
  ['purls 裡有不是 purl 的值', { purls: '[apt]' }, /apt.*purl/],
  ['purls 缺少套件名稱', { purls: '["pkg:generic/"]' }, /purl/],
  ['purls 的編碼有誤', { purls: '["pkg:deb/debian/%zz"]' }, /purl/],
  // 名稱不認得的條目不會套用到任何檢查，作者卻以為已經放行
  ['runtime 的名稱打錯', { purls: '[pkg:generic/nodejs]' }, /nodejs.*pkg:generic\/node/],
  ['runtime 名稱的大小寫不同', { purls: '[pkg:generic/Node]' }, /Node.*pkg:generic\/node/],
  ['runtime 名稱多了一層', { purls: '[pkg:generic/nodejs/node]' }, /nodejs\/node.*pkg:generic\/node/],
  ['其中一個 runtime 的名稱打錯', { purls: '[pkg:generic/node, pkg:generic/nod]' }, /pkg:generic\/nod」/],
  // 打錯或 gate 不支援的限制條件如果被略過，放行範圍會比作者以為的大
  ['欄位名稱打錯', { purl: '[pkg:generic/node]' }, /不認得.*purl/],
  ['用 paths 限制範圍', { paths: '[usr/lib]' }, /不認得.*paths/],
]) {
  test(`例外${name}時擋下`, (t) => {
    assertRejected(runWith(t, allow(exception(overrides))), new RegExp(`第 1 筆.*${cve}`), pattern);
  });
}

for (const [name, content] of [
  ['不是合法的 YAML', 'vulnerabilities: [\n'],
  ['是空的', ''],
  ['是 .trivyignore 的純文字格式', `${cve}\n`],
  ['的 vulnerabilities 不是陣列', `vulnerabilities: ${cve}\n`],
  ['有重複的欄位', `${allow(exception())}    id: CVE-2026-1002\n`],
  ['其中一筆不是物件', `vulnerabilities:\n- ${cve}\n`],
]) {
  test(`清單${name}時擋下`, (t) => assertRejected(runWith(t, content)));
}

test('清單可以有註解，也可以沒有任何例外', (t) => {
  assertAccepted(runWith(t, `# 上游：https://example.com\n${allow(exception())}`));
  for (const empty of ['vulnerabilities: []\n', 'vulnerabilities:\n', 'misconfigurations: []\n']) {
    assertAccepted(runWith(t, empty, { found: [] }));
  }
});

test('一次列出所有有問題的例外', (t) => {
  const result = runWith(t, allow(
    exception({ statement: '' }),
    exception({ id: 'CVE-2026-1002', added: utcDay(-30), expired_at: utcDay(-1) }),
  ));

  assertRejected(result, /第 1 筆.*statement/, /第 2 筆.*過期/);
});
