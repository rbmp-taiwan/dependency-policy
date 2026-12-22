// 用官方 Renovate 映像驗證中央 preset（default.json）。需要 Docker：
//   node --test test/renovate/dry-run.mjs
// 範例專案的 renovate.json 只引用 preset 一行；版本與發布時間由 sandbox.mjs 提供。
// dry-run 只算出會開哪些分支，不會真的開 PR 或合併。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codeBlocks } from '../helpers/skill.mjs';

const IMAGE = 'ghcr.io/renovatebot/renovate:45.38.0@sha256:a1ea1f30a26c3d3ae6fdfcaa1698d715a7c6edb11a20da25f72b29ad39475979';
const here = dirname(fileURLToPath(import.meta.url));
const preset = join(here, '..', '..', 'default.json');
const outputs = [];
after(() => outputs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function docker(entrypoint, args, options = []) {
  const result = spawnSync('docker', [
    'run', '--rm', '--network', 'none', ...options,
    '--mount', `type=bind,source=${preset},target=/preset/default.json,readonly`,
    '--entrypoint', entrypoint, IMAGE, ...args,
  ], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

function dryRun(override, consumer = 'consumer') {
  const output = mkdtempSync(join(tmpdir(), 'renovate-dry-run-'));
  outputs.push(output);
  const hosts = ['api.github.com', 'registry.npmjs.org', 'ghcr.io', 'index.docker.io', 'hub.docker.com'];
  docker('node', [
    '/sandbox/sandbox.mjs', `/sandbox/${consumer}`, '/preset/default.json', '/output/result.json',
    ...(override ? [JSON.stringify(override)] : []),
  ], [
    '--user', '0', // 假的 registry 要聽 443
    ...hosts.flatMap((host) => ['--add-host', `${host}:127.0.0.1`]),
    '--mount', `type=bind,source=${here},target=/sandbox,readonly`,
    '--mount', `type=bind,source=${output},target=/output`,
  ]);
  const { config, branches } = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
  assert.ok(config && branches, 'Renovate 的 log 裡找不到設定或分支');
  return { config, branches };
}

const upgrades = (branch) => branch.upgrades
  .map((u) => `${u.manager} ${u.depName} ${u.updateType} ${u.newValue}`)
  .sort();

it('preset 通過 renovate-config-validator', () => {
  docker('renovate-config-validator', ['--strict', '--no-global', '/preset/default.json']);
});

describe('只引用 preset 一行的專案', () => {
  let config;
  let branches;
  before(() => { ({ config, branches } = dryRun()); });

  const branchOf = (depName, updateType) => branches.find((b) =>
    b.upgrades.some((u) => u.depName === depName && (!updateType || u.updateType === updateType)))
    ?? assert.fail(`沒有 ${depName} 的分支`);
  const weekly = () => branchOf('example-settled');

  it('非 major 合成一個 PR，含三處中央引用，每週開一次並自動合併', () => {
    assert.deepEqual(upgrades(weekly()), [
      'cloudbuild ghcr.io/rbmp-taiwan/dependency-policy-gate minor v1.1.0',
      'dockerfile example-base digest 24',
      'dockerfile example-base pinDigest 24', // 來自 config:best-practices
      'github-actions rbmp-taiwan/dependency-policy minor v1.1.0',
      'npm example-range minor ^1.0.0', // 只更新 lockfile，見下面的測試
      'npm example-settled minor 1.1.0',
      'renovate-config rbmp-taiwan/dependency-policy minor v1.1.0',
    ]);
    assert.deepEqual(weekly().schedule, ['* * * * 1']);
    assert.equal(weekly().timezone, 'Asia/Taipei');
    assert.equal(weekly().automerge, true);
  });

  it('自動合併由 Renovate 等 check 成功後經 PR 執行', () => {
    assert.equal(weekly().automergeType, 'pr');
    assert.equal(weekly().platformAutomerge, false);
    assert.equal(weekly().ignoreTests, false);
  });

  it('npm 新版未滿 3 天不會進入任何 PR', () => {
    assert.deepEqual(branches.filter((b) => b.upgrades.some((u) => u.depName === 'example-fresh')), []);
  });

  // 找不到鎖定版本時，pin 會釘到最新版而不經過冷卻期；改用 auto 後根本不會產生更新。
  it('範圍寫法的 devDependency 找不到鎖定版本時，不會被釘成精確版本', () => {
    assert.deepEqual(branches.filter((b) => b.upgrades.some((u) => u.depName === 'example-range-unlocked')), []);
  });

  it('範圍寫法的 devDependency 只在 lockfile 升到滿 3 天的版本，範圍寫法不變', () => {
    const range = weekly().upgrades.filter((u) => u.depName === 'example-range');
    assert.deepEqual(range.map(({ updateType, isLockfileUpdate, newValue, newVersion }) =>
      ({ updateType, isLockfileUpdate, newValue, newVersion })), [
      { updateType: 'minor', isLockfileUpdate: true, newValue: '^1.0.0', newVersion: '1.1.0' },
    ]);
  });

  it('一般套件的 major 各自開 PR，不自動合併', () => {
    for (const name of ['example-major-a', 'example-major-b']) {
      assert.deepEqual(upgrades(branchOf(name)), [`npm ${name} major 2.0.0`]);
      assert.equal(branchOf(name).automerge, false);
    }
  });

  it('中央元件的 major 三處合成一個 PR，不自動合併，也不提出 pre-release', () => {
    const major = branchOf('rbmp-taiwan/dependency-policy', 'major');
    assert.deepEqual(upgrades(major), [
      'cloudbuild ghcr.io/rbmp-taiwan/dependency-policy-gate major v2.0.0',
      'github-actions rbmp-taiwan/dependency-policy major v2.0.0',
      'renovate-config rbmp-taiwan/dependency-policy major v2.0.0',
    ]);
    assert.equal(major.automerge, false);
  });

  it('安全修補各自開 PR、不受排程限制、自動合併，但未滿 3 天仍要等', () => {
    const settled = branchOf('example-vuln-settled');
    assert.deepEqual(upgrades(settled), ['npm example-vuln-settled patch 1.0.1']);
    assert.deepEqual(settled.schedule, []);
    assert.equal(settled.automerge, true);
    assert.notEqual(settled.pendingChecks, true);
    assert.equal(branchOf('example-vuln-fresh').pendingChecks, true);
    assert.notEqual(config.toolSettings?.minimumReleaseAgeExcludeSecurityUpdates, true);
  });

  it('不開 lock file maintenance 的 PR', () => {
    assert.deepEqual(branches.filter((b) => b.isLockFileMaintenance).map((b) => b.branchName), []);
  });
});

describe('在 renovate.json 加上自己設定的專案', () => {
  let config;
  let branches;
  before(() => {
    ({ config, branches } = dryRun({
      extends: ['github>rbmp-taiwan/dependency-policy#v1.0.0'],
      baseBranchPatterns: ['develop'],
      automerge: false,
      minimumReleaseAge: '7 days',
    }));
  });

  // local 平台不處理 baseBranchPatterns，只能確認設定解析後的值。
  it('可以覆寫 baseBranchPatterns', () => {
    assert.deepEqual(config.baseBranchPatterns, ['develop']);
  });

  it('automerge: false 會關掉所有自動合併', () => {
    assert.ok(branches.length > 0);
    assert.deepEqual(branches.filter((b) => b.automerge).map((b) => b.branchName), []);
  });

  it('自訂的冷卻期不會拆散中央元件的三處引用，也不會卡住 Docker digest', () => {
    const weekly = branches.find((b) => b.upgrades.some((u) => u.depName === 'example-settled'));
    const names = upgrades(weekly);
    for (const expected of [
      'cloudbuild ghcr.io/rbmp-taiwan/dependency-policy-gate minor v1.1.0',
      'github-actions rbmp-taiwan/dependency-policy minor v1.1.0',
      'renovate-config rbmp-taiwan/dependency-policy minor v1.1.0',
      'dockerfile example-base digest 24',
    ]) assert.ok(names.includes(expected), `${expected} 不在 ${names.join(', ')}`);
  });
});

describe('兩份 lockfile，其中 admin 沒有驗證指令的專案', () => {
  // 規則取自導入 skill 的說明，確認照著寫真的有效
  const [rule] = codeBlocks('references/components.md', 'json').map((code) => JSON.parse(code.replaceAll('__LOCKFILE_DIR__', 'admin')));
  let branches;
  before(() => {
    ({ branches } = dryRun({ extends: ['github>rbmp-taiwan/dependency-policy#v1.0.0'], packageRules: [rule] }, 'two-lockfiles'));
  });
  const branchesOf = (file) => branches.filter((b) => b.upgrades.some((u) => u.packageFile === file));

  it('admin 的升級另開 PR，包括安全修補，都不自動合併', () => {
    const admin = branchesOf('admin/package.json');
    assert.deepEqual(admin.flatMap(upgrades).sort(), ['npm example-settled minor 1.1.0', 'npm example-vuln-settled patch 1.0.1']);
    assert.deepEqual(admin.map((b) => b.automerge), admin.map(() => false));
  });

  it('其他檔案的升級不受影響，照常自動合併', () => {
    const root = branchesOf('package.json');
    assert.deepEqual(root.flatMap(upgrades), ['npm example-settled minor 1.1.0', 'renovate-config rbmp-taiwan/dependency-policy minor v1.1.0']);
    assert.deepEqual(root.map((b) => b.automerge), [true]);
  });
});
