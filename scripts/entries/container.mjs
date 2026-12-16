import { resolve } from 'node:path';
import { bypassOptions, loadBypasses } from '../lib/bypass.mjs';
import { readSource } from '../lib/data-source.mjs';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { runtimes } from '../lib/runtimes.mjs';
import { checkTrivyVersion, databaseReader, scanOsPackages } from '../lib/trivy.mjs';
import { findException, trivyIgnoreList } from '../lists/trivyignore.mjs';

const describe = (finding) => `${finding.id}（${finding.severity}）：${finding.package} ${finding.installedVersion}，修補版本 ${finding.fixedVersion}`;

async function scanOs(image, bypasses) {
  await checkTrivyVersion();
  const database = await readSource('trivy-db', bypasses, databaseReader());
  return database ? scanOsPackages(image) : [];
}

/**
 * 執行一項檢查，回傳擋下的原因，通過時回傳 null。檢查本身失敗也是原因之一，這樣另一項的結果才不會跟著消失。
 * 例外由 gate 自己比對，不把清單交給 Trivy：完整的發現才看得到，Trivy 也不會採用沒驗證過的內容。
 */
async function runCheck({ scope, title, scan, condition = ' ' }, image, { exceptions, bypasses }) {
  let findings;
  try {
    findings = (await scan(image, bypasses)).map((finding) => ({ ...finding, exception: findException(exceptions, scope, finding) }));
  } catch (error) {
    return error instanceof GateFailure ? error.message : `檢查映像 ${image} 的 ${title} 時發生未預期的錯誤：${error.stack}`;
  }
  for (const finding of findings.filter(({ exception }) => exception)) {
    console.log(`[gate] 例外放行 ${describe(finding)}。到期日 ${finding.exception.expires}`);
  }

  const blocked = findings.filter(({ exception }) => !exception);
  if (blocked.length === 0) return null;
  return `映像 ${image} 的 ${title}：${blocked.length} 筆${condition}high／critical 漏洞：\n${blocked.map((finding) => `  - ${describe(finding)}`).join('\n')}`;
}

export const containerEntry = {
  options: {
    image: { type: 'string' },
    trivyignore: { type: 'string', default: '.trivyignore.yaml' },
    runtime: { type: 'string' },
    ...bypassOptions,
  },
  required: ['image'],
  choices: { runtime: Object.keys(runtimes) },

  async run({ image, trivyignore, runtime, 'bypass-file': bypassFile }) {
    const exceptions = loadExceptions(resolve(trivyignore), trivyIgnoreList);
    const bypasses = loadBypasses(bypassFile);

    const checks = [{ scope: 'os', title: 'OS 套件', condition: '已有修補的 ', scan: scanOs }];
    if (runtime) checks.push({ scope: 'runtime', ...runtimes[runtime] });

    // 全部跑完才擋下，一次列出所有要處理的問題
    const problems = [];
    for (const check of checks) problems.push(await runCheck(check, image, { exceptions, bypasses }));
    const found = problems.filter((problem) => problem !== null);
    if (found.length > 0) throw new GateFailure(found.join('\n'));
  },
};
