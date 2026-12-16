import { resolve } from 'node:path';
import { bypassOptions, loadBypasses } from '../lib/bypass.mjs';
import { readSource } from '../lib/data-source.mjs';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { issueTracker } from '../lib/issue-tracker.mjs';
import { isServiceName, syncRescanIssue } from '../lib/rescan-issue.mjs';
import { runtimes } from '../lib/runtimes.mjs';
import { sources } from '../lib/sources.mjs';
import { checkTrivyVersion, databaseReader, scanOsPackages } from '../lib/trivy.mjs';
import { findException, trivyIgnoreList } from '../lists/trivyignore.mjs';

const describe = (finding) => `${finding.id}（${finding.severity}）：${finding.package} ${finding.installedVersion}，修補版本 ${finding.fixedVersion}`;

async function scanOs(image, bypasses) {
  await checkTrivyVersion();
  const database = await readSource(sources.trivyDb, bypasses, databaseReader());
  return database ? scanOsPackages(image) : [];
}

/**
 * 執行一項檢查，回傳 { findings }，有有效例外的另外帶 exception；檢查本身失敗時改成回傳 { failure: 原因 }，這樣另一項的結果才不會跟著消失。
 * 例外由 gate 自己比對，不把清單交給 Trivy：完整的發現才看得到，Trivy 也不會採用沒驗證過的內容。
 */
async function runCheck({ scope, title, scan }, image, { exceptions, bypasses }) {
  let findings;
  try {
    findings = (await scan(image, bypasses)).map((finding) => ({ ...finding, scope, exception: findException(exceptions, scope, finding) }));
  } catch (error) {
    return { failure: error instanceof GateFailure ? error.message : `檢查映像 ${image} 的 ${title} 時發生未預期的錯誤：${error.stack}` };
  }
  for (const finding of findings.filter(({ exception }) => exception)) {
    console.log(`[gate] 例外放行 ${describe(finding)}。到期日 ${finding.exception.expires}`);
  }
  return { findings };
}

/** 沒有例外的漏洞，寫成一段說明；沒有時回傳 null。 */
function describeBlocked({ title, condition = ' ' }, image, findings) {
  const blocked = findings.filter(({ exception }) => !exception);
  if (blocked.length === 0) return null;
  return `映像 ${image} 的 ${title}：${blocked.length} 筆${condition}high／critical 漏洞：\n${blocked.map((finding) => `  - ${describe(finding)}`).join('\n')}`;
}

/** 檢查重掃需要的設定，回傳 syncRescanIssue 要用的 { service, runUrl, tracker }。 */
function prepareRescan(service, token) {
  const { GITHUB_REPOSITORY: repository, GITHUB_SERVER_URL: server, GITHUB_RUN_ID: run } = process.env;
  if (!isServiceName(service)) throw new GateFailure(`--rescan-service 是「${service}」，只能用英數字與 . _ / : -，以英數字開頭，最長 100 個字元`);
  if (!token) throw new GateFailure('每週重掃需要能寫入 issue 的 token，由環境變數 GATE_GITHUB_TOKEN 傳入');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new GateFailure('每週重掃要在 GitHub Actions 執行，環境變數 GITHUB_REPOSITORY 是 issue 所在的 <owner>/<repo>');
  return { service, runUrl: server && run ? `${server}/${repository}/actions/runs/${run}` : undefined, tracker: issueTracker({ repository, token }) };
}

/** 取出 token，並從環境變數移除，其他工具才不會拿到。 */
function takeToken() {
  const { GATE_GITHUB_TOKEN: token } = process.env;
  delete process.env.GATE_GITHUB_TOKEN;
  return token;
}

export const containerEntry = {
  options: {
    image: { type: 'string' },
    trivyignore: { type: 'string', default: '.trivyignore.yaml' },
    runtime: { type: 'string' },
    // 空字串和沒填一樣，是一般的部署 gate
    'rescan-service': { type: 'string', default: '' },
    ...bypassOptions,
  },
  required: ['image'],
  choices: { runtime: Object.keys(runtimes) },

  async run({ image, trivyignore, runtime, 'rescan-service': service, 'bypass-file': bypassFile }) {
    const token = takeToken();
    const rescan = service === '' ? null : prepareRescan(service, token);
    const exceptions = loadExceptions(resolve(trivyignore), trivyIgnoreList, { ignoreExpired: rescan !== null });
    // 重掃不擋部署，讀不到資料就該失敗，所以不理會繞過紀錄
    const bypasses = rescan ? [] : loadBypasses(bypassFile);

    const checks = [{ scope: 'os', title: 'OS 套件', condition: '已有修補的 ', scan: scanOs }];
    if (runtime) checks.push({ scope: 'runtime', ...runtimes[runtime] });

    // 全部跑完才擋下，一次列出所有要處理的問題
    const results = [];
    for (const check of checks) results.push({ check, ...await runCheck(check, image, { exceptions, bypasses }) });
    const problems = results.map(({ check, failure, findings }) => failure ?? describeBlocked(check, image, findings)).filter((problem) => problem !== null);

    if (!rescan) {
      if (problems.length > 0) throw new GateFailure(problems.join('\n'));
      return undefined;
    }
    // 沒有完整的結果就不能更新 issue，否則沒掃到的會變成已修補
    if (results.some(({ failure }) => failure !== undefined)) throw new GateFailure(`重掃沒有完成，issue 沒有更新。\n${problems.join('\n')}`);
    for (const problem of problems) console.log(`[gate] ${problem}`);
    return syncRescanIssue({ ...rescan, image, scopes: checks.map(({ scope }) => scope), findings: results.flatMap(({ findings }) => findings) });
  },
};
