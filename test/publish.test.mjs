// 推送 gate 映像：以子行程執行 publish.sh，docker 與 gh 換成替身，只看結束碼、輸出與呼叫。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installStubs, readCalls } from './helpers/gate.mjs';

const script = fileURLToPath(new URL('../release/publish.sh', import.meta.url));
// Windows 的 PATH 上可能是 WSL 的 bash，讀不到 Windows 的路徑
const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';

const image = 'ghcr.io/owner/gate';
const ref = `${image}:v1.0.0`;
const digest = `sha256:${'ab'.repeat(32)}`;

const inspected = { args: ['buildx', 'imagetools', 'inspect', ref] };
const published = { ...inspected, includes: ['--format'], stdout: `"${digest}"\n` };
// 以下輸出取自真實的 buildx 與 GitHub API
const tagMissing = { ...inspected, stderr: `ERROR: ${ref}: not found\n`, code: 1 };
const forbidden = { ...inspected, stderr: 'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token?scope=repository%3Aowner%2Fgate%3Apull&service=ghcr.io: 403 Forbidden\n', code: 1 };
const apiError = (status, message) => ({ stdout: JSON.stringify({ message, status: String(status) }), stderr: `gh: ${message} (HTTP ${status})\n`, code: 1 });

function publish(t, { inspect, docker = [], gh = [] }) {
  const stubs = installStubs(t, { docker: [...docker, published, inspect, { args: ['tag'] }, { args: ['push'], stdout: 'pushed\n' }], gh });
  const { error, status, stdout, stderr } = spawnSync(bash, [script, image, 'v1.0.0'], { env: { ...process.env, PATH: stubs, Path: undefined }, encoding: 'utf8' });
  if (error) throw error;
  const calls = readCalls(stubs);
  return { code: status, stdout, output: stdout + stderr, pushed: calls.some(({ args }) => args[0] === 'push'), calls };
}

function assertPublished(result) {
  assert.equal(result.code, 0, result.output);
  assert.equal(result.stdout, `${ref}@${digest}\n`);
  assert.deepEqual(result.calls.filter(({ args }) => ['tag', 'push'].includes(args[0])).map(({ args }) => args), [
    ['tag', 'dependency-policy-gate:local', ref],
    ['push', ref],
  ]);
}

function assertStopped(result, pattern) {
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, pattern);
  assert.equal(result.stdout, '');
  assert.equal(result.pushed, false);
}

test('tag 還不存在時推送，並印出帶 digest 的引用', (t) => {
  const result = publish(t, { inspect: tagMissing });

  assertPublished(result);
  assert.ok(result.calls.every(({ tool }) => tool === 'docker'));
});

test('tag 已經存在時不覆寫', (t) => {
  assertStopped(publish(t, { inspect: { ...inspected, stdout: `Name: ${ref}\n` } }), /已經存在/);
});

test('第一次發布：registry 回 403，GitHub 確認套件不存在時推送', (t) => {
  const result = publish(t, { inspect: forbidden, gh: [{ args: ['api', 'orgs/owner/packages/container/gate'], ...apiError(404, 'Package not found.') }] });

  assertPublished(result);
});

for (const [name, response] of [
  ['套件已經存在', { stdout: '{"name":"gate","package_type":"container"}' }],
  ['沒有權限查詢', apiError(403, 'You need at least read:packages scope to get a package.')],
  ['API 的路徑不對', apiError(404, 'Not Found')],
  ['GitHub 中斷', apiError(503, 'Service Unavailable')],
  ['連不上 GitHub', { stderr: 'error connecting to api.github.com\n', code: 1 }],
  ['訊息相同但不是 404', apiError(500, 'Package not found.')],
]) {
  test(`registry 回 403，而${name}時不推送`, (t) => {
    assertStopped(publish(t, { inspect: forbidden, gh: [response] }), /無法確認[^]*403 Forbidden/);
  });
}

for (const [name, stderr] of [
  ['沒有登入', 'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 401 Unauthorized\n'],
  ['連不上 registry', 'ERROR: failed to do request: Head "https://ghcr.io/v2/owner/gate/manifests/v1.0.0": dial tcp: lookup ghcr.io: no such host\n'],
  ['找不到別的東西', 'ERROR: builder: not found\n'],
]) {
  test(`${name}時無法確認 tag 是否存在，不推送`, (t) => {
    const result = publish(t, { inspect: { ...inspected, stderr, code: 1 }, gh: [apiError(404, 'Package not found.')] });

    assertStopped(result, /無法確認/);
    assert.ok(result.calls.every(({ tool }) => tool === 'docker'));
  });
}

test('推送失敗，或推送後讀不到 digest 時失敗，不印出引用', (t) => {
  for (const response of [{ args: ['push'], stderr: 'denied\n', code: 1 }, { ...published, stdout: 'null\n' }]) {
    const result = publish(t, { inspect: tagMissing, docker: [response] });

    assert.notEqual(result.code, 0, result.output);
    assert.equal(result.stdout, '');
  }
});
