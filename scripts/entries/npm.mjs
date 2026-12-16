import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { readVersion, runTool } from '../lib/run-tool.mjs';
import { auditCiList } from '../lists/audit-ci.mjs';

// 和 devEngines 的下限一致（docs/adr/0002-dependency-policy-npm.md §3）。太舊的 npm 會默默略過供應鏈防護設定，也沒有 npm install-scripts
const minimumNpm = [11, 18, 0];

// 版本只釘在 package.json 一處
const pinnedAuditCi = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).dependencies['audit-ci'];

// 專案的 .npmrc 寫 omit=dev，或環境有 NODE_ENV=production 時，npm 連 audit 都會默默略過那些依賴。
// include 優先於 omit，所以每個步驟都明確帶上。
const includeAll = ['--include=dev', '--include=optional', '--include=peer'];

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

export const npmEntry = {
  options: {
    'lockfile-dir': { type: 'string', default: '.' },
  },

  async run({ 'lockfile-dir': lockfileDir }) {
    const cwd = resolve(lockfileDir);
    // 沒有 lockfile 時 npm 可能往上層找到別的專案，所以先確認
    const lockfile = join(cwd, 'package-lock.json');
    if (!existsSync(lockfile)) throw new GateFailure(`找不到 lockfile：${lockfile}`);

    const exceptions = loadExceptions(join(cwd, 'audit-ci.jsonc'), auditCiList);

    await checkToolVersions(cwd);

    const install = await runTool('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', ...includeAll], { cwd });
    if (install.code !== 0) throw new GateFailure('安裝失敗（npm ci），尚未檢查簽章與漏洞。原因見上方 npm 的輸出。');

    const signatures = await runTool('npm', ['audit', 'signatures', ...includeAll], { cwd });
    if (signatures.code !== 0) throw new GateFailure('簽章驗證未通過（npm audit signatures），尚未檢查漏洞。原因見上方 npm 的輸出。');

    const audit = await runTool('audit-ci', [
      '--high',
      '--package-manager', 'npm',
      // 只轉交驗證過的 ID，不讓 audit-ci 讀這份檔案，檔案裡的其他設定就不會影響 gate
      ...(exceptions.length > 0 ? ['--allowlist', ...exceptions.map(({ id }) => id)] : []),
      // audit-ci 規定轉交給 npm 的參數前面要加反斜線
      '--extra-args', ...includeAll.map((arg) => `\\${arg}`),
    ], { cwd });
    if (audit.code !== 0) {
      // audit-ci 檢查到漏洞與讀不到 advisory 時都以 1 結束，所以訊息不斷言是哪一種
      throw new GateFailure('漏洞檢查未通過（audit-ci）。上方列出的 GHSA 與套件是 high／critical 漏洞；沒有列出時，是 audit-ci 無法完成檢查。');
    }
  },
};
