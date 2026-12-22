// GitHub issue 的替身：在多次執行之間保存 issue，gh 的回應與呼叫都由這裡轉換。
import assert from 'node:assert/strict';
import { createProject, runGate } from './gate.mjs';
import { trivy } from './trivy-tool.mjs';

const clock = new URL('./clock.mjs', import.meta.url).href;
export const token = 'ghs_testtoken';

/** 一個 repo 的 issue。issues 可以直接修改，模擬有人在網頁上編輯。 */
export class Tracker {
  issues = [];

  /** mine：是不是這個 token 的身分開立的。 */
  add({ title = '無關的 issue', body = '', state = 'OPEN', mine = true }) {
    const issue = { number: this.issues.length + 1, title, body, state, mine, comments: [] };
    this.issues.push(issue);
    return issue;
  }

  gh() {
    // 和 gh api --jq 一樣，每個 issue 一行
    const nodes = this.issues.map(({ number, title, body, state, mine }) => JSON.stringify({ number, title, body, state, viewerDidAuthor: mine }));
    return [
      { args: ['api', 'graphql'], stdout: nodes.map((line) => `${line}\n`).join('') },
      { args: ['api', '--method', 'POST', 'repos/owner/repo/issues'], stdout: `${this.issues.length + 1}\n` },
      { args: ['api', '--method', 'POST'] },
      { args: ['api', '--method', 'PATCH'] },
    ];
  }

  apply({ args: [, , method, path], stdin }) {
    const content = JSON.parse(stdin);
    // GitHub 的上限，超過時回應 422
    if (content.body !== undefined) assert.ok(content.body.length <= 65_536, `內容有 ${content.body.length} 個字元`);
    const [, number, target] = /^repos\/owner\/repo\/issues(?:\/(\d+))?(\/comments)?$/.exec(path);
    if (number === undefined) {
      this.add(content);
      return;
    }
    const issue = this.issues[number - 1];
    if (target) {
      issue.comments.push(content.body);
      return;
    }
    assert.equal(method, 'PATCH');
    Object.assign(issue, content, content.state && { state: content.state.toUpperCase() });
  }

  /**
   * 執行一次重掃，並把 gate 對 issue 的修改套用回來。
   * args：gate 的完整參數；day：距離今天幾天；files：專案的檔案；gh：優先採用的 gh 回應；tools：其他工具。
   * 回傳 runGate 的結果加上 writes，也就是這次修改 issue 的呼叫。
   */
  run(t, { args, day = 0, files = {}, gh = [], tools = {}, env = {} }) {
    const result = runGate(t, {
      args,
      cwd: createProject(t, files),
      tools: { gh: [...gh, ...this.gh()], ...tools },
      env: {
        GATE_GITHUB_TOKEN: token,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '99',
        NODE_OPTIONS: `--import=${clock}`,
        TEST_CLOCK_OFFSET_DAYS: String(day),
        ...env,
      },
    });
    const writes = result.calls.filter(({ tool, args: called }) => tool === 'gh' && called[1] === '--method');
    if (result.code === 0) for (const call of writes) this.apply(call);
    return { ...result, writes };
  }

  /** 映像重掃。scan、download：Trivy 的回應；其他見 run。 */
  rescan(t, { service = 'web', args = [], scan = [], download = [], tools = {}, ...options } = {}) {
    return this.run(t, {
      ...options,
      args: ['container', '--image', 'app@sha256:1234', '--rescan-service', service, ...args],
      tools: { trivy: trivy({ scan, download }), ...tools },
    });
  }
}
