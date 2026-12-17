// 導入 skill 裡可以機械驗證的部分：連結、代入值，以及範本產出的檔案。說明文字不測。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import jju from 'jju';
import { parse } from 'yaml';
import { createProject, installStubs, readCalls, runGate } from '../helpers/gate.mjs';
import { auditCi, npm, npmProject } from '../helpers/npm-tools.mjs';
import { utcDay } from '../helpers/records.mjs';
import { composedWorkflows, placeholders, readSkillFile, render, skillDir, skillFiles } from '../helpers/skill.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const documents = skillFiles.filter((path) => path.endsWith('.md'));
const templates = skillFiles.filter((path) => path.startsWith('templates/'));
const workflows = composedWorkflows();

describe('說明文件', () => {
  for (const path of documents) {
    test(`${path} 的相對連結都存在`, () => {
      const links = [...readSkillFile(path).matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]*)?\)/g)].map(([, link]) => link);
      const missing = links.filter((link) => !existsSync(join(skillDir, dirname(path), link)));
      assert.deepEqual(missing, []);
    });
  }

  test('範本的每個代入值都有說明怎麼取得', () => {
    const explained = documents.filter((path) => path.startsWith('references/')).map(readSkillFile).join('\n');
    const unexplained = templates.flatMap((path) => placeholders(readSkillFile(path)).filter((name) => !explained.includes(`\`${name}\``)).map((name) => `${path}: ${name}`));
    assert.deepEqual(unexplained, []);
  });

  test('沒有寫死 SHA 或 digest，中央版本只寫在 SKILL.md 的 frontmatter', () => {
    const version = parse(/^---\n(.*?)\n---/s.exec(readSkillFile('SKILL.md'))[1]).metadata.version;
    const body = (path) => readSkillFile(path).replace(/^---\n.*?\n---/s, '');
    assert.deepEqual(skillFiles.filter((path) => /\b[0-9a-f]{40}([0-9a-f]{24})?\b/.test(body(path)) || body(path).includes(version)), []);
  });
});

test('skill 指示的 actionlint 版本，和檢查範本用的相同', () => {
  const versions = [readSkillFile('SKILL.md'), readFileSync(join(root, 'test/skill/actionlint.mjs'), 'utf8')].map((text) => /rhysd\/actionlint:([\d.]+)/.exec(text)[1]);
  assert.equal(versions[0], versions[1]);
});

describe('範本', () => {
  // 裝進專案的 skill 也會被 Renovate 掃描，檔名符合就會對範本開 PR
  test('檔名不會被 Renovate 當成專案的設定', () => {
    const managed = /(^|\/)(package\.json|action\.ya?ml|cloudbuild\.ya?ml.*|renovate\.jsonc?5?|\.renovaterc.*|[^/]*(docker|container)file[^/]*|docker-compose[^/]*|compose[^/]*\.ya?ml)$/i;
    assert.deepEqual(templates.filter((path) => managed.test(path)), []);
  });

  for (const path of templates.filter((file) => /\.(json|ya?ml)$/.test(file))) {
    test(`${path} 代入後可以解析`, () => {
      const text = render(readSkillFile(path));
      assert.ok(path.endsWith('.json') ? JSON.parse(text) : parse(text));
    });
  }

  test('renovate 外殼只引用中央 preset 的指定版本', () => {
    const { extends: presets } = JSON.parse(render(readSkillFile('templates/common/renovate.template.json')));
    assert.equal(presets.length, 1);
    assert.match(presets[0], /^github>rbmp-taiwan\/dependency-policy#/);
  });
});

describe('workflow 範本', () => {
  test('每個外殼都有步驟可以組合', () => {
    assert.ok(workflows.length >= 2);
    for (const { text } of workflows) assert.doesNotMatch(text, /_STEPS__/);
  });

  test('Node 版本寫成範圍時，設定的就是那個範圍', () => {
    const versions = templates.filter((path) => path.endsWith('.yml') && readSkillFile(path).includes('__NODE_VERSION__'))
      .map((path) => /^ *node-version: .*$/m.exec(render(readSkillFile(path)))[0])
      .map((line) => parse(line)['node-version']);
    assert.ok(versions.length >= 2);
    for (const version of versions) assert.equal(version, '>=24.20.0 <25');
  });

  for (const { name, text } of workflows) {
    const { on, jobs } = parse(text);
    const steps = Object.values(jobs).flatMap((job) => job.steps);

    test(`${name}：引用的中央 action 存在，inputs 也都認得`, () => {
      for (const { uses, with: inputs = {} } of steps) {
        const [, action] = /^rbmp-taiwan\/dependency-policy\/([^@]+)@/.exec(uses ?? '') ?? [];
        if (action === undefined) continue;
        const known = Object.keys(parse(readFileSync(join(root, action, 'action.yml'), 'utf8')).inputs);
        assert.deepEqual(Object.keys(inputs).filter((input) => !known.includes(input)), []);
      }
    });

    test(`${name}：第三方與中央 action 都釘 SHA，並註明版本`, () => {
      const lines = text.split('\n').filter((line) => /^\s*(- )?uses:/.test(line));
      assert.ok(lines.length > 0);
      for (const line of lines) assert.match(line, /@[0-9a-f]{40} # v\S+$/);
    });

    if (name.startsWith('templates/common/pr.yml')) {
      test(`${name}：只由 pull_request 觸發，讀不到機密，gate 在專案自己的安裝之前`, () => {
        assert.deepEqual(on, { pull_request: null });
        assert.doesNotMatch(text, /secrets\b|pull_request_target/);
        const gate = steps.findIndex(({ uses }) => uses?.startsWith('rbmp-taiwan/dependency-policy/'));
        const install = steps.findIndex(({ run }) => /\bnpm ci\b/.test(run ?? ''));
        assert.ok(gate !== -1 && (install === -1 || gate < install));
      });
    }
  }

  for (const { name, text } of workflows.filter((workflow) => workflow.name.startsWith('templates/common/deploy-vm.yml'))) {
    test(`${name}：SSH 之前跑 gate，VM 取出 gate 檢查過的 commit`, () => {
      const { steps } = Object.values(parse(text).jobs)[0];
      const gate = steps.findIndex(({ uses }) => uses?.startsWith('rbmp-taiwan/dependency-policy/'));
      const ssh = steps.findIndex(({ run }) => run?.includes('ssh '));
      assert.ok(gate !== -1 && gate < ssh);
      assert.equal(steps.find(({ uses }) => uses?.startsWith('actions/checkout@')).with.ref, undefined);
      assert.match(steps[ssh].run, /git checkout --detach/);
      assert.doesNotMatch(steps[ssh].run, /git pull/);
      assert.ok(text.includes('github.sha') || steps[ssh].run.includes('GITHUB_SHA'));
    });
  }
});

describe('npm 範本', () => {
  test('npmrc 有 ADR 0002 §3 的四項設定', () => {
    const settings = readSkillFile('templates/npm/npmrc').split('\n').filter((line) => line !== '' && !line.startsWith('#')).sort();
    assert.deepEqual(settings, ['allow-git=none', 'allow-remote=none', 'min-release-age=3', 'strict-allow-scripts=true']);
  });

  const list = readSkillFile('templates/npm/audit-ci.jsonc');
  const gateWith = (t, text) => runGate(t, {
    args: ['npm'],
    cwd: createProject(t, { ...npmProject, 'audit-ci.jsonc': text }),
    tools: { npm: npm(), 'audit-ci': auditCi() },
  });

  test('gate 接受空的例外清單', (t) => {
    const { code, output } = gateWith(t, list);
    assert.equal(code, 0, output);
  });

  test('gate 接受照註解裡的範例填寫的例外', (t) => {
    const [, example] = /\/\/ (\{ "GHSA-.*\})/.exec(list);
    const record = example.replace('GHSA-xxxx-xxxx-xxxx', 'GHSA-35jh-r3h4-6jhm').replace('<今天>', utcDay(0)).replace('<到期日>', utcDay(30));
    const { code, output, calls } = gateWith(t, list.replace('"allowlist": []', () => `"allowlist": [${record}]`));
    assert.equal(code, 0, output);
    assert.ok(calls.some(({ args }) => args.includes('GHSA-35jh-r3h4-6jhm')));
  });

  test('例外清單讓 audit-ci 自己讀取時，門檻也是 high', () => {
    assert.equal(jju.parse(list).high, true);
  });
});

describe('npm 的 pre-push 範本', () => {
  const sh = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';

  function push(t, { signatures = 0, audit = 0 } = {}) {
    const stubs = installStubs(t, { npm: [{ args: ['audit', 'signatures'], code: signatures }], npx: [{ code: audit }] });
    const hook = `${render(readSkillFile('templates/npm/pre-push.sh'))}\nexit 0\n`;
    const { error, status, stderr } = spawnSync(sh, ['-s'], { cwd: createProject(t, npmProject), input: hook, env: { ...process.env, PATH: stubs, Path: undefined }, encoding: 'utf8' });
    if (error) throw error;
    return { status, stderr, calls: readCalls(stubs) };
  }

  test('兩項檢查都通過才放行；後面還有別的指令時，失敗也不會被蓋掉', (t) => {
    assert.equal(push(t).status, 0);
    assert.notEqual(push(t, { signatures: 1 }).status, 0);
    assert.notEqual(push(t, { audit: 1 }).status, 0);
  });

  test('audit-ci 的版本與檢查範圍和 gate 相同', (t) => {
    const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const scope = (args) => args.map((arg) => arg.replace(/^\\/, '')).filter((arg) => /^--(prefix|offline|workspaces|include)=/.test(arg)).sort();
    const hook = push(t).calls;
    const gate = runGate(t, { args: ['npm'], cwd: createProject(t, npmProject), tools: { npm: npm(), 'audit-ci': auditCi() } }).calls;
    const find = (calls, tool, first) => calls.find((call) => call.tool === tool && call.args.includes(first)).args;

    assert.ok(find(hook, 'npx', '--high').includes(`audit-ci@${dependencies['audit-ci']}`));
    assert.deepEqual(scope(find(hook, 'npm', 'signatures')), scope(find(gate, 'npm', 'signatures')));
    assert.deepEqual(scope(find(hook, 'npx', '--high')), scope(find(gate, 'audit-ci', '--high')));
  });
});
