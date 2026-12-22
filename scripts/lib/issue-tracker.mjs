// 用 gh 讀寫 GitHub issue。只需要 issues: write。
import { retryUnavailable } from './data-source.mjs';
import { GateFailure } from './gate-failure.mjs';
import { runTool } from './run-tool.mjs';
import { testableMs } from './test-override.mjs';

const timeoutMs = testableMs('GATE_TEST_GH_TIMEOUT_MS', 5 * 60_000, '等待 gh 最多');

// 這些會把請求內容印出來，或在輸出裡加上色碼
const unwantedEnv = /^(gh_debug|debug|gh_force_tty|clicolor_force)$/i;

// 不用搜尋：索引可能落後，找不到時會重複開立。viewerDidAuthor 不必另外查出這個 token 是誰
const listQuery = 'query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){issues(first:100,after:$endCursor,states:[OPEN,CLOSED]){nodes{number title body state viewerDidAuthor}pageInfo{hasNextPage endCursor}}}}';

const describe = ({ code, stderr, timedOut }) => (timedOut && 'gh 太久沒有結束，已強制中止') || stderr.trim() || `gh 以結束碼 ${code} 結束，沒有錯誤訊息`;

/**
 * 一個 repo 的 issue。repository 是 <owner>/<repo>。任何一個操作失敗就丟出 GateFailure。
 * token 只放在 gh 的環境變數；標題與內文從 stdin 傳入，不會出現在參數裡。
 */
export function issueTracker({ repository, token }) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !unwantedEnv.test(name))), GH_TOKEN: token };
  const gh = (args, input) => runTool('gh', ['api', ...args], { env, quiet: true, timeoutMs, input });

  /** 只有讀取會重試：寫入逾時或斷線時可能已經成功，重試會多開一張或重複留言。 */
  async function write(action, method, path, content, ...args) {
    const result = await gh(['--method', method, `repos/${repository}/issues${path}`, '--input', '-', ...args], JSON.stringify(content));
    if (result.code !== 0) throw new GateFailure(`無法${action}：${describe(result)}`);
    return result.stdout.trim();
  }

  return {
    /** 全部的 issue，包括已關閉的：{ number, title, body, state, viewerDidAuthor }，state 是 OPEN 或 CLOSED。 */
    async list() {
      const [owner, name] = repository.split('/');
      const result = await retryUnavailable('GitHub 的 issue', async () => {
        const response = await gh(['graphql', '--paginate', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${listQuery}`, '--jq', '.data.repository.issues.nodes[]']);
        return response.code === 0 ? { stdout: response.stdout } : { unavailable: describe(response) };
      });
      if (result.unavailable !== undefined) throw new GateFailure(`讀不到 ${repository} 的 issue，沒有做任何修改：${result.unavailable}`);
      try {
        return result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
      } catch (error) {
        throw new GateFailure(`看不懂 gh 列出的 issue，沒有做任何修改：${error.message}`);
      }
    },

    /** 回傳新 issue 的編號。 */
    create: (content) => write('開立 issue', 'POST', '', content, '--jq', '.number'),
    update: (number, content) => write(`更新 issue #${number}`, 'PATCH', `/${number}`, content, '--silent'),
    comment: (number, body) => write(`在 issue #${number} 留言`, 'POST', `/${number}/comments`, { body }, '--silent'),
  };
}

/** 取出寫入 issue 的 token，並從環境變數移除，其他工具才不會拿到。每個入口一開始就要呼叫。 */
export function takeToken() {
  const { GATE_GITHUB_TOKEN: token } = process.env;
  delete process.env.GATE_GITHUB_TOKEN;
  return token;
}

/** 檢查每週重掃需要的 GitHub Actions 環境，回傳 { runUrl, tracker }；不符時擋下。 */
export function rescanTracker(token) {
  const { GITHUB_REPOSITORY: repository, GITHUB_SERVER_URL: server, GITHUB_RUN_ID: run } = process.env;
  if (!token) throw new GateFailure('每週重掃需要能寫入 issue 的 token，由環境變數 GATE_GITHUB_TOKEN 傳入');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new GateFailure('每週重掃要在 GitHub Actions 執行，環境變數 GITHUB_REPOSITORY 是 issue 所在的 <owner>/<repo>');
  return { runUrl: server && run ? `${server}/${repository}/actions/runs/${run}` : undefined, tracker: issueTracker({ repository, token }) };
}
