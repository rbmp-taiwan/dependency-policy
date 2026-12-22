import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockedLines, createProject, runGate } from './helpers/gate.mjs';
import { Tracker, token } from './helpers/github.mjs';
import { advisory, nodeImage, securityWg, serveNodeData } from './helpers/node-runtime.mjs';
import { bypassRecord, utcDay, yamlRecords } from './helpers/records.mjs';
import { scanned, trivy, vulnerability } from './helpers/trivy-tool.mjs';

const apt = vulnerability('CVE-2026-1001', 'apt');
const ssl = vulnerability('CVE-2026-1002', 'libssl3', { Severity: 'CRITICAL', FixedVersion: '9.9.9' });

/** 內文的表格裡，某個套件的那一列。 */
const row = ({ body }, name) => body.split('\n').find((line) => line.startsWith('|') && line.includes(`\`${name}\``));

function assertPassed(result) {
  assert.equal(result.code, 0, result.output);
}

test('首次有發現時開立 issue，列出漏洞、套件、修補版本、第一次發現日與期限', (t) => {
  const tracker = new Tracker();
  assertPassed(tracker.rescan(t, { scan: [scanned(apt, ssl)] }));

  assert.equal(tracker.issues.length, 1);
  const [issue] = tracker.issues;
  assert.match(issue.title, /web/);
  for (const text of ['CVE-2026-1001', '2.6.2', 'high', utcDay(0), utcDay(30)]) assert.ok(row(issue, 'apt').includes(text), text);
  for (const text of ['CVE-2026-1002', '9.9.9', 'critical', utcDay(0), utcDay(7)]) assert.ok(row(issue, 'libssl3').includes(text), text);
  assert.equal(issue.comments.length, 0);
});

test('沒有發現也沒有 issue 時，不開立也不修改任何 issue', (t) => {
  const tracker = new Tracker();
  const result = tracker.rescan(t);

  assertPassed(result);
  assert.equal(result.writes.length, 0);
});

test('重跑時更新同一張 issue，第一次發現日不變；沒有變化就不留 comment', (t) => {
  const tracker = new Tracker();
  assertPassed(tracker.rescan(t, { scan: [scanned(apt)] }));
  assertPassed(tracker.rescan(t, { day: 7, scan: [scanned(apt)] }));

  assert.equal(tracker.issues.length, 1);
  const [issue] = tracker.issues;
  assert.ok(row(issue, 'apt').includes(`| ${utcDay(0)} |`), issue.body);
  assert.ok(row(issue, 'apt').includes(utcDay(30)));
  assert.ok(issue.body.includes(`最後檢查：${utcDay(7)}`));
  assert.equal(issue.comments.length, 0);
});

test('不同服務各有一張 issue，互不影響', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { service: 'web', scan: [scanned(apt)] });
  tracker.rescan(t, { service: 'web-dev', scan: [scanned(ssl)] });
  assertPassed(tracker.rescan(t, { service: 'web-dev' }));

  assert.deepEqual(tracker.issues.map(({ state }) => state), ['OPEN', 'CLOSED']);
  assert.ok(row(tracker.issues[0], 'apt'));
});

test('有新的發現時留 comment，只列出新的；新的從這次起算，舊的不變', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  assertPassed(tracker.rescan(t, { day: 7, scan: [scanned(apt, ssl)] }));

  const [issue] = tracker.issues;
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0], /CVE-2026-1002.*critical.*libssl3.*9\.9\.9/);
  assert.ok(issue.comments[0].includes(utcDay(14)));
  assert.doesNotMatch(issue.comments[0], /CVE-2026-1001/);
  assert.ok(row(issue, 'libssl3').endsWith(`| ${utcDay(7)} |`));
  assert.ok(row(issue, 'apt').endsWith(`| ${utcDay(0)} |`));
});

test('清空後關閉；再出現時重新開啟、留 comment，並重新起算', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  assertPassed(tracker.rescan(t, { day: 7 }));
  const [issue] = tracker.issues;
  assert.equal(issue.state, 'CLOSED');
  assert.equal(row(issue, 'apt'), undefined);
  assert.equal(issue.comments.length, 0);

  const idle = tracker.rescan(t, { day: 14 });
  assertPassed(idle);
  assert.equal(idle.writes.length, 0, '已關閉又沒有變化時不修改');

  assertPassed(tracker.rescan(t, { day: 21, scan: [scanned(apt)] }));
  assert.equal(tracker.issues.length, 1);
  assert.equal(issue.state, 'OPEN');
  assert.equal(issue.comments.length, 1);
  assert.ok(row(issue, 'apt').endsWith(`| ${utcDay(21)} |`));
});

test('漏洞還在，issue 卻被手動關閉時重新開啟，日期不變', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  tracker.issues[0].state = 'CLOSED';
  assertPassed(tracker.rescan(t, { day: 7, scan: [scanned(apt)] }));

  assert.equal(tracker.issues[0].state, 'OPEN');
  assert.ok(row(tracker.issues[0], 'apt').endsWith(`| ${utcDay(0)} |`));
});

for (const [severity, days] of [['CRITICAL', 7], ['HIGH', 30]]) {
  test(`${severity} 從第 ${days} 天起算逾期，留 comment 提醒；同一筆只提醒一次`, (t) => {
    const tracker = new Tracker();
    const found = [scanned({ ...apt, Severity: severity })];
    tracker.rescan(t, { scan: found });
    const [issue] = tracker.issues;

    assertPassed(tracker.rescan(t, { day: days - 1, scan: found }));
    assert.equal(issue.comments.length, 0);
    assert.doesNotMatch(row(issue, 'apt'), /逾期/);

    assertPassed(tracker.rescan(t, { day: days, scan: found }));
    assert.equal(issue.comments.length, 1);
    assert.match(issue.comments[0], /逾期[^]*CVE-2026-1001/);
    assert.match(row(issue, 'apt'), /逾期/);

    assertPassed(tracker.rescan(t, { day: days + 7, scan: found }));
    assert.equal(issue.comments.length, 1);
    assert.match(row(issue, 'apt'), /逾期/);
  });
}

test('嚴重度調高時期限跟著縮短，從第一次發現起算；因此逾期就提醒', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  assertPassed(tracker.rescan(t, { day: 8, scan: [scanned({ ...apt, Severity: 'CRITICAL' })] }));

  assert.ok(row(tracker.issues[0], 'apt').includes(utcDay(7)));
  assert.equal(tracker.issues[0].comments.length, 1);
  assert.match(tracker.issues[0].comments[0], /逾期/);
});

const ignore = (...records) => ({
  '.trivyignore.yaml': `vulnerabilities:\n${yamlRecords(...records.map((overrides) => ({
    id: 'CVE-2026-1001', statement: '上游尚未修補', severity: 'high', added: utcDay(0), expired_at: utcDay(30), ...overrides,
  })))}`,
});

test('有效例外的漏洞不列入，全部都有例外時不開立 issue', (t) => {
  const tracker = new Tracker();
  assert.equal(tracker.rescan(t, { files: ignore({}), scan: [scanned(apt)] }).writes.length, 0);

  assertPassed(tracker.rescan(t, { files: ignore({}), scan: [scanned(apt, ssl)] }));
  assert.ok(row(tracker.issues[0], 'libssl3'));
  assert.doesNotMatch(tracker.issues[0].body, /CVE-2026-1001/);
});

test('過期的例外視為無效，漏洞照樣列入，工作不失敗', (t) => {
  const tracker = new Tracker();
  const result = tracker.rescan(t, { files: ignore({ added: utcDay(-30), expired_at: utcDay(0) }), scan: [scanned(apt)] });

  assertPassed(result);
  assert.match(result.output, /CVE-2026-1001.*過期/);
  assert.ok(row(tracker.issues[0], 'apt'));
});

test('例外有過期以外的問題時仍然失敗，issue 不變動', (t) => {
  for (const overrides of [{ statement: '' }, { added: utcDay(-60), expired_at: utcDay(-1) }]) {
    const result = new Tracker().rescan(t, { files: ignore(overrides), scan: [scanned(apt)] });

    assert.equal(result.code, 1, result.output);
    assert.equal(result.calls.length, 0);
  }
});

test('漏洞一直都在時，加入例外再到期，第一次發現日不變；重新列入時留 comment', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  const files = ignore({ added: utcDay(7), expired_at: utcDay(20) });
  assertPassed(tracker.rescan(t, { day: 7, files, scan: [scanned(apt)] }));
  const [issue] = tracker.issues;
  assert.equal(issue.state, 'CLOSED');
  assertPassed(tracker.rescan(t, { day: 14, files, scan: [scanned(apt)] }));

  assertPassed(tracker.rescan(t, { day: 21, files, scan: [scanned(apt)] }));
  assert.equal(issue.state, 'OPEN');
  assert.ok(row(issue, 'apt').endsWith(`| ${utcDay(0)} |`));
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0], /CVE-2026-1001/);
});

test('有例外的期間漏洞已經修補，之後再出現就重新起算', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  tracker.rescan(t, { day: 7, files: ignore({ added: utcDay(7) }), scan: [scanned(apt)] });
  tracker.rescan(t, { day: 14 });
  assertPassed(tracker.rescan(t, { day: 21, scan: [scanned(apt)] }));

  assert.ok(row(tracker.issues[0], 'apt').endsWith(`| ${utcDay(21)} |`));
});

test('OS 套件與 runtime 的發現列在同一張 issue', async (t) => {
  const { env } = await serveNodeData(t, { advisories: [securityWg({ 200: advisory(['CVE-2026-2001']) })] });
  const tracker = new Tracker();
  const result = tracker.rescan(t, { args: ['--runtime', 'node'], scan: [scanned(apt)], tools: { docker: nodeImage('v24.23.0') }, env });

  assertPassed(result);
  assert.ok(row(tracker.issues[0], 'apt'));
  assert.match(row(tracker.issues[0], 'node'), /CVE-2026-2001.*24\.23\.0/);
  // 修補版本裡的 | 沒有跳脫時，表格會多出欄位
  assert.match(row(tracker.issues[0], 'node'), /`\^22\.24\.0 \\\|\\\| \^24\.24\.0/);
  // 掃描工具不需要寫入 issue 的 token
  for (const { tool, env: received, args } of result.calls) {
    assert.ok(!args.join(' ').includes(token));
    assert.equal(Object.values(received).includes(token), tool === 'gh', tool);
  }
  assert.ok(!result.output.includes(token));
});

/** runtime 有 CVE-2026-2001 的重掃要另外傳入的選項。 */
async function withRuntime(t, advisories = { 200: advisory(['CVE-2026-2001']) }) {
  const { env } = await serveNodeData(t, { advisories: [securityWg(advisories)] });
  return { args: ['--runtime', 'node'], tools: { docker: nodeImage('v24.23.0') }, env };
}

test('漏填 runtime 時保留先前的 runtime 發現與第一次發現日，不關閉 issue，並標明這次沒有檢查', async (t) => {
  const tracker = new Tracker();
  const runtime = await withRuntime(t);
  tracker.rescan(t, { ...runtime, scan: [scanned(apt)] });
  const [issue] = tracker.issues;
  assert.doesNotMatch(issue.body, /沒有檢查/);

  for (const day of [7, 14]) {
    const result = tracker.rescan(t, { day });
    assertPassed(result);
    assert.match(result.output, /沒有檢查.*runtime/);
    assert.equal(issue.state, 'OPEN');
    assert.equal(row(issue, 'apt'), undefined);
    assert.match(row(issue, 'node'), /high.*CVE-2026-2001.*24\.23\.0.*\^24\.24\.0/);
    assert.ok(row(issue, 'node').includes(utcDay(30)) && row(issue, 'node').endsWith(`| ${utcDay(0)} |`), issue.body);
    assert.match(issue.body, /沒有檢查.*runtime/);
    assert.equal(issue.comments.length, 0);
  }

  // 補回參數後照常更新，不算新的發現
  assertPassed(tracker.rescan(t, { ...runtime, day: 21 }));
  assert.ok(row(issue, 'node').endsWith(`| ${utcDay(0)} |`));
  assert.doesNotMatch(issue.body, /沒有檢查/);
  assert.equal(issue.comments.length, 0);
  assertPassed(tracker.rescan(t, { ...await withRuntime(t, {}), day: 28 }));
  assert.equal(issue.state, 'CLOSED');
});

test('漏填 runtime 期間逾期時照樣提醒一次', async (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, await withRuntime(t));
  for (const day of [30, 37]) assertPassed(tracker.rescan(t, { day }));

  assert.equal(tracker.issues[0].comments.length, 1);
  assert.match(tracker.issues[0].comments[0], /逾期[^]*CVE-2026-2001/);
});

test('漏填 runtime，先前也沒有 runtime 的發現時，仍然不關閉 issue；已關閉的不重新開啟', async (t) => {
  const tracker = new Tracker();
  const clean = await withRuntime(t, {});
  tracker.rescan(t, { ...clean, scan: [scanned(apt)] });
  const [issue] = tracker.issues;
  assertPassed(tracker.rescan(t, { day: 7 }));
  assert.equal(issue.state, 'OPEN');
  assert.match(issue.body, /沒有檢查.*runtime/);

  assertPassed(tracker.rescan(t, { ...clean, day: 14 }));
  assert.equal(issue.state, 'CLOSED');
  const result = tracker.rescan(t, { day: 21 });
  assertPassed(result);
  assert.match(result.output, /沒有檢查.*runtime/);
  assert.equal(issue.state, 'CLOSED');
});

test('漏填 runtime 時，有例外的 runtime 發現也保留第一次發現日', async (t) => {
  const tracker = new Tracker();
  const runtime = await withRuntime(t);
  const files = ignore({ id: 'CVE-2026-2001', added: utcDay(7), expired_at: utcDay(20), purls: '[pkg:generic/node]' });
  tracker.rescan(t, runtime);
  tracker.rescan(t, { ...runtime, day: 7, files });
  tracker.rescan(t, { day: 14, files });
  assertPassed(tracker.rescan(t, { ...runtime, day: 21 }));

  assert.equal(tracker.issues[0].state, 'OPEN');
  assert.ok(row(tracker.issues[0], 'node').endsWith(`| ${utcDay(0)} |`));
});

test('一直沒有檢查 runtime 的服務，不標示沒有檢查，清空後照樣關閉', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  const result = tracker.rescan(t, { day: 7 });

  assert.doesNotMatch(result.output + tracker.issues[0].body, /沒有檢查/);
  assert.equal(tracker.issues[0].state, 'CLOSED');
});

for (const [name, options] of [
  ['漏洞 DB', { download: [{ code: 1, stderr: 'FATAL failed to download vulnerability DB: 503\n' }] }],
  ['映像', { scan: [{ args: ['image'], code: 1, stderr: 'unable to find the specified image\n' }] }],
]) {
  test(`讀不到${name}時失敗，issue 不變動，有繞過紀錄也一樣`, (t) => {
    const tracker = new Tracker();
    tracker.rescan(t, { scan: [scanned(apt)] });
    for (const args of [[], ['--bypass-file', 'gate-bypass.yaml'], ['--bypass-file=']]) {
      const result = tracker.rescan(t, { ...options, args, files: { 'gate-bypass.yaml': yamlRecords(bypassRecord('trivy-db')) } });

      assert.equal(result.code, 1, result.output);
      assert.ok(result.calls.every(({ tool }) => tool === 'trivy'));
    }
  });
}

test('其中一項檢查讀不到資料時，另一項沒有發現也不關閉 issue', async (t) => {
  const { env } = await serveNodeData(t, { advisories: [{ status: 503 }] });
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  const result = tracker.rescan(t, {
    args: ['--runtime', 'node'], tools: { docker: nodeImage('v24.23.0') }, env, files: { 'gate-bypass.yaml': yamlRecords(bypassRecord('node-security-wg')) },
  });

  assert.equal(result.code, 1, result.output);
  assert.equal(result.writes.length, 0);
});

test('重掃沒有完成時，「重掃沒有完成」與後面每一段原因都以 [gate] 開頭', async (t) => {
  const { env } = await serveNodeData(t, { advisories: [{ status: 503 }] });
  const result = new Tracker().rescan(t, { scan: [scanned(apt)], args: ['--runtime', 'node'], tools: { docker: nodeImage('v24.23.0') }, env });

  assert.equal(result.code, 1, result.output);
  const lines = blockedLines(result, 'container');
  assert.equal(lines.length, 3, result.output);
  assert.match(lines[0], /重掃沒有完成/);
  assert.match(lines[1], /OS 套件：1 筆/);
  assert.match(lines[2], /node-security-wg/);
  assert.match(result.output, /^  - CVE-2026-1001（high）/m);
});

test('內容有問題的 gate-bypass.yaml 不影響重掃', (t) => {
  assertPassed(new Tracker().rescan(t, { files: { 'gate-bypass.yaml': 'broken: [' } }));
});

test('讀取 issue 會重試；一直讀不到時失敗，不修改 issue', (t) => {
  const down = { args: ['api', 'graphql'], code: 1, stderr: 'gh: HTTP 502\n' };
  const tracker = new Tracker();
  assertPassed(tracker.rescan(t, { scan: [scanned(apt)], gh: [{ ...down, times: 2 }] }));
  assert.equal(tracker.issues.length, 1);

  const result = tracker.rescan(t, { gh: [down] });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /502/);
  assert.equal(result.writes.length, 0);
});

test('寫入 issue 失敗時工作失敗，而且不重試', (t) => {
  for (const [method, path] of [['POST', 'repos/owner/repo/issues/1/comments'], ['PATCH', 'repos/owner/repo/issues/1']]) {
    const tracker = new Tracker();
    tracker.rescan(t, { scan: [scanned(apt)] });
    const result = tracker.rescan(t, { scan: [scanned(apt, ssl)], gh: [{ args: ['api', '--method', method, path], code: 1, stderr: 'gh: HTTP 403\n' }] });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /#1.*403/);
    assert.equal(result.writes.filter(({ args }) => args[3] === path).length, 1);
  }
});

test('標題或隱藏註解以外的內容被改過時仍然找得到，並恢復原狀', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  const [issue] = tracker.issues;
  const original = issue.title;
  issue.title = '要處理的漏洞';
  issue.body = `備註\r\n${issue.body.replaceAll(utcDay(0), utcDay(5)).replaceAll('\n', '\r\n')}`;
  assertPassed(tracker.rescan(t, { day: 7, scan: [scanned(apt)] }));

  assert.equal(tracker.issues.length, 1);
  assert.equal(issue.title, original);
  assert.ok(row(issue, 'apt').endsWith(`| ${utcDay(0)} |`));
});

for (const [name, edit] of [
  ['整個清空', () => ({ body: '' })],
  ['刪掉隱藏註解', ({ body }) => ({ body: body.slice(0, body.indexOf('<!--')) })],
  ['改掉隱藏註解裡的一個字', ({ body }) => ({ body: body.replace(/(state=.{60})(.)/, (_, before, char) => before + (char === 'A' ? 'B' : 'A')) })],
  ['截斷隱藏註解', ({ body }) => ({ body: body.replace(/(state=.{60}).*/, '$1 -->') })],
  ['改壞隱藏註解，標題也被改掉', ({ body }) => ({ title: '漏洞', body: body.replace(' -->', '') })],
]) {
  test(`內文被${name}時失敗，不重新起算，也不另外開立`, (t) => {
    const tracker = new Tracker();
    tracker.rescan(t, { scan: [scanned(apt)] });
    const [issue] = tracker.issues;
    Object.assign(issue, edit(issue));

    for (const scan of [[scanned(apt)], []]) {
      const result = tracker.rescan(t, { day: 7, scan });
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /issue #1.*編輯紀錄/);
      assert.equal(result.writes.length, 0);
    }
  });
}

test('內文被換成另一個服務的內容時失敗，不另外開立', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { service: 'web', scan: [scanned(apt)] });
  tracker.rescan(t, { service: 'api', scan: [scanned(apt)] });
  tracker.issues[0].body = tracker.issues[1].body;
  const result = tracker.rescan(t, { service: 'web', day: 7, scan: [scanned(apt)] });

  assert.equal(result.code, 1, result.output);
  assert.equal(result.writes.length, 0);
});

test('一個服務的 issue 被改壞，不影響已經有 issue 的其他服務', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { service: 'web', scan: [scanned(apt)] });
  tracker.rescan(t, { service: 'api', scan: [scanned(apt)] });
  tracker.issues[0].body = '';

  assertPassed(tracker.rescan(t, { service: 'api', scan: [scanned(apt)] }));
});

test('不採用其他身分開立的 issue，就算標題與內文都相同', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt)] });
  const [copied] = tracker.issues;
  copied.mine = false;
  const { body } = copied;
  const result = tracker.rescan(t, { day: 7, scan: [scanned(apt)] });

  assertPassed(result);
  assert.match(result.output, /警告.*#1/);
  assert.equal(copied.body, body);
  assert.equal(tracker.issues.length, 2);
  assert.ok(row(tracker.issues[1], 'apt').endsWith(`| ${utcDay(7)} |`));
});

test('略過無關的 issue；同一服務有兩張時只更新最早的，並印出警告', (t) => {
  const tracker = new Tracker();
  tracker.add({});
  tracker.rescan(t, { scan: [scanned(apt)] });
  const [, issue] = tracker.issues;
  tracker.add({ title: issue.title, body: issue.body });
  const result = tracker.rescan(t);

  assertPassed(result);
  assert.match(result.output, /警告.*#3/);
  assert.deepEqual(tracker.issues.map(({ state }) => state), ['OPEN', 'CLOSED', 'OPEN']);
});

test('漏洞多到放不下時列出期限最近的，其餘仍記得第一次發現日', (t) => {
  const tracker = new Tracker();
  const many = Array.from({ length: 2000 }, (_, i) => vulnerability(`CVE-${2016 + (i % 11)}-${10_000 + ((i * 7919) % 50_000)}`, i % 3 ? 'linux-libc-dev' : `libexample${i}`));
  assertPassed(tracker.rescan(t, { scan: [scanned(...many, ssl)] }));
  const [issue] = tracker.issues;
  assert.ok(row(issue, 'libssl3'));
  assert.match(issue.body, /另外 \d+ 筆放不下/);

  // 剩下的每一筆都不是新發現
  assertPassed(tracker.rescan(t, { day: 7, scan: [scanned(...many)] }));
  assert.equal(issue.comments.length, 0);
  assertPassed(tracker.rescan(t, { day: 8, scan: [scanned(many.at(-1))] }));
  assert.ok(row(issue, many.at(-1).PkgName).endsWith(`| ${utcDay(0)} |`));

  // 全部同時是新發現時，comment 也不能超過上限
  assertPassed(tracker.rescan(t, { day: 9, scan: [scanned(...many)] }));
  assert.match(issue.comments[0], /另外 \d+ 筆見內文/);
});

test('同一個漏洞在同名套件的多個版本上只算一筆', (t) => {
  const tracker = new Tracker();
  tracker.rescan(t, { scan: [scanned(apt, { ...apt, InstalledVersion: '2.5.0' })] });

  assert.match(tracker.issues[0].body, /有 1 筆/);
  assert.match(row(tracker.issues[0], 'apt'), /2\.6\.1、2\.5\.0/);
});

for (const [name, options, pattern] of [
  ['服務名稱有不能用的字元', { service: 'web --> x' }, /rescan-service/],
  ['沒有 token', { env: { GATE_GITHUB_TOKEN: '' } }, /GATE_GITHUB_TOKEN/],
  ['不知道是哪個 repo', { env: { GITHUB_REPOSITORY: undefined } }, /GITHUB_REPOSITORY/],
]) {
  test(`${name}時失敗，尚未掃描`, (t) => {
    const result = new Tracker().rescan(t, options);

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, pattern);
    assert.equal(result.calls.length, 0);
  });
}

test('gh 卡住時中止並失敗', (t) => {
  const result = new Tracker().rescan(t, { gh: [{ args: ['api', 'graphql'], hang: true }], env: { GATE_TEST_GH_TIMEOUT_MS: '500' } });

  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /gh 太久沒有結束/);
});

test('rescan-service 是空字串時是一般的部署 gate：有漏洞或例外過期就擋下，不呼叫 gh', (t) => {
  for (const files of [{}, ignore({ added: utcDay(-30), expired_at: utcDay(0) })]) {
    const result = runGate(t, {
      args: ['container', '--image', 'app:latest', '--rescan-service='],
      cwd: createProject(t, files),
      tools: { trivy: trivy({ scan: [scanned(apt)] }), gh: [] },
      env: { GATE_GITHUB_TOKEN: token },
    });

    assert.equal(result.code, 1, result.output);
    assert.ok(result.calls.every(({ tool, env }) => tool !== 'gh' && !Object.values(env).includes(token)));
  }
});
