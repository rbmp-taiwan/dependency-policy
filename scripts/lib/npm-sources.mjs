// npm 入口的兩個資料源：執行 npm 並分清「讀到了」「讀不到」「其他失敗」，供 readSource 使用。
// npm 在這三種情況的結束碼都可能是 1，只能看 --json 的輸出。判斷依據是 npm 11、12 的實際輸出，升級 npm 時要重新確認。
import { GateFailure } from './gate-failure.mjs';
import { runTool } from './run-tool.mjs';

// 重試由 gate 負責。npm 內建的重試不涵蓋 advisory API，其他請求則會等上好幾分鐘
export const fetchFlags = ['--fetch-retries=0', '--fetch-timeout=30000'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

async function runNpmJson(args, { cwd }) {
  const { code, stdout, stderr } = await runTool('npm', args, { cwd, quiet: true });
  let report = null;
  try {
    const parsed = JSON.parse(stdout);
    if (isObject(parsed)) report = parsed;
  } catch {
    // 留給呼叫端判斷：沒有 JSON 時看 stderr
  }
  const error = isObject(report?.error) ? report.error : {};
  const description = [report?.message, error.code, error.summary, error.detail].filter((text) => typeof text === 'string' && text !== '').join(' ')
    || (stderr || stdout).trim()
    || `npm 以結束碼 ${code} 結束，沒有任何輸出`;
  return { code, stdout, stderr, report, error, description };
}

const cannotBypass = (step, description) => new GateFailure(`${step}，而且無法確定是資料源中斷，所以不能繞過：${description}`);

const unreachable = /^network timeout at: |^invalid json response body at |reason: .*(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up)/;

function isAdvisoryOutage({ message, statusCode }) {
  if (typeof message !== 'string') return false;
  return statusCode === undefined ? unreachable.test(message) : statusCode >= 500 || statusCode === 429;
}

/** npm-advisories。讀到時回傳空物件：只確認讀得到，有沒有漏洞由 audit-ci 判斷。 */
export async function readAdvisories(flags, { cwd }) {
  const { report, description } = await runNpmJson(['audit', '--json', ...flags, ...fetchFlags], { cwd });
  if (report?.auditReportVersion === 2 && isObject(report.vulnerabilities)) return {};
  if (report && isAdvisoryOutage(report)) return { unavailable: description };
  throw cannotBypass('漏洞檢查無法完成（npm audit）', description);
}

const outageCode = /^(E5\d\d|E429|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|FETCH_ERROR)$/;

/** 讀取 Sigstore 的公鑰失敗時，npm 不一定給錯誤代碼，只能看訊息。 */
function isSigstoreOutage({ report, error, stdout, stderr }) {
  if (stdout.trim() === '') return stderr.includes('aborted due to timeout');
  if (!report || error.code !== undefined) return false;
  if (error.summary === 'fetch failed') return !/certificate/i.test(error.detail ?? '');
  return error.summary === 'Failed to download';
}

/** npm-signatures。讀到時回傳 { problems }，每個簽章無效或缺少簽章的套件一行。 */
export async function readSignatures(flags, { cwd }) {
  const result = await runNpmJson(['audit', 'signatures', '--json', ...flags, ...fetchFlags], { cwd });
  const { code, report, error, description } = result;
  if (Array.isArray(report?.invalid) && Array.isArray(report.missing)) {
    const problems = [
      ...report.invalid.map((item) => `簽章或來源證明無效：${item.name}@${item.version}（${item.code}）`),
      ...report.missing.map((item) => `缺少簽章：${item.name}@${item.version}`),
    ];
    if (problems.length > 0 || code === 0) return { problems };
  } else if (outageCode.test(error.code) || isSigstoreOutage(result)) {
    return { unavailable: description };
  }
  throw cannotBypass('簽章驗證無法完成（npm audit signatures）', description);
}
