// 容器專案的範本：Cloud Build 設定、例外清單，以及每週重掃的 workflow。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { createProject, installStubs, readCalls, runGate } from '../helpers/gate.mjs';
import { distrolessImage, serveNodeData } from '../helpers/node-runtime.mjs';
import { auditCi, npm, npmProject } from '../helpers/npm-tools.mjs';
import { utcDay } from '../helpers/records.mjs';
import { composeSteps, placeholders, readSkillFile, render, skillFiles, stepsFor } from '../helpers/skill.mjs';
import { scanned, trivy, vulnerability } from '../helpers/trivy-tool.mjs';

describe('Cloud Build 範本', () => {
  const shell = 'templates/common/cloud-build.yml';
  const ecosystems = stepsFor(shell);
  const compose = (path, values) => {
    const text = Object.entries(values).reduce((result, [name, value]) => result.replaceAll(name, value), composeSteps(shell, path));
    return parse(render(text)).steps;
  };
  const values = { __GATE_IMAGE__: 'gate', __RUNTIME__: 'node', __IMAGE__: 'app:latest' };

  test('每一步的映像都在導入時代入，範本不寫死', () => {
    for (const path of ecosystems) {
      const images = parse(composeSteps(shell, path)).steps.map(({ name }) => name);
      assert.deepEqual(images.filter((name) => placeholders(name)[0] !== name), [], path);
    }
  });

  test('每個有範本的生態系都有 Cloud Build 步驟', () => {
    assert.deepEqual(ecosystems, skillFiles.filter((path) => path.endsWith('/deploy-steps.yml')).map((path) => path.replace('/deploy-steps.yml', '/cloud-build-steps.yml')));
  });

  for (const path of ecosystems) {
    test(`${path}：生態系入口在 build 之前，container 入口在 build 與 push 之間，檢查的是同一個映像`, () => {
      const steps = compose(path, values);
      const position = (match) => steps.findIndex(match);
      const ecosystem = position(({ name, args }) => name === 'gate' && args[0] !== 'container');
      const build = position(({ args }) => args[0] === 'build');
      const container = position(({ name, args }) => name === 'gate' && args[0] === 'container');
      const push = position(({ args }) => args[0] === 'push');
      const deploy = position(({ args }) => args[0] === 'run');
      assert.ok(ecosystem !== -1 && ecosystem < build && build < container && container < push && push < deploy, JSON.stringify(steps));
      for (const index of [build, container, push, deploy]) assert.ok(steps[index].args.some((arg) => arg.endsWith('app:latest')));
      // 預設依序執行；這些欄位會讓 gate 失敗後仍往下走
      for (const step of steps) assert.deepEqual(Object.keys(step).filter((key) => /^(waitFor|allow)/.test(key)), []);
    });
  }

  test('gate 接受範本裡的參數', async (t) => {
    const { env } = await serveNodeData(t);
    const steps = compose('templates/npm/cloud-build-steps.yml', values).filter(({ name }) => name === 'gate');
    assert.equal(steps.length, 2);
    for (const { args } of steps) {
      const { code, output } = runGate(t, {
        args,
        cwd: createProject(t, npmProject),
        tools: { npm: npm(), 'audit-ci': auditCi(), trivy: trivy(), docker: distrolessImage('v24.24.0') },
        env,
      });
      assert.equal(code, 0, output);
    }
  });
});

// 映像裡沒有支援的 runtime 時，代入值是空字串
test('每個範本的 runtime 都可以代入空字串', () => {
  const values = skillFiles.filter((path) => /^templates\/.*\.yml$/.test(path) && readSkillFile(path).includes('__RUNTIME__')).map((path) => {
    const line = readSkillFile(path).split('\n').find((text) => text.includes('__RUNTIME__'));
    const parsed = parse(line.trim().replace('__RUNTIME__', '').replaceAll(/__[A-Z_]+__/g, 'example'));
    return [path, parsed.runtime ?? parsed.args.at(-1)];
  });
  assert.deepEqual(values, [
    ['templates/common/cloud-build.yml', '--runtime='],
    ['templates/common/deploy-cloud-run.yml', ''],
    ['templates/common/rescan.yml', ''],
  ]);
});

describe('.trivyignore.yaml 範本', () => {
  const list = readSkillFile('templates/common/trivyignore.yaml');
  const check = (t, text) => runGate(t, {
    args: ['container', '--image=app:latest'],
    cwd: createProject(t, { '.trivyignore.yaml': text }),
    tools: { trivy: trivy({ scan: [scanned(vulnerability('CVE-2026-12345', 'apt'))] }) },
  });

  test('空的清單格式正確，不放行任何漏洞', (t) => {
    const { code, output } = check(t, list);
    assert.equal(code, 1, output);
    assert.match(output, /CVE-2026-12345/);
    assert.doesNotMatch(output, /trivyignore\.yaml/);
  });

  test('照註解裡的範例填寫的例外會生效', (t) => {
    const example = list.split('\n').filter((line) => /^# {3}/.test(line)).map((line) => line.slice(2)).join('\n')
      .replace('CVE-xxxx-xxxxx', 'CVE-2026-12345').replace('<今天>', utcDay(0)).replace('<到期日>', utcDay(30));
    const { code, output } = check(t, list.replace('vulnerabilities: []', () => `vulnerabilities:\n${example}`));
    assert.equal(code, 0, output);
    assert.match(output, /例外放行 CVE-2026-12345/);
  });
});

describe('每週重掃範本', () => {
  const { on, jobs, concurrency, permissions } = parse(render(readSkillFile('templates/common/rescan.yml')));
  const [job] = Object.values(jobs);
  const step = (action) => job.steps.findIndex(({ uses }) => uses?.startsWith(action));
  const query = job.steps.findIndex(({ id }) => id === 'image');

  test('定期執行，也能手動執行；權限剛好夠用，而且不會同時執行兩次', () => {
    assert.deepEqual(Object.keys(on).sort(), ['schedule', 'workflow_dispatch']);
    assert.deepEqual(permissions ?? {}, {});
    assert.deepEqual(job.permissions, { contents: 'read', issues: 'write', 'id-token': 'write' });
    assert.equal(concurrency['cancel-in-progress'], false);
    assert.doesNotMatch(concurrency.group, /github\.(ref|run_id|event)/);
  });

  test('其中一個服務失敗，其他服務照常重掃', () => {
    assert.equal(job.strategy['fail-fast'], false);
  });

  test('登入在 checkout 之後、查詢之前；查出的映像交給 container action，每次都帶 runtime 與服務名稱', () => {
    const gate = step('rbmp-taiwan/dependency-policy/container@');
    assert.ok(step('actions/checkout@') < step('google-github-actions/auth@') && step('google-github-actions/auth@') < query && query < gate);
    const { image, runtime, 'rescan-service': service } = job.steps[gate].with;
    assert.equal(image, '${{ steps.image.outputs.ref }}');
    assert.equal(runtime, '${{ matrix.runtime }}');
    // 專案、區域、服務三者合起來才不會重複
    assert.equal(service, '${{ matrix.project }}/${{ matrix.region }}/${{ matrix.service }}');
    for (const entry of job.strategy.matrix.include) assert.deepEqual(Object.keys(entry).sort(), ['project', 'region', 'runtime', 'service']);
  });

  // GitHub 的 runner 有 jq；本機沒有時略過，CI 一定要跑
  const missingJq = spawnSync('jq', ['--version']).status !== 0;
  describe('查出接流量的映像', { skip: missingJq && !process.env.CI ? '這台電腦沒有 jq' : false }, () => {
    const digest = `asia-northeast1-docker.pkg.dev/demo/app/web@sha256:${'a'.repeat(64)}`;
    const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';

    // 回應的欄位取自 Cloud Run Admin API v1，gcloud --format=json 照原樣輸出
    function run(t, { traffic, imageDigest = digest, serviceCode = 0, pullCode = 0 }) {
      const stubs = installStubs(t, {
        gcloud: [
          { args: ['run', 'services', 'describe', 'web'], stdout: JSON.stringify({ status: { traffic } }), code: serviceCode },
          { args: ['run', 'revisions', 'describe', 'web-2'], stdout: JSON.stringify({ status: { imageDigest } }) },
          { args: ['auth', 'print-access-token'], stdout: 'token\n' },
        ],
        docker: [{ args: ['login'] }, { args: ['pull'], code: pullCode }],
      });
      const cwd = createProject(t, { output: '' });
      const env = { ...process.env, Path: undefined, PATH: `${stubs}${delimiter}${process.env.PATH}`, PROJECT: 'demo', REGION: 'asia-northeast1', SERVICE: 'web', GITHUB_OUTPUT: 'output' };
      writeFileSync(join(cwd, 'step.sh'), job.steps[query].run);
      // GitHub Actions 沒有指定 shell 時的執行方式
      const { error, status, stdout, stderr } = spawnSync(bash, ['-e', 'step.sh'], { cwd, env, encoding: 'utf8' });
      if (error) throw error;
      return { status, output: stdout + stderr, ref: readFileSync(join(cwd, 'output'), 'utf8'), calls: readCalls(stubs) };
    }

    test('只看有流量的 revision，登入映像所在的 registry 後拉取', (t) => {
      const { status, output, ref, calls } = run(t, { traffic: [
        { revisionName: 'web-1', tag: 'previous', url: 'https://previous---web.a.run.app' },
        { revisionName: 'web-2', percent: 100, latestRevision: true },
        { revisionName: 'web-3', percent: 0, tag: 'next' },
      ] });
      assert.equal(status, 0, output);
      assert.equal(ref, `ref=${digest}\n`);
      const docker = calls.filter(({ tool }) => tool === 'docker').map(({ args }) => args);
      assert.ok(docker[0].includes('https://asia-northeast1-docker.pkg.dev'));
      assert.deepEqual(docker[1], ['pull', digest]);
      for (const { args } of calls.filter(({ tool, args: [group] }) => tool === 'gcloud' && group === 'run')) {
        assert.ok(args.includes('--project=demo') && args.includes('--region=asia-northeast1'));
      }
    });

    test('同一個 revision 分成兩筆流量時，只算一個', (t) => {
      const { status, output } = run(t, { traffic: [{ revisionName: 'web-2', percent: 60 }, { revisionName: 'web-2', percent: 40, tag: 'x' }] });
      assert.equal(status, 0, output);
    });

    for (const [name, options] of Object.entries({
      '流量分給多個 revision': { traffic: [{ revisionName: 'web-1', percent: 10 }, { revisionName: 'web-2', percent: 90 }] },
      沒有任何流量: { traffic: [{ revisionName: 'web-2', tag: 'x' }] },
      讀不到服務: { serviceCode: 1 },
      '映像沒有 digest': { traffic: [{ revisionName: 'web-2', percent: 100 }], imageDigest: undefined },
      拉取失敗: { traffic: [{ revisionName: 'web-2', percent: 100 }], pullCode: 1 },
    })) {
      test(`${name}時失敗，不交出映像`, (t) => {
        const { status, ref } = run(t, 'imageDigest' in options ? { ...options, imageDigest: '' } : options);
        assert.notEqual(status, 0);
        assert.equal(ref, '');
      });
    }
  });
});
