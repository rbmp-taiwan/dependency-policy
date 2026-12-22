// 每週重掃的 workflow：所有專案都有 lockfile 重掃，容器專案另外加上映像重掃。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { composeRescan, render, stepsFor } from '../helpers/skill.mjs';

const ecosystems = stepsFor('templates/common/rescan.yml');

test('每個有範本的生態系都有 lockfile 重掃的 job', () => {
  assert.deepEqual(ecosystems, ['templates/npm/rescan-jobs.yml']);
});

for (const image of [false, true]) {
  describe(image ? '容器專案' : '沒有容器的專案', () => {
    for (const path of ecosystems) {
      const { on, jobs, concurrency, permissions } = parse(render(composeRescan(path, { image })));
      const lockfileJobs = Object.entries(jobs).filter(([name]) => name !== 'image');

      test('定期執行，也能手動執行；workflow 本身沒有權限，而且不會同時執行兩次', () => {
        assert.deepEqual(Object.keys(on).sort(), ['schedule', 'workflow_dispatch']);
        assert.deepEqual(permissions ?? {}, {});
        assert.equal(concurrency['cancel-in-progress'], false);
        assert.doesNotMatch(concurrency.group, /github\.(ref|run_id|event)/);
      });

      test(image ? '有 lockfile 重掃與映像重掃的 job' : '只有 lockfile 重掃的 job', () => {
        assert.equal(lockfileJobs.length, 1);
        assert.equal('image' in jobs, image);
      });

      test('lockfile 重掃只有 contents: read 與 issues: write，不需要 GCP', () => {
        for (const [, job] of lockfileJobs) {
          assert.deepEqual(job.permissions, { contents: 'read', issues: 'write' });
          assert.ok(!job.steps.some(({ uses }) => uses?.startsWith('google-github-actions/')));
        }
      });
    }
  });
}

describe('npm 的 lockfile 重掃', () => {
  const job = parse(render(composeRescan('templates/npm/rescan-jobs.yml', { image: false }))).jobs['npm-lockfile'];

  test('每份 lockfile 一筆，各自以重掃模式執行 npm 入口；其中一份失敗，其他照常', () => {
    const gate = job.steps.find(({ uses }) => uses?.startsWith('rbmp-taiwan/dependency-policy/npm@'));
    assert.deepEqual(gate.with, { 'lockfile-dir': '${{ matrix.lockfile-dir }}', rescan: true });
    assert.deepEqual(job.strategy.matrix['lockfile-dir'], ['.']);
    assert.equal(job.strategy['fail-fast'], false);
  });

  test('不安裝依賴，也不需要其他步驟', () => {
    assert.deepEqual(job.steps.map(({ uses, run }) => (uses ?? run).split('@')[0]), ['actions/checkout', 'rbmp-taiwan/dependency-policy/npm']);
  });
});
