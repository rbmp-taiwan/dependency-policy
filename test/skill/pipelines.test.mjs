// 由 GitHub Actions 部署的管道：Vercel 與 Cloud Run。VM 的在 skill.test.mjs。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { composedWorkflows } from '../helpers/skill.mjs';

const ecosystemGate = /^rbmp-taiwan\/dependency-policy\/(?!container@)/;

/** 用這個外殼組合出的每個 workflow，交給 check 檢查。 */
function eachWorkflow(shell, check) {
  const workflows = composedWorkflows().filter(({ name }) => name.startsWith(`templates/common/${shell} + `));
  test('至少有一個生態系可以組合', () => assert.ok(workflows.length > 0));
  for (const { name, text } of workflows) {
    const workflow = parse(text);
    const jobs = Object.values(workflow.jobs);
    describe(name, () => {
      test('只由 push 觸發，同一個 job 依序執行，gate 失敗就停下，進行中的部署不會被取消', () => {
        assert.deepEqual(Object.keys(workflow.on), ['push']);
        assert.equal(jobs.length, 1);
        assert.equal(workflow.concurrency['cancel-in-progress'], false);
        for (const step of [jobs[0], ...jobs[0].steps]) assert.ok(!('if' in step) && !('continue-on-error' in step), JSON.stringify(step));
      });

      test('gate 檢查的是觸發部署的 commit', () => {
        assert.equal(jobs[0].steps.find(({ uses }) => uses?.startsWith('actions/checkout@')).with.ref, undefined);
      });

      check({ workflow, job: jobs[0], steps: jobs[0].steps, text });
    });
  }
}

/** 每個條件各找到一個步驟，而且順序和條件相同。 */
function assertOrder(steps, matchers) {
  const positions = matchers.map((match) => steps.flatMap((step, index) => (match(step) ? [index] : [])));
  assert.ok(positions.every(({ length }) => length === 1), JSON.stringify(positions));
  assert.deepEqual(positions.flat(), positions.flat().toSorted((a, b) => a - b));
}

const uses = (pattern) => (step) => pattern.test(step.uses ?? '');
const runs = (pattern) => (step) => pattern.test(step.run ?? '');

describe('Vercel 範本', () => eachWorkflow('deploy-vercel.yml', ({ workflow, job, steps, text }) => {
  test('gate、安裝、build 都在上傳之前，上傳的是這裡 build 的結果', () => {
    assertOrder(steps, [uses(ecosystemGate), runs(/^example$/), runs(/vercel pull\b/), runs(/vercel build\b/), runs(/vercel deploy\b/)]);
    assert.match(steps.find(runs(/vercel deploy\b/)).run, /--prebuilt\b/);
  });

  test('取得設定、build、部署都是正式環境', () => {
    assert.match(steps.find(runs(/vercel pull\b/)).run, /--environment=production\b/);
    for (const command of [/vercel build\b/, /vercel deploy\b/]) assert.match(steps.find(runs(command)).run, /--prod\b/);
  });

  test('只有和 Vercel 連線的步驟拿得到 token', () => {
    const withToken = steps.filter((step) => JSON.stringify(step).includes('secrets.'));
    assert.deepEqual(withToken.map(({ run }) => /vercel (\w+)/.exec(run)[1]), ['pull', 'deploy']);
    assert.doesNotMatch(JSON.stringify([workflow.env, job.env]), /secrets\./);
  });

  test('CLI 釘住版本，Renovate 也認得', () => {
    assert.match(steps.find(runs(/npm install --global/)).run, /"vercel@\$VERCEL_CLI_VERSION"/);
    // Renovate 的 customManagers:githubActionsVersions 預設的寫法（45.38.0）
    assert.match(text, /# renovate: datasource=npm depName=vercel\s+VERCEL_CLI_VERSION\s*:\s*\S+\s/);
  });
}));

describe('Actions → Cloud Run 範本', () => eachWorkflow('deploy-cloud-run.yml', ({ workflow, job, steps }) => {
  const container = steps.find(uses(/^rbmp-taiwan\/dependency-policy\/container@/));

  test('生態系入口在 build 之前，container 入口在 build 與 push 之間', () => {
    assertOrder(steps, [uses(ecosystemGate), runs(/docker build\b/), uses(/^rbmp-taiwan\/dependency-policy\/container@/), runs(/docker push\b/), runs(/gcloud run deploy\b/)]);
  });

  test('build、檢查、push、部署的是同一個映像', () => {
    assert.equal(container.with.image, '${{ env.IMAGE }}');
    for (const command of [/docker build\b/, /docker push\b/, /gcloud run deploy\b/]) assert.match(steps.find(runs(command)).run, /"(--\w+=)?\$IMAGE"/);
    assert.ok(job.env.IMAGE);
  });

  test('部署 gate：每次都檢查 runtime，例外清單用預設的 .trivyignore.yaml，不開 issue', () => {
    assert.deepEqual(Object.keys(container.with).sort(), ['image', 'runtime']);
  });

  // 登入會在工作目錄留下憑證檔，build 的 COPY 會把它帶進映像
  test('build 與檢查都完成才登入 GCP', () => {
    assertOrder(steps, [uses(/^rbmp-taiwan\/dependency-policy\/container@/), uses(/^google-github-actions\/auth@/), runs(/docker push\b/)]);
    assert.deepEqual(job.permissions ?? workflow.permissions, { contents: 'read', 'id-token': 'write' });
  });
}));
