// 執行 Trivy，取得映像裡 OS 套件的漏洞（docs/adr/0001-dependency-policy.md §4、§8）。
// 下載漏洞 DB 與掃描分成兩步：只有前者失敗才算讀不到資料源。判斷依據是 Trivy 0.77.0 的實際輸出，升級時要重新確認。
import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GateFailure } from './gate-failure.mjs';
import { readVersion, runTool } from './run-tool.mjs';
import { testableMs } from './test-override.mjs';

// 版本與 digest 只釘在 trivy.Dockerfile 一處
const pinned = /^FROM \S+:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$/m.exec(readFileSync(new URL('../trivy.Dockerfile', import.meta.url), 'utf8'));
if (!pinned) throw new Error('scripts/trivy.Dockerfile 的 FROM 要同時寫明版本與 digest');
const [, pinnedVersion] = pinned;

// Trivy 自己出錯時固定以 1 結束，所以有漏洞時要用別的數字
const foundExitCode = 10;

// 和 Trivy 的預設相同，gate 在重試時輪流優先。Trivy 遇到 DNS 失敗或連線被拒時，不會自己換下一個來源
const databaseRepositories = ['mirror.gcr.io/aquasec/trivy-db:2', 'ghcr.io/aquasecurity/trivy-db:2'];

// 連上但不回應時 Trivy 不會自己結束，--timeout 對下載也沒有作用。DB 約 150 MB，平常 10–20 秒下載完
const downloadTimeoutMs = testableMs('GATE_TEST_TRIVY_TIMEOUT_MS', 3 * 60_000, '下載漏洞 DB 最多等待');
const scanTimeoutMs = testableMs('GATE_TEST_TRIVY_TIMEOUT_MS', 10 * 60_000, '掃描最多等待');

/**
 * Trivy 會讀工作目錄的 trivy.yaml、.trivyignore 與 TRIVY_* 環境變數，其中幾個能讓有漏洞的映像回報 0 筆。
 * 所以一律在空目錄執行、拿掉這些環境變數，並用參數明確關閉。
 */
async function isolated(run) {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-trivy-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^trivy_/i.test(name)));
  try {
    return await run({ cwd, env });
  } finally {
    // 剛被中止的工具可能還佔著目錄；刪不掉只是留下一個空目錄，不影響結果
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

const runTrivy = (args, timeoutMs) => isolated(({ cwd, env }) => runTool('trivy', [
  'image', '--quiet', '--config', '',
  // 預設會載入家目錄裡的 WASM 模組，模組可以改寫掃描結果
  '--module-dir', cwd,
  ...args,
], { cwd, env, quiet: true, timeoutMs }));

const describe = ({ code, stdout, stderr, timedOut }) => (timedOut && 'Trivy 太久沒有結束，已強制中止') || (stderr || stdout).trim() || `Trivy 以結束碼 ${code} 結束，沒有任何輸出`;

export async function checkTrivyVersion() {
  const output = await isolated((options) => readVersion('trivy', options));
  const version = /^Version: (\S+)/m.exec(output)?.[1] ?? output;
  if (version !== pinnedVersion) throw new GateFailure(`PATH 上的 trivy 版本是 ${version}，gate 釘住的是 ${pinnedVersion}。`);
}

/** 下載失敗，但原因在執行 gate 的機器上，例如磁碟已滿、快取目錄不能寫。Trivy 對這些情況用同一句開頭的訊息。 */
const isLocalProblem = (stderr) => /: (mkdir|mkdirtemp|open|openfile|write|rename|remove|unlinkat|chmod) ([A-Z]:)?[/\\]|no space left on device|permission denied|read-only file system|failed to verify certificate/i.test(stderr);

/** 回傳給 readSource 使用的 read（資料源 trivy-db）：確認本機有最新的漏洞 DB，讀到時回傳空物件。 */
export function databaseReader() {
  let repositories = databaseRepositories;
  return async () => {
    const result = await runTrivy(['--download-db-only', '--no-progress', '--db-repository', repositories.join(',')], downloadTimeoutMs);
    repositories = [...repositories.slice(1), repositories[0]];
    if (result.code === 0) return {};
    const outage = result.timedOut || (result.stderr.includes('failed to download vulnerability DB') && !isLocalProblem(result.stderr));
    if (outage) return { unavailable: describe(result) };
    throw new GateFailure(`無法下載 Trivy 的漏洞 DB，而且無法確定是資料源中斷，所以不能繞過：${describe(result)}`);
  };
}

function parseReport(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/**
 * 掃描 Docker daemon 上的映像，回傳所有已有修補的 high／critical 漏洞，還沒套用例外清單。
 * 每筆是 { id, package, purl, installedVersion, fixedVersion, severity }；同一個 CVE 影響多個套件時各有一筆。
 */
export async function scanOsPackages(image) {
  const result = await runTrivy([
    '--format', 'json', '--ignorefile', '',
    '--scanners', 'vuln', '--pkg-types', 'os', '--ignore-unfixed', '--severity', 'HIGH,CRITICAL',
    '--exit-code', String(foundExitCode),
    // 預設在本地找不到映像時會去 registry 拉同名的，檢查的就不是剛 build 的那一個
    '--image-src', 'docker',
    // DB 已經在前一步下載
    '--skip-db-update', '--skip-version-check',
    '--', image,
  ], scanTimeoutMs);
  const report = parseReport(result.stdout);
  if (![0, foundExitCode].includes(result.code) || !report) throw new GateFailure(`無法掃描映像 ${image}：${describe(result)}`);

  const results = report.Results ?? [];
  const vulnerabilities = results.flatMap(({ Vulnerabilities = [] }) => Vulnerabilities);
  if ((result.code === foundExitCode) !== (vulnerabilities.length > 0)) {
    throw new GateFailure(`無法確認映像 ${image} 的掃描結果：Trivy 以結束碼 ${result.code} 結束，報告裡卻有 ${vulnerabilities.length} 筆漏洞。`);
  }

  // 看不出 OS 或讀不到套件時，Trivy 照樣回報沒有漏洞
  const os = report.Metadata?.OS;
  const packages = results.flatMap(({ Packages = [] }) => Packages);
  if (!os?.Family || packages.length === 0) {
    throw new GateFailure(`Trivy 在映像 ${image} 裡找不到 OS 套件，無法確認有沒有漏洞。沒有 OS 的映像（例如 FROM scratch）或 Trivy 不支援的 OS 都會這樣，請改用支援的基底映像。`);
  }
  const osName = `${os.Family} ${os.Name}`;
  console.log(`[gate] Trivy 檢查了 ${image} 的 ${packages.length} 個 OS 套件（${osName}）`);
  if (os.EOSL) console.log(`[gate] 警告：${osName} 已停止支援，漏洞資料可能不完整。請升級基底映像`);

  return vulnerabilities.map((item) => ({
    id: item.VulnerabilityID,
    package: item.PkgName,
    purl: item.PkgIdentifier?.PURL,
    installedVersion: item.InstalledVersion,
    fixedVersion: item.FixedVersion,
    severity: item.Severity.toLowerCase(),
  }));
}
