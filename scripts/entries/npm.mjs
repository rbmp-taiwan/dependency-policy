import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import semver from 'semver';
import { bypassOptions, loadBypasses } from '../lib/bypass.mjs';
import { readSource, retryUnavailable } from '../lib/data-source.mjs';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { isObject } from '../lib/is-object.mjs';
import { rescanTracker, takeToken } from '../lib/issue-tracker.mjs';
import { isLockfilePath, syncLockfileIssue } from '../lib/lockfile-rescan-issue.mjs';
import { fromRegistry, notInstalled, readLockfile, rejectForeignContent, rejectUndeclaredSources } from '../lib/npm-lockfile.mjs';
import { describeAdvisories, fetchFlags, probeAdvisories, publishedReader, readSignatures } from '../lib/npm-sources.mjs';
import { readVersion, runTool } from '../lib/run-tool.mjs';
import { sources } from '../lib/sources.mjs';
import { auditCiList } from '../lists/audit-ci.mjs';

// 和 devEngines 的下限一致（docs/adr/0002-dependency-policy-npm.md §3）。太舊的 npm 會默默略過供應鏈防護設定，也沒有 npm install-scripts
const minimumNpm = '11.18.0';

// 版本只釘在 package.json 一處
const pinnedAuditCi = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).dependencies['audit-ci'];

// 專案的 .npmrc 或環境變數可以讓 npm 少查依賴，甚至完全不查卻回報沒有漏洞。
// 命令列參數的優先順序最高，所以每個步驟都明確帶上（docs/adr/0002-dependency-policy-npm.md §1）。
const npmFlags = [
  // lockfile-dir 剛好是上層專案的 workspace 時，不讓 npm 改查上層的 lockfile
  '--prefix=.',
  // offline=true 時 npm audit 不連線，直接回報沒有漏洞
  '--offline=false',
  // 還原成預設值；workspaces=false 會略過 workspace 的依賴。不能寫 true，沒有 workspace 的專案會失敗
  '--workspaces=null',
  // omit=dev 或 NODE_ENV=production 會略過 dev 依賴；include 優先於 omit
  '--include=dev', '--include=optional', '--include=peer',
];

const installFlags = [
  // 專案的 .npmrc 應該已經這樣設定（§3），gate 不依賴它：lockfile 的來源不是 registry 時，安裝就會失敗
  '--allow-git=none', '--allow-remote=none',
  // 其他方式不把套件放在 lockfile 記載的位置，安裝後就找不到它們的 package.json
  '--install-strategy=hoisted',
];

/** 從 start（performance.now() 的值）到現在的耗時，用來找出 gate 慢在哪一步。 */
const elapsedSince = (start) => `耗時 ${((performance.now() - start) / 1000).toFixed(1)} 秒`;

async function checkToolVersions(cwd) {
  const npm = await readVersion('npm', { cwd });
  // satisfies 不接受 prerelease，它們的行為不一定和正式版相同
  if (!semver.satisfies(npm, `>=${minimumNpm}`)) throw new GateFailure(`npm 版本是 ${npm}，至少要 ${minimumNpm} 的正式版。`);

  const auditCi = await readVersion('audit-ci', { cwd });
  if (auditCi !== pinnedAuditCi) throw new GateFailure(`PATH 上的 audit-ci 版本是 ${auditCi}，gate 釘住的是 ${pinnedAuditCi}。`);
}

/** workspace 設定會讓 npm 只查列出的 workspace，而且沒有命令列參數可以蓋過，只能擋下。 */
async function rejectWorkspaceFilter(cwd) {
  const { code, stdout, stderr } = await runTool('npm', ['config', 'get', 'workspace', '--prefix=.'], { cwd, quiet: true });
  // 有設定時，npm config 本身就會以 ENOWORKSPACES 失敗
  if (stderr.includes('ENOWORKSPACES') || (code === 0 && stdout.trim() !== '')) {
    throw new GateFailure('.npmrc 或環境變數設定了 workspace，npm 只會檢查其中一部分依賴。請移除這個設定。');
  }
  if (code !== 0) throw new GateFailure(`無法讀取 npm 的設定：${(stderr || stdout).trim()}`);
}

/** npm 拒絕 registry 以外的網址時，不會指出是哪個套件。 */
function describeForeign({ dependencies }, { stderr }) {
  if (!stderr.includes('EALLOWREMOTE')) return '';
  const foreign = dependencies.filter(({ resolved, local }) => resolved && !local && !/^https?:\/\/registry\.npmjs\.org\//.test(resolved));
  return `\n有套件的來源不是設定的 registry。請檢查這些不是來自 npm 官方的套件${foreign.length > 20 ? `（共 ${foreign.length} 個，列出前 20 個）` : ''}：\n${foreign.slice(0, 20).map(({ name, version, location, resolved }) => `  - ${name}@${version}（${location}）：${resolved}`).join('\n')}`;
}

async function checkSignatures(bypasses, { cwd }) {
  const start = performance.now();
  const signatures = await readSource(sources.npmSignatures, bypasses, () => readSignatures(npmFlags, { cwd }));
  if (signatures?.problems.length > 0) {
    throw new GateFailure(`簽章驗證未通過（npm audit signatures），尚未檢查漏洞：\n${signatures.problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
  if (signatures) console.log(`[gate] 簽章驗證通過（npm audit signatures，${elapsedSince(start)}）`);
}

/** 簽章只證明 registry 上的「名稱@版本」沒有問題，這裡確認 lockfile 安裝的就是它。 */
async function checkContent(lockfile, bypasses, { cwd }) {
  const packages = fromRegistry(lockfile.dependencies);
  if (packages.length > 0) {
    const start = performance.now();
    console.log(`[gate] 和 registry 比對 ${packages.length} 個套件，其中 ${notInstalled(cwd, packages).length} 個沒有安裝在這個平台`);
    const source = await readSource(sources.npmSignatures, bypasses, publishedReader(packages, npmFlags, { cwd }));
    if (source) {
      rejectForeignContent(lockfile.dependencies, source.published);
      console.log(`[gate] lockfile 的 ${packages.length} 個套件和 registry 上的內容一致（${elapsedSince(start)}）`);
    }
  }
  rejectUndeclaredSources(cwd, lockfile);
}

/**
 * 由 audit-ci 判斷有沒有超過門檻的漏洞，回傳它的結果 { code, stdout, stderr }；code 不是 0 就是擋下。
 * 這時 gate 已經讀到 advisory，所以 audit-ci 沒有完成檢查時一律失敗，不能繞過。
 */
async function runAuditCi(exceptions, { cwd }) {
  const args = [
    '--high',
    '--package-manager', 'npm',
    // 只轉交驗證過的 ID，不讓 audit-ci 讀這份檔案，檔案裡的其他設定就不會影響 gate
    ...(exceptions.length > 0 ? ['--allowlist', ...exceptions.map(({ id }) => id)] : []),
    // audit-ci 規定轉交給 npm 的參數前面要加反斜線
    '--extra-args', ...[...npmFlags, ...fetchFlags].map((arg) => `\\${arg}`),
  ];
  const audit = await retryUnavailable(' audit-ci 的檢查結果', async () => {
    const result = await runTool('audit-ci', args, { cwd });
    // audit-ci 檢查到漏洞與自己讀不到資料時都以 1 結束，只有前者會印出這一句
    const finished = result.code === 0 || result.stderr.includes('Failed security audit due to');
    return finished ? result : { unavailable: 'audit-ci 沒有完成檢查，原因見上方它的輸出' };
  });
  if (audit.unavailable !== undefined) throw new GateFailure(`漏洞檢查無法完成（audit-ci），不能繞過：${audit.unavailable}`);
  return audit;
}

async function checkVulnerabilities(exceptions, { cwd }) {
  const audit = await runAuditCi(exceptions, { cwd });
  if (audit.code !== 0) throw new GateFailure('漏洞檢查未通過（audit-ci）。上方列出的 GHSA 與套件是 high／critical 漏洞。');
}

/** audit-ci 擋下的 GHSA ID，取自它擋下時印出的「Vulnerable advisories are:」之後的網址。 */
function blockedIds({ code, stderr }) {
  if (code === 0) return [];
  const [, section = ''] = stderr.split('Vulnerable advisories are:');
  const ids = [...section.matchAll(/https:\/\/github\.com\/advisories\/(GHSA(?:-[0-9a-z]{4}){3})/g)].map(([, id]) => id);
  if (ids.length === 0) throw new GateFailure('audit-ci 擋下了，但看不出是哪些漏洞，issue 沒有更新。原因見上方它的輸出');
  return [...new Set(ids)];
}

/** lockfile 的 packages，用來查目前安裝的版本。重掃不驗證 lockfile 的內容，那是部署 gate 的事。 */
function readPackages(lockfilePath) {
  try {
    const { packages } = JSON.parse(readFileSync(lockfilePath, 'utf8'));
    return isObject(packages) ? packages : {};
  } catch (error) {
    throw new GateFailure(`無法讀取 ${lockfilePath}：${error.message}`);
  }
}

/**
 * lockfile 重掃（docs/adr/0002-dependency-policy-npm.md §1 的重掃步驟）：只驗證 audit-ci.jsonc 並跑 audit-ci，
 * 把 gate 會擋下的漏洞寫進 issue。不安裝、不驗簽章、不和 registry 比對。查到漏洞不算失敗，讀不到資料才失敗。
 */
async function rescanLockfile(cwd, lockfilePath, token) {
  const lockfile = relative(process.cwd(), lockfilePath).split(sep).join('/');
  if (!isLockfilePath(lockfile)) throw new GateFailure(`lockfile 的路徑是「${lockfile}」，要在執行 gate 的目錄之下，只能用英數字與 . _ @ + / -，最長 200 個字元`);
  const { runUrl, tracker } = rescanTracker(token);
  // 過期的例外視為無效。重掃不擋部署，讀不到資料就該失敗，所以不理會繞過紀錄
  const exceptions = loadExceptions(join(cwd, 'audit-ci.jsonc'), auditCiList, { ignoreExpired: true });
  const packages = readPackages(lockfilePath);

  await checkToolVersions(cwd);
  await rejectWorkspaceFilter(cwd);
  const { report } = await readSource(sources.npmAdvisories, [], () => probeAdvisories(npmFlags, { cwd }));
  const findings = describeAdvisories(blockedIds(await runAuditCi(exceptions, { cwd })), report, packages);
  for (const finding of findings) console.log(`[gate] gate 會擋下 ${finding.id}（${finding.severity}）：${finding.package} ${finding.installedVersion}，經由 ${finding.via}`);
  return syncLockfileIssue({ lockfile, runUrl, findings, tracker });
}

export const npmEntry = {
  options: {
    'lockfile-dir': { type: 'string', default: '.' },
    // true 時改成 lockfile 重掃：維護這份 lockfile 的追蹤 issue，不理會 bypass-file
    rescan: { type: 'string', default: 'false' },
    ...bypassOptions,
  },
  choices: { rescan: ['true', 'false'] },

  async run({ 'lockfile-dir': lockfileDir, 'bypass-file': bypassFile, rescan }) {
    const token = takeToken();
    const cwd = resolve(lockfileDir);
    // 沒有 lockfile 時 npm 可能往上層找到別的專案，所以先確認
    const lockfilePath = join(cwd, 'package-lock.json');
    if (!existsSync(lockfilePath)) throw new GateFailure(`找不到 lockfile：${lockfilePath}`);
    if (rescan === 'true') return rescanLockfile(cwd, lockfilePath, token);

    const exceptions = loadExceptions(join(cwd, 'audit-ci.jsonc'), auditCiList);
    const bypasses = loadBypasses(bypassFile);
    const lockfile = readLockfile(cwd);

    await checkToolVersions(cwd);
    await rejectWorkspaceFilter(cwd);

    const installStart = performance.now();
    const install = await runTool('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', ...installFlags, ...npmFlags], { cwd });
    if (install.code !== 0) throw new GateFailure(`安裝失敗（npm ci），尚未檢查簽章與漏洞。原因見上方 npm 的輸出。${describeForeign(lockfile, install)}`);
    console.log(`[gate] 安裝完成（npm ci，${elapsedSince(installStart)}）`);

    // 沒有依賴時 npm audit signatures 會以失敗結束
    if (lockfile.dependencies.length === 0) console.log('[gate] lockfile 裡沒有依賴，略過簽章驗證');
    else await checkSignatures(bypasses, { cwd });
    await checkContent(lockfile, bypasses, { cwd });

    // audit-ci 的輸出看不出讀不到的原因，所以 gate 先讀一次，確認讀得到再交給它判斷
    const auditStart = performance.now();
    const readable = await readSource(sources.npmAdvisories, bypasses, () => probeAdvisories(npmFlags, { cwd }));
    if (readable) {
      await checkVulnerabilities(exceptions, { cwd });
      console.log(`[gate] 漏洞檢查通過（npm audit、audit-ci，${elapsedSince(auditStart)}）`);
    }
  },
};
