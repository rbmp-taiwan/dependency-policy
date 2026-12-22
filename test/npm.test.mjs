import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { auditCi, auditReport, lockedLodash, npm, npmProject, registry as defaultRegistry, steps } from './helpers/npm-tools.mjs';
import { serveRegistry } from './helpers/registry.mjs';

const cleanTools = { npm: npm(), 'audit-ci': auditCi() };

test('乾淨的專案通過', (t) => {
  const result = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  assert.equal(result.code, 0, result.output);
  assert.deepEqual(
    steps(result.calls).map(({ tool, args }) => [tool, ...args.slice(0, 2)].join(' ')),
    ['npm ci --ignore-scripts', 'npm audit signatures', 'npm audit --json', 'audit-ci --high --package-manager'],
  );
  // 和 registry 比對讀的是套件的 metadata，不執行 npm pack
  assert.deepEqual(result.registryRequests.map(({ path }) => path), ['lodash']);
});

test('依序印出安裝、簽章驗證、和 registry 比對、漏洞檢查的耗時', (t) => {
  const result = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

  assert.equal(result.code, 0, result.output);
  const timed = result.output.split('\n').filter((line) => /^\[gate\] .*（.*耗時 \d+\.\d 秒）$/.test(line));
  assert.deepEqual(timed.map((line) => line.replace(/\d+\.\d 秒/, 'N 秒')), [
    '[gate] 安裝完成（npm ci，耗時 N 秒）',
    '[gate] 簽章驗證通過（npm audit signatures，耗時 N 秒）',
    '[gate] lockfile 的 1 個套件和 registry 上的內容一致（耗時 N 秒）',
    '[gate] 漏洞檢查通過（npm audit、audit-ci，耗時 N 秒）',
  ]);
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
      tools: {
        npm: npm({ args: ['audit', '--json'], stdout: auditReport({ [advisory.split('|')[1]]: { severity } }), code: 1 }),
        'audit-ci': auditCi({ args: ['--high'], ...finding }),
      },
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
      npm: npm({ args: ['audit', 'signatures'], stdout: '{"invalid":[{"name":"lodash","version":"4.17.11","code":"EINTEGRITYSIGNATURE"}],"missing":[]}', code: 1 }),
    },
  });

  assert.notEqual(result.code, 0);
  assert.match(result.output, /擋下：簽章驗證未通過/);
  assert.match(result.output, /lodash@4\.17\.11/);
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

// 這些設定寫在專案的 .npmrc 或環境變數時，npm 會少查依賴或完全不查，帶漏洞的專案照樣通過（npm 11.18、12.2 實測）。
// 命令列參數的優先順序最高，所以每個步驟都要帶
for (const [flag, setting] of [
  ['--include=dev', 'omit=dev 或 NODE_ENV=production'],
  ['--include=optional', 'omit=optional'],
  ['--include=peer', 'omit=peer'],
  ['--offline=false', 'offline=true'],
  ['--workspaces=null', 'workspaces=false'],
  // lockfile-dir 剛好是上層專案的 workspace 時，npm 會改查上層的 lockfile
  ['--prefix=.', '上層專案的 workspaces'],
]) {
  test(`每個步驟都帶 ${flag}，不受 ${setting} 影響`, (t) => {
    const { calls } = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: cleanTools });

    assert.equal(steps(calls).length, 4);
    for (const { tool, args } of steps(calls)) {
      // 經由 audit-ci 轉交給 npm 的參數前面有反斜線
      assert.ok(args.includes(tool === 'npm' ? flag : `\\${flag}`), `${tool} ${args.join(' ')}`);
    }
  });
}

test('和 registry 比對時，這些參數一樣蓋過專案的設定', (t) => {
  // offline=true 時只看快取，查不到就失敗
  const result = runGate(t, { args: ['npm'], cwd: createProject(t, { ...npmProject, '.npmrc': 'offline=true\n' }), tools: cleanTools });

  assert.equal(result.code, 0, result.output);
  assert.deepEqual(result.registryRequests.map(({ path }) => path), ['lodash']);
});

// 這個設定沒有參數可以蓋過：npm 只會查列出的 workspace。輸出取自真實的 npm 12.2.3
for (const [npmVersion, response] of [
  ['以錯誤回報', { stderr: 'npm error code ENOWORKSPACES\nnpm error This command does not support workspaces.\n', code: 1 }],
  ['印出設定值', { stdout: 'packages/a\n' }],
]) {
  test(`npm 設定了 workspace（npm ${npmVersion}）時擋下，不會只查一部分依賴`, (t) => {
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, npmProject),
      tools: { ...cleanTools, npm: npm({ args: ['config', 'get', 'workspace'], ...response }) },
    });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：.*workspace/);
    assert.equal(steps(result.calls).length, 0);
  });
}

const noDependencies = { name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.0.0' } } };
// 取自真實的 npm 12.2.3：沒有任何依賴時以失敗結束
const nothingToVerify = { args: ['audit', 'signatures'], stdout: '{"error":{"summary":"found no installed dependencies to audit","detail":""}}', code: 1 };

for (const [name, packages] of [
  ['完全沒有依賴', noDependencies.packages],
  ['只有自己的 workspace', {
    '': { name: 'fixture', version: '1.0.0', workspaces: ['packages/*'] },
    'node_modules/a': { resolved: 'packages/a', link: true },
    'packages/a': { version: '1.0.0' },
  }],
]) {
  test(`lockfile ${name}時通過，不驗證簽章`, (t) => {
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, { ...npmProject, 'package-lock.json': { ...noDependencies, packages } }),
      tools: { ...cleanTools, npm: npm(nothingToVerify) },
    });

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /沒有依賴/);
    assert.equal(steps(result.calls)[0].args[0], 'ci');
  });
}

for (const [name, files] of [
  ['lockfile 有依賴', {}],
  ['只有 workspace 裡有依賴', {
    'package-lock.json': {
      ...noDependencies,
      packages: { ...noDependencies.packages, 'packages/a': { version: '1.0.0' }, 'packages/a/node_modules/lodash': lockedLodash },
    },
  }],
]) {
  test(`${name}時，npm 說沒有依賴也不放行`, (t) => {
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, { ...npmProject, ...files }),
      tools: { ...cleanTools, npm: npm(nothingToVerify) },
    });

    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /擋下：簽章驗證無法完成/);
  });
}

for (const [file, content] of [
  ['audit-ci.jsonc', { allowlist: [{ 'GHSA-35jh-r3h4-6jhm': { active: true } }] }],
  ['gate-bypass.yaml', '- source: npm-advisories\n'],
]) {
  test(`沒有依賴時照樣驗證 ${file}`, (t) => {
    const result = runGate(t, {
      args: ['npm'],
      cwd: createProject(t, { ...npmProject, 'package-lock.json': noDependencies, [file]: content }),
      tools: cleanTools,
    });

    assert.equal(result.code, 1, result.output);
    assert.ok(result.output.includes(file), result.output);
  });
}

test('lockfile-dir 可指向 monorepo 裡的任一份 lockfile，每個步驟都在那裡執行', (t) => {
  const root = createProject(t, {
    'package.json': { name: 'root', version: '1.0.0' },
    'services/api/package.json': npmProject['package.json'],
    'services/api/package-lock.json': npmProject['package-lock.json'],
  });
  const registry = serveRegistry(t, defaultRegistry());
  // 和 registry 比對也照那裡的 .npmrc
  writeFileSync(join(root, 'services', 'api', '.npmrc'), `${registry.url.replace(/^http:/, '')}:_authToken=api-token\n`);
  const result = runGate(t, { args: ['npm', '--lockfile-dir', 'services/api'], cwd: root, tools: cleanTools, env: { npm_config_registry: registry.url } });

  assert.equal(result.code, 0, result.output);
  assert.equal(steps(result.calls).length, 4);
  for (const { cwd } of steps(result.calls)) assert.equal(cwd, join(root, 'services', 'api'));
  assert.deepEqual(registry.requests(), [{ path: 'lodash', authorization: 'Bearer api-token' }]);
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

for (const version of ['11.17.9', '10.9.9', '11.18.0-pre.1', '12.0.0-pre.1', 'latest']) {
  test(`npm ${version} 不是版本下限以上的正式版時擋下，不開始安裝`, (t) => {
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
