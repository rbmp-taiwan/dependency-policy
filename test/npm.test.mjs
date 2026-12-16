import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';

const npmProject = {
  'package.json': { name: 'fixture', version: '1.0.0' },
  'package-lock.json': { name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: {} },
};

/** 乾淨專案的 npm 替身；overrides 放在前面，優先採用。 */
const npm = (...overrides) => [
  ...overrides,
  { args: ['--version'], stdout: '11.18.0\n' },
  { args: ['ci'], stdout: 'added 1 package\n' },
  { args: ['audit', 'signatures'], stdout: '1 package has a verified registry signature\n' },
];

const auditCi = (...overrides) => [
  ...overrides,
  { args: ['--version'], stdout: '7.1.1\n' },
  { stdout: 'Passed npm security audit.\n' },
];

const cleanTools = { npm: npm(), 'audit-ci': auditCi() };

/** 只留下真正的檢查步驟，略過查版本的呼叫。 */
const steps = (calls) => calls.filter(({ args }) => args[0] !== '--version');

test('乾淨的專案通過', (t) => {
  const result = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  assert.equal(result.code, 0, result.output);
  assert.deepEqual(
    steps(result.calls).map(({ tool, args }) => [tool, args[0]]),
    [['npm', 'ci'], ['npm', 'audit'], ['audit-ci', '--high']],
  );
});

// 輸出取自真實的 audit-ci 7.1.1
for (const [severity, advisory] of [
  ['high', 'GHSA-35jh-r3h4-6jhm|lodash'],
  ['critical', 'GHSA-xvch-5gv4-984h|minimist'],
]) {
  test(`有 ${severity} 漏洞時擋下，並指出漏洞與套件`, (t) => {
    const finding = {
      stdout: `Found vulnerable advisory paths:\n${advisory}\n`,
      stderr: `Failed security audit due to ${severity} vulnerabilities.\n`,
      code: 1,
    };
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, npmProject),
      tools: { npm: npm(), 'audit-ci': auditCi({ args: ['--high'], ...finding }) },
    });

    assert.notEqual(result.code, 0);
    assert.ok(result.output.includes(advisory), result.output);
    assert.match(result.output, /擋下：漏洞檢查未通過/);
  });
}

test('簽章驗證失敗時擋下，不再往下檢查', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: {
      ...cleanTools,
      npm: npm({ args: ['audit', 'signatures'], stdout: '1 package has an invalid registry signature\n', code: 1 }),
    },
  });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /擋下：簽章驗證未通過/);
  assert.equal(steps(result.calls).at(-1).tool, 'npm');
});

test('安裝失敗時擋下，而且不說成檢查到漏洞', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: { ...cleanTools, npm: npm({ args: ['ci'], stderr: 'npm error code EUSAGE\n', code: 1 }) },
  });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /擋下：安裝失敗/);
  assert.match(result.output, /EUSAGE/);
  assert.doesNotMatch(result.output, /漏洞檢查未通過|簽章驗證未通過/);
  assert.equal(steps(result.calls).length, 1);
});

test('安裝時不執行依賴的安裝腳本', (t) => {
  const { calls } = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  const install = calls.find(({ tool, args }) => tool === 'npm' && args[0] === 'ci');
  assert.ok(install.args.includes('--ignore-scripts'), install.args.join(' '));
});

test('門檻只設在 high，moderate 以下不擋', (t) => {
  const { calls } = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  const { args } = steps(calls).find(({ tool }) => tool === 'audit-ci');
  assert.ok(args.includes('--high'));
  assert.ok(!args.some((arg) => /^--(moderate|low)/.test(arg)), args.join(' '));
});

// 專案的 .npmrc 寫 omit=dev 或環境有 NODE_ENV=production 時，npm 會默默略過 dev 依賴
test('每個步驟都納入 dev 依賴，不受專案設定影響', (t) => {
  const { calls } = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  for (const { tool, args } of steps(calls)) {
    assert.ok(args.some((arg) => arg.endsWith('--include=dev')), `${tool} ${args.join(' ')}`);
  }
});

test('lockfile-dir 可指向 monorepo 裡的任一份 lockfile，每個步驟都在那裡執行', (t) => {
  const root = createProject(t, {
    'package.json': { name: 'root', version: '1.0.0' },
    'services/api/package.json': npmProject['package.json'],
    'services/api/package-lock.json': npmProject['package-lock.json'],
  });
  const result = runGate(t, { args: ['npm', '--lockfile-dir', 'services/api'], cwd: root, tools: cleanTools });

  assert.equal(result.code, 0, result.output);
  assert.equal(steps(result.calls).length, 3);
  for (const { cwd } of steps(result.calls)) assert.equal(cwd, join(root, 'services', 'api'));
});

test('lockfile-dir 裡沒有 package-lock.json 時擋下，並指出路徑', (t) => {
  const root = createProject(t, npmProject);
  const result = runGate(t, { args: ['npm', '--lockfile-dir', 'services/web'], cwd: root, tools: cleanTools });

  assert.notEqual(result.code, 0);
  assert.ok(result.output.includes(join('services', 'web', 'package-lock.json')), result.output);
  assert.equal(steps(result.calls).length, 0);
});

test('參數名稱打錯時擋下，不會默默改用預設值', (t) => {
  const result = runGate(t, { args: ['npm', '--lockfile-dri', 'services/api'], cwd: createProject(t, npmProject), tools: cleanTools });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /--lockfile-dri/);
  assert.equal(result.calls.length, 0);
});

test('不認得的子命令擋下，並列出可用的子命令', (t) => {
  const result = runGate(t, { args: ['nmp'], cwd: createProject(t, npmProject), tools: cleanTools });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /nmp/);
  assert.match(result.output, /用法/);
  assert.doesNotMatch(result.output, /TypeError/);
});

for (const version of ['11.17.9', '10.9.9']) {
  test(`npm ${version} 低於版本下限時擋下，不開始安裝`, (t) => {
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, npmProject),
      tools: { ...cleanTools, npm: npm({ args: ['--version'], stdout: `${version}\n` }) },
    });

    assert.notEqual(result.code, 0);
    assert.ok(result.output.includes(version) && result.output.includes('11.18.0'), result.output);
    assert.equal(steps(result.calls).length, 0);
  });
}

test('npm 12 滿足版本下限', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: { ...cleanTools, npm: npm({ args: ['--version'], stdout: '12.0.0\n' }) },
  });

  assert.equal(result.code, 0, result.output);
});

test('PATH 上的 audit-ci 不是釘住的版本時擋下', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: { ...cleanTools, 'audit-ci': auditCi({ args: ['--version'], stdout: '8.0.0\n' }) },
  });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /audit-ci.*8\.0\.0/);
  assert.equal(steps(result.calls).length, 0);
});

test('找不到外部工具時擋下，並指出是哪一個', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: { 'audit-ci': auditCi() },
  });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /擋下：.*npm/);
  assert.doesNotMatch(result.output, /at ChildProcess|node:internal/);
});

test('npm 在 stderr 印警告時，不影響版本檢查', (t) => {
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, npmProject),
    tools: { ...cleanTools, npm: npm({ args: ['--version'], stdout: '11.18.0\n', stderr: 'npm warn Unknown project config\n' }) },
  });

  assert.equal(result.code, 0, result.output);
});
