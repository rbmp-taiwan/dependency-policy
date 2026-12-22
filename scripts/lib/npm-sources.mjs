// npm 入口的資料源：執行 npm 並分清「讀到了」「讀不到」「其他失敗」，供 readSource 使用。
// npm 在這三種情況的結束碼都可能是 1，只能看 --json 的輸出。判斷依據是 npm 11、12 的實際輸出，升級 npm 時要重新確認。
import semver from 'semver';
import { GateFailure } from './gate-failure.mjs';
import { isObject } from './is-object.mjs';
import { runTool } from './run-tool.mjs';

// 重試由 gate 負責。npm 內建的重試不涵蓋 advisory API，其他請求則會等上好幾分鐘
export const fetchFlags = ['--fetch-retries=0', '--fetch-timeout=30000'];

async function runNpmJson(args, { cwd }) {
  const { code, stdout, stderr } = await runTool('npm', args, { cwd, quiet: true });
  let report = null;
  try {
    const parsed = JSON.parse(stdout);
    if (typeof parsed === 'object') report = parsed;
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

/**
 * npm-advisories：確認讀得到，讀得到時回傳 { report }，是 npm audit --json 的報告。
 * 有沒有漏洞由 audit-ci 判斷；報告只用來說明 audit-ci 擋下的是什麼。
 */
export async function probeAdvisories(flags, { cwd }) {
  const { report, description } = await runNpmJson(['audit', '--json', ...flags, ...fetchFlags], { cwd });
  if (report?.auditReportVersion === 2 && isObject(report.vulnerabilities)) return { report };
  if (report && isAdvisoryOutage(report)) return { unavailable: description };
  throw cannotBypass('漏洞檢查無法完成（npm audit）', description);
}

/** 有漏洞的套件經由哪些直接依賴帶進來：沿著 npm audit 報告的 effects 往上找。 */
function directDependents(vulnerabilities, name) {
  const found = new Set();
  const seen = new Set();
  const queue = [name];
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current) || !isObject(vulnerabilities[current])) continue;
    seen.add(current);
    if (vulnerabilities[current].isDirect) found.add(current);
    queue.push(...(vulnerabilities[current].effects ?? []));
  }
  return found.size > 0 ? [...found].sort().join('、') : '看不出來，見工作紀錄';
}

/** 受影響範圍的上限就是修補版本，例如 <8.1.1 是 8.1.1。有好幾條版本線時各列一個。 */
function fixedVersionOf(range) {
  let sets;
  try {
    sets = new semver.Range(range).set;
  } catch {
    return '?';
  }
  const fixes = sets.map((set) => {
    const below = set.find(({ operator }) => operator === '<');
    if (below) return below.semver.version;
    const atMost = set.find(({ operator }) => operator === '<=');
    return atMost ? `高於 ${atMost.semver.version}` : null;
  });
  if (fixes.every((fix) => fix === null)) return '還沒有修補版本';
  return `${fixes.filter(Boolean).join('、')}${fixes.includes(null) ? '，部分版本線還沒有修補' : ''}`;
}

function describeFix(fix) {
  if (fix === true) return 'npm audit fix（不必升 major）';
  if (isObject(fix)) return `${fix.name}@${fix.version}${fix.isSemVerMajor ? '，major' : ''}`;
  return '還沒有修補版本';
}

/**
 * audit-ci 擋下的每個 GHSA，從 probeAdvisories 讀到的報告補上 issue 要列出的內容，每個受影響的套件一筆：
 * { id, package, severity, installedVersion, fixedVersion, fix, via }。packages 是 lockfile 的 packages，用來查目前安裝的版本。
 * 報告和 audit-ci 是分開查的，報告裡沒有的 ID 代表兩次查到的不同，這時失敗，下次重掃再試。
 */
export function describeAdvisories(ids, { vulnerabilities }, packages) {
  return ids.flatMap((id) => {
    const affected = new Map();
    for (const [name, vulnerability] of Object.entries(vulnerabilities)) {
      for (const advisory of vulnerability.via ?? []) {
        if (isObject(advisory) && advisory.url === `https://github.com/advisories/${id}`) affected.set(name, { advisory, vulnerability });
      }
    }
    if (affected.size === 0) throw new GateFailure(`audit-ci 擋下了 ${id}，但 npm audit 的報告裡沒有這一筆，可能是兩次查詢之間資料有變動。issue 沒有更新，下次重掃再試`);
    return [...affected].map(([name, { advisory, vulnerability }]) => ({
      id,
      package: name,
      severity: advisory.severity === 'critical' ? 'critical' : 'high',
      installedVersion: [...new Set((vulnerability.nodes ?? []).map((node) => packages[node]?.version ?? '?'))].join('、') || '?',
      fixedVersion: fixedVersionOf(advisory.range),
      fix: describeFix(vulnerability.fixAvailable),
      via: directDependents(vulnerabilities, name),
    }));
  });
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

// 一次查詢 25 個、同時 8 個行程：約 1,500 個套件在 4 核心上 30 秒
const packBatchSize = 25;
const packConcurrency = 8;

const packFlags = [
  '--dry-run', '--ignore-scripts',
  // 冷卻期與來源限制在安裝時已經套用；這裡查的是 registry 自己提供的內容，這兩個設定會讓查詢失敗
  '--min-release-age=0', '--allow-remote=all',
  // 其他平台的套件要下載整個 tarball，可能有上百 MB，所以等得比其他請求久
  '--fetch-retries=0', '--fetch-timeout=120000',
];

/** 分成幾組，同名的套件放在不同組，因為 npm 12 的輸出以名稱為 key。 */
function toBatches(packages) {
  const batches = [];
  for (const item of packages) {
    let batch = batches.find(({ length, names }) => length < packBatchSize && !names.has(item.name));
    if (!batch) batches.push(batch = { length: 0, names: new Set(), ids: [] });
    batch.length += 1;
    batch.names.add(item.name);
    batch.ids.push(`${item.name}@${item.version}`);
  }
  return batches.map(({ ids }) => ids);
}

/**
 * 回傳給 readSource 使用的 read（資料源 npm-signatures）：registry 上每個「名稱@版本」的內容。
 * packages 是 { name, version }，可以重複。讀到時回傳 { published }，是「名稱@版本」→ { sha1, sha512 }，base64。
 * 用 npm pack 查，registry 的位址、scope 與認證就和安裝時相同；npm 會確認下載的內容符合 registry 的 metadata，多數已經在快取裡。
 */
export function publishedReader(packages, flags, { cwd }) {
  const published = new Map();
  const unique = [...new Map(packages.map((item) => [`${item.name}@${item.version}`, item])).values()];
  let pending = toBatches(unique);

  async function readBatch(ids) {
    const { code, report, error, description } = await runNpmJson(['pack', '--json', ...packFlags, ...flags, '--', ...ids], { cwd });
    if (outageCode.test(error.code)) return description;
    const found = new Map(code === 0 ? Object.values(report ?? {}).map((item) => [item?.id, item]) : []);
    for (const id of ids) {
      const { shasum, integrity } = found.get(id) ?? {};
      const sha512 = /^sha512-(\S+)$/.exec(integrity)?.[1];
      if (!sha512 || !/^[0-9a-f]{40}$/.test(shasum)) throw cannotBypass(`無法取得 ${id} 在 registry 上的內容（npm pack）`, description);
      published.set(id, { sha1: Buffer.from(shasum, 'hex').toString('base64'), sha512 });
    }
    return undefined;
  }

  return async () => {
    const queue = [...pending];
    let unavailable;
    let stopped = false;
    await Promise.all(Array.from({ length: packConcurrency }, async () => {
      while (queue.length > 0 && !stopped) {
        try {
          unavailable = await readBatch(queue.shift()) ?? unavailable;
          stopped ||= unavailable !== undefined;
        } catch (failure) {
          stopped = true;
          throw failure;
        }
      }
    }));
    // 重試時只查還沒讀到的
    pending = pending.filter((ids) => !ids.every((id) => published.has(id)));
    return unavailable === undefined ? { published } : { unavailable };
  };
}
