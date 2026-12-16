// Node runtime 檢查（docs/adr/0002-dependency-policy-npm.md §8）：讀出映像裡的 Node 版本，比對 Node 官方的漏洞資料。
import semver from 'semver';
import { readSource } from './data-source.mjs';
import { download } from './download.mjs';
import { GateFailure } from './gate-failure.mjs';
import { runTool } from './run-tool.mjs';
import { readTarball } from './tarball.mjs';
import { testableMs, testableUrls } from './test-override.mjs';

const actualUrl = testableUrls('GATE_TEST_NODE_DATA_ORIGIN');

// 一次取得全部檔案。GitHub API 匿名每小時只有 60 次，而且要逐檔下載
const advisoriesUrl = actualUrl('https://codeload.github.com/nodejs/security-wg/tar.gz/refs/heads/main');
// 以下兩份只用來警告：哪些版本是安全版，以及每個 major 停止支援的日期（Node Release 團隊維護的正本）
const releasesUrl = actualUrl('https://nodejs.org/dist/index.json');
const scheduleUrl = actualUrl('https://raw.githubusercontent.com/nodejs/Release/main/schedule.json');

// 2026-12 有 236 筆，檔案只增不減。明顯變少代表格式或位置改了，不能當成沒有漏洞
const minimumAdvisories = 200;

// 官方 node 映像在 PATH 上；distroless 沒有 shell，執行檔也不在 PATH 上
const nodePaths = ['node', '/nodejs/bin/node'];

const dockerTimeoutMs = testableMs('GATE_TEST_DOCKER_TIMEOUT_MS', 2 * 60_000, '讀取映像裡的 Node 版本最多等待');

/** 讀出映像裡實際的 Node 版本，不含開頭的 v。環境變數 NODE_VERSION 可以被覆寫，所以不採用。 */
async function readNodeVersion(image) {
  for (const path of nodePaths) {
    const { code, stdout, stderr, timedOut } = await runTool('docker', [
      'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
      // 映像可能用它載入專案的檔案，會讓 Node 無法啟動，或改掉印出的版本
      '--env', 'NODE_OPTIONS=',
      // 一定要覆寫，否則會執行專案自己的啟動腳本
      '--entrypoint', path,
      '--', image, '-p', 'process.version',
    ], { quiet: true, timeoutMs: dockerTimeoutMs });
    if (timedOut) throw new GateFailure(`無法讀取映像 ${image} 的 Node 版本：docker 太久沒有結束，已強制中止`);
    // Docker 找不到執行檔時固定是 127
    if (code === 127) continue;
    if (code !== 0) throw new GateFailure(`無法讀取映像 ${image} 的 Node 版本：${(stderr || stdout).trim() || `docker 以結束碼 ${code} 結束，沒有任何輸出`}`);
    const version = /^v(\d+\.\d+\.\d+)$/.exec(stdout.trim())?.[1];
    // 測試版（例如 24.24.0-nightly…）不符合 24.x 這種範圍，比對結果一定是沒有漏洞
    if (!version) throw new GateFailure(`無法判斷映像 ${image} 的 Node 版本：「${stdout.trim()}」，只支援正式版，格式是 v24.0.0`);
    return version;
  }
  throw new GateFailure(`映像 ${image} 裡找不到 Node，試過的位置：${nodePaths.join('、')}`);
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
// semver 把空字串當成所有版本
const isRange = (value) => isText(value) && semver.validRange(value) !== null;

/** 官方的格式允許沒有 patched，其他欄位缺少或看不懂就無法比對。 */
function findFormatProblem(advisory) {
  if (!isObject(advisory)) return '不是物件';
  const { cve, vulnerable, patched, severity, affectedEnvironments } = advisory;
  if (!Array.isArray(cve) || !cve.every(isText)) return 'cve 不是字串陣列';
  if (!Array.isArray(affectedEnvironments) || affectedEnvironments.length === 0) return 'affectedEnvironments 不是陣列，或是空的';
  if (!isText(severity)) return '沒有 severity';
  if (!isRange(vulnerable)) return `vulnerable 不是版本範圍：${vulnerable}`;
  if (patched !== undefined && !isRange(patched)) return `patched 不是版本範圍：${patched}`;
  return null;
}

function parseAdvisories(body) {
  const advisories = [];
  for (const [path, content] of readTarball(body)) {
    // 不用同目錄的 index.json，它要人工合併才會更新。檔案裡沒有編號，只有檔名有
    const number = /^[^/]+\/vuln\/core\/(\d+)\.json$/.exec(path)?.[1];
    if (!number) continue;
    let advisory;
    try {
      advisory = JSON.parse(content);
    } catch (error) {
      throw new Error(`vuln/core/${number}.json 不是 JSON：${error.message}`);
    }
    const problem = findFormatProblem(advisory);
    if (problem) throw new Error(`vuln/core/${number}.json 的 ${problem}`);
    advisories.push({ ...advisory, number });
  }
  if (advisories.length < minimumAdvisories) throw new Error(`只有 ${advisories.length} 筆漏洞資料，至少應該有 ${minimumAdvisories} 筆`);
  return advisories;
}

/** 資料源 node-security-wg，供 readSource 使用。讀到時回傳 { advisories }。 */
async function readAdvisories() {
  try {
    const result = await download(advisoriesUrl);
    return result.unavailable === undefined ? { advisories: parseAdvisories(result.body) } : result;
  } catch (error) {
    throw new GateFailure(`無法取得 Node 官方的漏洞資料，而且無法確定是資料源中斷，所以不能繞過：${error.message}`);
  }
}

/** 官方的漏洞資料可能比安全版晚好幾週，這段期間查到的是沒有漏洞。 */
async function checkNewerSecurityRelease(version) {
  const releases = await downloadJson(releasesUrl);
  if (!Array.isArray(releases) || !releases.every((release) => semver.valid(release?.version) && typeof release.security === 'boolean')) throw new Error('格式不符');
  const newest = releases
    .filter((release) => release.security && semver.major(release.version) === semver.major(version) && semver.gt(release.version, version))
    .sort((a, b) => semver.rcompare(a.version, b.version))[0];
  if (newest) console.log(`[gate] 警告：Node ${version} 已有更新的安全版 ${newest.version}（${newest.date}），它修補的漏洞可能還沒收錄在漏洞資料裡。請升級基底映像`);
}

/** 停止支援後，新漏洞的資料不再列出這個 major，查到的是沒有漏洞。 */
async function checkEndOfLife(version) {
  const schedule = await downloadJson(scheduleUrl);
  if (!isObject(schedule)) throw new Error('格式不符');
  const major = semver.major(version);
  const line = schedule[`v${major}`];
  if (line === undefined) {
    console.log(`[gate] 警告：Node ${major} 不在官方的支援時程裡，新的漏洞可能不會收錄。請改用支援中的版本`);
    return;
  }
  const end = Date.parse(line?.end);
  if (typeof line?.end !== 'string' || Number.isNaN(end)) throw new Error('格式不符');
  if (end <= Date.now()) console.log(`[gate] 警告：Node ${major} 已在 ${line.end} 停止支援，之後的漏洞不會收錄，查不到不代表沒有漏洞。請升級到支援中的版本`);
}

async function downloadJson(url) {
  const { body, unavailable } = await download(url);
  if (unavailable !== undefined) throw new Error(unavailable);
  return JSON.parse(body);
}

/** 只印警告。資料讀不到或看不懂都不擋下，也不重試。 */
async function warnAboutBlindSpots(version) {
  await Promise.all([
    checkNewerSecurityRelease(version).catch((error) => console.log(`[gate] 無法確認 Node ${version} 有沒有更新的安全版，不影響結果：${error.message}`)),
    checkEndOfLife(version).catch((error) => console.log(`[gate] 無法確認 Node ${version} 是否已停止支援，不影響結果：${error.message}`)),
  ]);
}

/** vulnerable 通常寫整個 major（例如 24.x），要扣掉 patched 才是真正受影響的版本。 */
const isAffected = (version, { vulnerable, patched, affectedEnvironments }) => affectedEnvironments.some((platform) => ['all', 'linux'].includes(platform))
  && semver.satisfies(version, vulnerable)
  && !(patched !== undefined && semver.satisfies(version, patched));

/** 官方評級 → gate 的嚴重度；不擋的回傳 null。unknown 與不認得的值當成 high，不默默放行。 */
function toSeverity(rating) {
  if (['low', 'medium'].includes(rating)) return null;
  return rating === 'critical' ? 'critical' : 'high';
}

function findVulnerabilities(version, advisories) {
  const findings = new Map();
  for (const { number, cve, patched, severity: rating } of advisories.filter((advisory) => isAffected(version, advisory))) {
    const severity = toSeverity(rating);
    if (!severity) continue;
    for (const id of cve.length > 0 ? cve : [`NSWG-COR-${number}`]) {
      // 同一個 CVE 可能出現在多筆資料裡
      if (findings.get(id)?.severity === 'critical') continue;
      findings.set(id, {
        id,
        package: 'node',
        purl: `pkg:generic/node@${version}`,
        installedVersion: version,
        fixedVersion: patched ?? '（官方資料沒有註明）',
        severity,
      });
    }
  }
  return [...findings.values()];
}

/**
 * 回傳映像裡的 Node 受到的所有 high／critical 漏洞，格式和 scanOsPackages 相同，還沒套用例外清單。
 * 沒有 CVE 的漏洞以 NSWG-COR-<n> 為 ID；fixedVersion 是 semver 範圍，可能包含其他 major。
 * 官方資料看不到的情況（資料落後、版本已停止支援）只印警告。
 */
export async function scanNodeRuntime(image, bypasses) {
  const version = await readNodeVersion(image);
  await warnAboutBlindSpots(version);
  const source = await readSource('node-security-wg', bypasses, readAdvisories);
  if (!source) return [];
  const { advisories } = source;
  console.log(`[gate] 映像 ${image} 的 Node 版本是 ${version}，比對了 ${advisories.length} 筆官方漏洞資料`);
  return findVulnerabilities(version, advisories);
}
