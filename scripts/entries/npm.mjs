import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bypassOptions, loadBypasses } from '../lib/bypass.mjs';
import { readSource, retryUnavailable } from '../lib/data-source.mjs';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { fromRegistry, readLockfile, rejectForeignContent, rejectUndeclaredSources } from '../lib/npm-lockfile.mjs';
import { fetchFlags, publishedReader, readAdvisories, readSignatures } from '../lib/npm-sources.mjs';
import { readVersion, runTool } from '../lib/run-tool.mjs';
import { sources } from '../lib/sources.mjs';
import { auditCiList } from '../lists/audit-ci.mjs';

// 和 devEngines 的下限一致（docs/adr/0002-dependency-policy-npm.md §3）。太舊的 npm 會默默略過供應鏈防護設定，也沒有 npm install-scripts
const minimumNpm = [11, 18, 0];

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

// 專案的 .npmrc 應該已經這樣設定（§3），gate 不依賴它：lockfile 的來源不是 registry 時，安裝就會失敗
const sourceFlags = ['--allow-git=none', '--allow-remote=none'];

function meetsMinimum(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const difference = minimumNpm.map((part, i) => Number(match[i + 1]) - part).find((part) => part !== 0);
  return difference === undefined || difference > 0;
}

async function checkToolVersions(cwd) {
  const npm = await readVersion('npm', { cwd });
  if (!meetsMinimum(npm)) throw new GateFailure(`npm 版本是 ${npm}，至少要 ${minimumNpm.join('.')}。`);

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
  const signatures = await readSource(sources.npmSignatures, bypasses, () => readSignatures(npmFlags, { cwd }));
  if (signatures?.problems.length > 0) {
    throw new GateFailure(`簽章驗證未通過（npm audit signatures），尚未檢查漏洞：\n${signatures.problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
}

/** 簽章只證明 registry 上的「名稱@版本」沒有問題，這裡確認 lockfile 安裝的就是它。 */
async function checkContent(lockfile, bypasses, { cwd }) {
  const packages = fromRegistry(lockfile.dependencies);
  if (packages.length > 0) {
    const source = await readSource(sources.npmSignatures, bypasses, publishedReader(packages, npmFlags, { cwd }));
    if (source) {
      rejectForeignContent(lockfile.dependencies, source.published);
      console.log(`[gate] lockfile 的 ${packages.length} 個套件和 registry 上的內容一致`);
    }
  }
  rejectUndeclaredSources(cwd, lockfile);
}

/** 由 audit-ci 判斷有沒有超過門檻的漏洞。這時 gate 已經讀到 advisory，所以任何失敗都不能繞過。 */
async function checkVulnerabilities(exceptions, { cwd }) {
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
  if (audit.code !== 0) throw new GateFailure('漏洞檢查未通過（audit-ci）。上方列出的 GHSA 與套件是 high／critical 漏洞。');
}

export const npmEntry = {
  options: {
    'lockfile-dir': { type: 'string', default: '.' },
    ...bypassOptions,
  },

  async run({ 'lockfile-dir': lockfileDir, 'bypass-file': bypassFile }) {
    const cwd = resolve(lockfileDir);
    // 沒有 lockfile 時 npm 可能往上層找到別的專案，所以先確認
    const lockfilePath = join(cwd, 'package-lock.json');
    if (!existsSync(lockfilePath)) throw new GateFailure(`找不到 lockfile：${lockfilePath}`);

    const exceptions = loadExceptions(join(cwd, 'audit-ci.jsonc'), auditCiList);
    const bypasses = loadBypasses(bypassFile);
    const lockfile = readLockfile(cwd);

    await checkToolVersions(cwd);
    await rejectWorkspaceFilter(cwd);

    const install = await runTool('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', ...sourceFlags, ...npmFlags], { cwd });
    if (install.code !== 0) throw new GateFailure(`安裝失敗（npm ci），尚未檢查簽章與漏洞。原因見上方 npm 的輸出。${describeForeign(lockfile, install)}`);

    // 沒有依賴時 npm audit signatures 會以失敗結束
    if (lockfile.dependencies.length === 0) console.log('[gate] lockfile 裡沒有依賴，略過簽章驗證');
    else await checkSignatures(bypasses, { cwd });
    await checkContent(lockfile, bypasses, { cwd });

    // audit-ci 的輸出看不出讀不到的原因，所以 gate 先讀一次，確認讀得到再交給它判斷
    const advisories = await readSource(sources.npmAdvisories, bypasses, () => readAdvisories(npmFlags, { cwd }));
    if (advisories) await checkVulnerabilities(exceptions, { cwd });
  },
};
