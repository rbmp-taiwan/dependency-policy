import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';

const ghsa = 'GHSA-35jh-r3h4-6jhm';

/** 今天（UTC）加上 offset 天，格式 YYYY-MM-DD。 */
const utcDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** 有效的例外內容；overrides 的值是 undefined 時等於缺少該欄位。 */
const exception = (overrides = {}) => ({
  active: true,
  notes: '上游尚未修補',
  severity: 'high',
  added: utcDay(0),
  expiry: utcDay(30),
  ...overrides,
});

const allow = (...records) => ({ high: true, allowlist: records });

/** 以指定的 audit-ci.jsonc 執行 gate；字串照原樣寫入，undefined 表示沒有這個檔案。 */
function runWith(t, list) {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, {
      'package.json': { name: 'fixture', version: '1.0.0' },
      'package-lock.json': { name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: {} },
      ...(list === undefined ? {} : { 'audit-ci.jsonc': list }),
    }),
    tools: {
      npm: [{ args: ['--version'], stdout: '11.18.0\n' }, { args: ['ci'] }, { args: ['audit', 'signatures'] }],
      'audit-ci': [{ args: ['--version'], stdout: '7.1.1\n' }, {}],
    },
  });
  return { ...result, audit: result.calls.find(({ tool, args }) => tool === 'audit-ci' && args[0] !== '--version') };
}

/** audit-ci 收到的放行 ID。 */
function allowedIds({ audit }) {
  const start = audit.args.indexOf('--allowlist');
  if (start === -1) return [];
  const rest = audit.args.slice(start + 1);
  const end = rest.findIndex((arg) => arg.startsWith('--'));
  return end === -1 ? rest : rest.slice(0, end);
}

function assertAccepted(result, ids = [ghsa]) {
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(allowedIds(result), ids);
}

/** 安裝之前就擋下，並指出檔案、哪一筆與原因。 */
function assertRejected(result, ...patterns) {
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /擋下：.*audit-ci\.jsonc/);
  for (const pattern of patterns) assert.match(result.output, pattern);
  assert.ok(!result.calls.some(({ args }) => args[0] === 'ci'), '不應該開始安裝');
}

test('有效的例外會放行該漏洞', (t) => {
  assertAccepted(runWith(t, allow({ [ghsa]: exception() })));
});

test('清單不存在時直接通過', (t) => {
  assertAccepted(runWith(t, undefined), []);
});

for (const [field, label] of [
  ['notes', '理由'],
  ['severity', '嚴重度'],
  ['added', '起算日'],
  ['expiry', '到期日'],
]) {
  test(`缺少${label}（${field}）時擋下，並指出是哪一筆`, (t) => {
    const result = runWith(t, allow(
      { 'GHSA-xvch-5gv4-984h': exception() },
      { [ghsa]: exception({ [field]: undefined }) },
    ));

    assertRejected(result, new RegExp(`第 2 筆.*${ghsa}.*${field}`));
    assert.doesNotMatch(result.output, /第 1 筆/);
  });
}

test('理由空白時擋下', (t) => {
  assertRejected(runWith(t, allow({ [ghsa]: exception({ notes: '  ' }) })), /notes/);
});

for (const severity of ['moderate', 'High', 'constructor']) {
  test(`嚴重度是 ${severity} 時擋下`, (t) => {
    assertRejected(runWith(t, allow({ [ghsa]: exception({ severity }) })), new RegExp(`severity.*${severity}`));
  });
}

for (const field of ['added', 'expiry']) {
  for (const value of ['next week', '2026-02-30', '2026/01/01', `${utcDay(1)}T00:00:00+14:00`]) {
    test(`${field} 是「${value}」時擋下：日期無法解析`, (t) => {
      const result = runWith(t, allow({ [ghsa]: exception({ [field]: value }) }));

      assertRejected(result, new RegExp(field));
      assert.ok(result.output.includes(value), result.output);
    });
  }
}

for (const [severity, days] of [['critical', 7], ['high', 30]]) {
  test(`${severity} 的期限剛好 ${days} 天時放行`, (t) => {
    assertAccepted(runWith(t, allow({ [ghsa]: exception({ severity, expiry: utcDay(days) }) })));
  });

  test(`${severity} 的期限超過 ${days} 天時擋下`, (t) => {
    const result = runWith(t, allow({ [ghsa]: exception({ severity, expiry: utcDay(days + 1) }) }));

    assertRejected(result, new RegExp(`${severity}.*${days} 天`));
  });
}

test('到期日的前一天仍然有效', (t) => {
  assertAccepted(runWith(t, allow({ [ghsa]: exception({ added: utcDay(-29), expiry: utcDay(1) }) })));
});

test('到期日當天（UTC）起視為過期，擋下', (t) => {
  assertRejected(runWith(t, allow({ [ghsa]: exception({ added: utcDay(-30), expiry: utcDay(0) }) })), new RegExp(ghsa), /過期/);
});

test('把起算日改成當天、重新計算到期日，就能續期', (t) => {
  const expired = { added: utcDay(-31), expiry: utcDay(-1) };
  assertRejected(runWith(t, allow({ [ghsa]: exception(expired) })), /過期/);

  assertRejected(runWith(t, allow({ [ghsa]: exception({ ...expired, expiry: utcDay(30) }) })), /30 天/);
  assertAccepted(runWith(t, allow({ [ghsa]: exception({ added: utcDay(0), expiry: utcDay(30) }) })));
});

// 起算日寫在未來，等於拿到比時限更長的放行。維護者的時區可能比 UTC 早一天，所以明天可以接受
test('起算日在未來時擋下，但接受時區造成的一天差距', (t) => {
  assertRejected(runWith(t, allow({ [ghsa]: exception({ added: utcDay(2), expiry: utcDay(5) }) })), /added.*未來/);
  assertAccepted(runWith(t, allow({ [ghsa]: exception({ added: utcDay(1), expiry: utcDay(5) }) })));
});

for (const active of [undefined, false, 'true']) {
  test(`active 是 ${JSON.stringify(active)} 時擋下`, (t) => {
    assertRejected(runWith(t, allow({ [ghsa]: exception({ active }) })), new RegExp(ghsa), /"active": true/);
  });
}

// 這些寫法 audit-ci 都接受，有的會放行整個套件或路徑，有的會默默失效
for (const [name, record, pattern] of [
  ['簡寫的 GHSA 字串', ghsa, /第 1 筆.*欄位/],
  ['套件名稱', { lodash: exception() }, /lodash.*GHSA/],
  ['路徑', { [`${ghsa}|lodash`]: exception() }, /GHSA/],
  ['萬用字元路徑', { '*|*': exception() }, /GHSA/],
  ['大小寫不符的 GHSA', { [ghsa.toUpperCase()]: exception() }, /GHSA/],
  ['像參數的 key', { '--skip-dev': exception() }, /GHSA/],
  ['同一筆寫了兩個 ID', { [ghsa]: exception(), 'GHSA-xvch-5gv4-984h': exception() }, /第 1 筆.*一個/],
  ['沒有 ID 的空物件', {}, /第 1 筆/],
  ['null', null, /第 1 筆/],
  ['內容是 true', { [ghsa]: true }, /第 1 筆/],
]) {
  test(`例外寫成${name}時擋下`, (t) => {
    const result = runWith(t, allow(record));

    assertRejected(result, pattern);
    assert.doesNotMatch(result.output, /TypeError|Cannot read/);
  });
}

for (const [name, content] of [
  ['不是合法的 JSONC', '{ "allowlist": [ '],
  ['是空的', ''],
  ['最外層不是物件', '[]'],
  ['allowlist 不是陣列', { allowlist: ghsa }],
]) {
  test(`清單${name}時擋下`, (t) => {
    const result = runWith(t, content);

    assertRejected(result);
    assert.doesNotMatch(result.output, /TypeError|is not a function|Cannot read/);
  });
}

test('清單可以有註解與結尾逗號，也可以沒有任何例外', (t) => {
  const record = JSON.stringify({ [ghsa]: exception() });
  assertAccepted(runWith(t, `{\n  // 上游：<https://example.com>\n  "allowlist": [${record},],\n}\n`));
  assertAccepted(runWith(t, '{ "high": true }'), []);
});

test('清單裡的其他設定不會放寬 gate', (t) => {
  const baseline = runWith(t, allow({ [ghsa]: exception() }));
  const loosened = runWith(t, {
    ...allow({ [ghsa]: exception() }),
    high: false,
    critical: true,
    'skip-dev': true,
    'pass-enoaudit': true,
    directory: '../elsewhere',
    registry: 'https://registry.example.com',
    'extra-args': ['--omit=dev'],
    a: ['lodash'],
    extends: './other.json',
  });

  assertAccepted(loosened);
  assert.deepEqual(loosened.audit.args, baseline.audit.args);
});

test('一次列出所有有問題的例外', (t) => {
  const result = runWith(t, allow(
    { [ghsa]: exception({ notes: '' }) },
    { 'GHSA-xvch-5gv4-984h': exception({ added: utcDay(-30), expiry: utcDay(-1) }) },
  ));

  assertRejected(result, /第 1 筆.*notes/, /第 2 筆.*過期/);
});
