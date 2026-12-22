// lockfile 重掃：npm 入口的重掃模式（docs/adr/0001-dependency-policy.md §9、0002 §1）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { Tracker, token } from './helpers/github.mjs';
import { auditCi, auditReport, npm, npmProject, steps } from './helpers/npm-tools.mjs';
import { bypassRecord, utcDay, yamlRecords } from './helpers/records.mjs';
import { scanned, vulnerability } from './helpers/trivy-tool.mjs';

// 真實的 advisory：parse5 經由 jsdom 帶入，要升 jsdom 的 major 才能修
const parse5 = 'GHSA-wp8c-jm64-5g84';
const lodash = 'GHSA-35jh-r3h4-6jhm';

const project = (dir = '.') => {
  const prefix = dir === '.' ? '' : `${dir}/`;
  return {
    [`${prefix}package.json`]: { name: 'fixture', version: '1.0.0', dependencies: { jsdom: '25.0.1', lodash: '4.17.11' } },
    [`${prefix}package-lock.json`]: {
      name: 'fixture',
      version: '1.0.0',
      lockfileVersion: 3,
      packages: {
        '': { name: 'fixture', version: '1.0.0', dependencies: { jsdom: '25.0.1', lodash: '4.17.11' } },
        'node_modules/jsdom': { version: '25.0.1', dependencies: { parse5: '^7.1.2' } },
        'node_modules/parse5': { version: '7.3.0' },
        'node_modules/lodash': { version: '4.17.11' },
      },
    },
  };
};

/** npm audit --json 裡的一個 advisory。 */
const via = (id, name, severity, range) => ({ source: 1, name, dependency: name, title: '漏洞', url: `https://github.com/advisories/${id}`, severity, cwe: [], cvss: {}, range });

const vulnerabilities = {
  parse5: {
    name: 'parse5', severity: 'high', isDirect: false, via: [via(parse5, 'parse5', 'high', '<8.1.1')], effects: ['jsdom'],
    range: '<8.1.1', nodes: ['node_modules/parse5'], fixAvailable: { name: 'jsdom', version: '31.0.0', isSemVerMajor: true },
  },
  jsdom: {
    name: 'jsdom', severity: 'high', isDirect: true, via: ['parse5'], effects: [],
    range: '<=30.0.0', nodes: ['node_modules/jsdom'], fixAvailable: { name: 'jsdom', version: '31.0.0', isSemVerMajor: true },
  },
  lodash: {
    name: 'lodash', severity: 'critical', isDirect: true, via: [via(lodash, 'lodash', 'critical', '<4.17.12')], effects: [],
    range: '<4.17.12', nodes: ['node_modules/lodash'], fixAvailable: true,
  },
};

/** 只留下 names 這幾個套件的 advisory，以及受它們影響的上層套件。 */
const reportOf = (...names) => auditReport(Object.fromEntries(Object.entries(vulnerabilities).filter(([name]) => names.includes(name) || (name === 'jsdom' && names.includes('parse5')))));

/** audit-ci 7.1.1 擋下時的輸出（文字模式，訊息包在紅色的色碼裡）。 */
const failed = (...ids) => ({
  code: 1,
  stdout: 'NPM audit report results:\n{}\n',
  stderr: `\x1b[31mFailed security audit due to high vulnerabilities.\nVulnerable advisories are:\n${ids.map((id) => `https://github.com/advisories/${id}`).join('\n')}\x1b[0m\n\x1b[31mExiting...\x1b[0m\n`,
});

/** 讓 audit-ci 照 npm audit 的結果與收到的 --allowlist 回應。 */
function auditCiFor(ids) {
  const allowed = ids.map((id) => ({ args: ['--high'], includes: [id], ...(ids.length === 1 ? { stdout: 'Passed npm security audit.\n' } : failed(...ids.filter((other) => other !== id))) }));
  return auditCi(...allowed, ids.length === 0 ? { args: ['--high'], stdout: 'Passed npm security audit.\n' } : { args: ['--high'], ...failed(...ids) });
}

/** 執行一次 lockfile 重掃。found：有漏洞的套件；其他見 Tracker.run。 */
function rescan(tracker, t, { found = [], dir = '.', files = {}, args = [], tools = {}, ...options } = {}) {
  const ids = found.map((name) => vulnerabilities[name].via[0].url.split('/').at(-1));
  return tracker.run(t, {
    ...options,
    args: ['npm', '--lockfile-dir', dir, '--rescan=true', ...args],
    files: { ...project(dir), ...files },
    tools: { npm: npm({ args: ['audit', '--json'], stdout: reportOf(...found) }), 'audit-ci': auditCiFor(ids), ...tools },
  });
}

const assertPassed = (result) => assert.equal(result.code, 0, result.output);

/** 內文的表格裡，某個漏洞的那一列。 */
const row = ({ body }, id) => body.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${id}\``));

test('有 gate 會擋下的漏洞時開立 issue 並留 comment，列出漏洞、套件、嚴重度、修補版本與經由的上層依賴', (t) => {
  const tracker = new Tracker();
  assertPassed(rescan(tracker, t, { found: ['parse5'] }));

  assert.equal(tracker.issues.length, 1);
  const [issue] = tracker.issues;
  assert.equal(issue.title, '每週重掃：package-lock.json 的依賴漏洞');
  for (const text of ['high', '`parse5`', '`7.3.0`', '`8.1.1`', 'jsdom@31.0.0', 'major', '`jsdom`']) assert.ok(row(issue, parse5)?.includes(text), `${text}\n${issue.body}`);
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0], new RegExp(`${parse5}.*high.*parse5`));
});

test('重跑沒有新的發現時不留 comment；有新增的發現時留 comment，只列出新的', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  assertPassed(rescan(tracker, t, { day: 7, found: ['parse5'] }));
  const [issue] = tracker.issues;
  assert.equal(issue.comments.length, 1);
  assert.ok(issue.body.includes(`最後檢查：${utcDay(7)}`));

  assertPassed(rescan(tracker, t, { day: 14, found: ['parse5', 'lodash'] }));
  assert.equal(tracker.issues.length, 1);
  assert.equal(issue.comments.length, 2);
  assert.match(issue.comments[1], new RegExp(`${lodash}.*critical.*lodash`));
  assert.ok(!issue.comments[1].includes(parse5));
  assert.ok(row(issue, lodash) && row(issue, parse5));
});

test('漏洞全部消失時關閉；再出現時重新開啟並留 comment；還有發現時被手動關閉的也重新開啟', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  const [issue] = tracker.issues;
  assertPassed(rescan(tracker, t, { day: 7 }));
  assert.equal(issue.state, 'CLOSED');
  assert.equal(row(issue, parse5), undefined);

  const idle = rescan(tracker, t, { day: 14 });
  assertPassed(idle);
  assert.equal(idle.writes.length, 0, '已關閉又沒有變化時不修改');

  assertPassed(rescan(tracker, t, { day: 21, found: ['parse5'] }));
  assert.equal(issue.state, 'OPEN');
  assert.equal(issue.comments.length, 2);
  assert.match(issue.comments[1], new RegExp(parse5));

  // 發現沒有變，但被關閉的 issue 重新開啟時也要通知
  issue.state = 'CLOSED';
  assertPassed(rescan(tracker, t, { day: 28, found: ['parse5'] }));
  assert.equal(issue.state, 'OPEN');
  assert.equal(issue.comments.length, 3);
  assert.match(issue.comments[2], new RegExp(parse5));
});

test('沒有發現也沒有 issue 時，不開立也不修改任何 issue', (t) => {
  const result = rescan(new Tracker(), t);

  assertPassed(result);
  assert.equal(result.writes.length, 0);
});

const exception = (overrides = {}) => ({
  'audit-ci.jsonc': {
    allowlist: [{ [parse5]: { active: true, notes: '要升 jsdom 的 major', severity: 'high', added: utcDay(0), expiry: utcDay(30), ...overrides } }],
  },
});

test('有效的例外不列入；全部都有例外時關閉 issue', (t) => {
  const tracker = new Tracker();
  assert.equal(rescan(tracker, t, { files: exception(), found: ['parse5'] }).writes.length, 0);

  rescan(tracker, t, { found: ['parse5', 'lodash'] });
  assertPassed(rescan(tracker, t, { day: 1, files: exception({ added: utcDay(1), expiry: utcDay(20) }), found: ['parse5', 'lodash'] }));
  const [issue] = tracker.issues;
  assert.equal(row(issue, parse5), undefined);
  assert.ok(row(issue, lodash));

  assertPassed(rescan(tracker, t, { day: 2, files: exception({ added: utcDay(1), expiry: utcDay(20) }), found: ['parse5'] }));
  assert.equal(issue.state, 'CLOSED');
});

test('過期的例外視為無效，漏洞照樣列入，工作成功', (t) => {
  const tracker = new Tracker();
  const result = rescan(tracker, t, { files: exception({ added: utcDay(-30), expiry: utcDay(0) }), found: ['parse5'] });

  assertPassed(result);
  assert.match(result.output, new RegExp(`${parse5}.*過期`));
  assert.ok(row(tracker.issues[0], parse5));
  const audit = result.calls.find(({ tool, args }) => tool === 'audit-ci' && args[0] === '--high');
  assert.ok(!audit.args.includes(parse5), '過期的例外不交給 audit-ci');
});

test('例外有過期以外的問題時失敗，issue 不變動', (t) => {
  for (const overrides of [{ notes: '' }, { active: undefined }, { added: utcDay(-60), expiry: utcDay(-1) }]) {
    const tracker = new Tracker();
    rescan(tracker, t, { found: ['parse5'] });
    const result = rescan(tracker, t, { day: 7, files: exception(overrides) });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /audit-ci\.jsonc/);
    assert.equal(result.writes.length, 0);
    assert.equal(tracker.issues[0].state, 'OPEN');
  }
});

test('讀不到 advisory 時失敗，issue 不變動；gate-bypass.yaml 不影響結果', (t) => {
  const down = { args: ['audit', '--json'], code: 1, stdout: JSON.stringify({ message: 'request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org' }) };
  const bypass = { 'gate-bypass.yaml': yamlRecords(bypassRecord('npm-advisories')) };
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });

  for (const args of [[], ['--bypass-file', 'gate-bypass.yaml']]) {
    const result = rescan(tracker, t, { day: 7, args, files: bypass, tools: { npm: npm(down) } });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /npm-advisories/);
    assert.equal(result.writes.length, 0);
  }

  assertPassed(rescan(tracker, t, { day: 7, files: { 'gate-bypass.yaml': 'broken: [' } }));
  assert.equal(tracker.issues[0].state, 'CLOSED');
});

test('audit-ci 沒有完成檢查時失敗，issue 不變動', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  const result = rescan(tracker, t, { day: 7, tools: { 'audit-ci': auditCi({ args: ['--high'], code: 1, stderr: 'Invocation of npm audit failed\n' }) } });

  assert.equal(result.code, 1, result.output);
  assert.equal(result.writes.length, 0);
});

test('不安裝、不驗簽章、不和 registry 比對', (t) => {
  const result = rescan(new Tracker(), t, { found: ['parse5'] });

  assertPassed(result);
  assert.deepEqual(steps(result.calls).filter(({ tool }) => tool !== 'gh').map(({ tool, args }) => [tool, ...args.slice(0, 2)]), [
    ['npm', 'audit', '--json'],
    ['audit-ci', '--high', '--package-manager'],
  ]);
  // 和部署 gate 一樣，npm 的設定蓋不掉要檢查的範圍
  for (const flag of ['--include=dev', '--offline=false', '--workspaces=null', '--prefix=.']) {
    assert.ok(result.calls.find(({ tool, args }) => tool === 'npm' && args[0] === 'audit').args.includes(flag), flag);
  }
});

test('每份 lockfile 各一張 issue，互不影響', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  rescan(tracker, t, { dir: 'admin', found: ['lodash'] });
  assertPassed(rescan(tracker, t, { dir: 'admin', day: 7 }));

  assert.deepEqual(tracker.issues.map(({ title, state }) => [title, state]), [
    ['每週重掃：package-lock.json 的依賴漏洞', 'OPEN'],
    ['每週重掃：admin/package-lock.json 的依賴漏洞', 'CLOSED'],
  ]);
  assert.ok(row(tracker.issues[0], parse5));
});

test('不採用其他身分開立、標題與內文都相同的 issue', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  const [copied] = tracker.issues;
  copied.mine = false;
  const { body } = copied;
  const result = rescan(tracker, t, { day: 7, found: ['parse5'] });

  assertPassed(result);
  assert.match(result.output, /警告.*#1/);
  assert.equal(copied.body, body);
  assert.equal(tracker.issues.length, 2);
});

test('隱藏註解被改壞時失敗，不另外開立', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  const [issue] = tracker.issues;
  issue.body = issue.body.replace(/(state=.{20})(.)/, (_, before, char) => before + (char === 'A' ? 'B' : 'A'));
  const result = rescan(tracker, t, { day: 7, found: ['parse5'] });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /issue #1.*編輯紀錄/);
  assert.equal(result.writes.length, 0);
});

test('映像重掃與 lockfile 重掃的 issue 在同一個 repo 互不誤認', (t) => {
  const tracker = new Tracker();
  rescan(tracker, t, { found: ['parse5'] });
  assertPassed(tracker.rescan(t, { scan: [scanned(vulnerability('CVE-2026-1001', 'apt'))] }));
  assertPassed(rescan(tracker, t, { day: 7, found: ['parse5'] }));
  assertPassed(tracker.rescan(t, { day: 7 }));

  assert.deepEqual(tracker.issues.map(({ state }) => state), ['OPEN', 'CLOSED']);
  // 兩種 issue 的標題與內文都被改掉時，也不會讓另一種重掃失敗
  for (const issue of tracker.issues) Object.assign(issue, { title: '漏洞', body: issue.body.replace(/state=\S+/, '') });
  assert.equal(rescan(tracker, t, { day: 14, found: ['parse5'] }).code, 1);
  assert.equal(tracker.rescan(t, { day: 14 }).code, 1);
});

for (const [name, options, pattern] of [
  ['沒有 token', { env: { GATE_GITHUB_TOKEN: '' } }, /GATE_GITHUB_TOKEN/],
  ['不知道是哪個 repo', { env: { GITHUB_REPOSITORY: undefined } }, /GITHUB_REPOSITORY/],
  ['lockfile 的路徑有不能用的字元', { dir: 'my app' }, /lockfile 的路徑/],
]) {
  test(`${name}時失敗，尚未檢查`, (t) => {
    const result = rescan(new Tracker(), t, options);

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, pattern);
    assert.equal(result.calls.length, 0);
  });
}

test('npm、audit-ci 拿不到寫入 issue 的 token', (t) => {
  const result = rescan(new Tracker(), t, { found: ['parse5'] });

  assertPassed(result);
  for (const { tool, env } of result.calls) assert.equal(Object.values(env).includes(token), tool === 'gh', tool);
});

test('rescan 是 false 時是一般的部署 gate：會安裝，有漏洞就擋下，不呼叫 gh', (t) => {
  const result = runGate(t, {
    args: ['npm', '--rescan=false'],
    cwd: createProject(t, npmProject),
    tools: { npm: npm(), 'audit-ci': auditCi({ args: ['--high'], ...failed(lodash) }), gh: [] },
    env: { GATE_GITHUB_TOKEN: token },
  });

  assert.equal(result.code, 1, result.output);
  assert.ok(result.calls.some(({ tool, args }) => tool === 'npm' && args[0] === 'ci'));
  assert.ok(result.calls.every(({ tool, env }) => tool !== 'gh' && !Object.values(env).includes(token)));
});
