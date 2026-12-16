// 例外清單共用的規則（docs/adr/0001-dependency-policy.md §3）。各種檔案格式由 lists/ 裡的 adapter 轉成這裡的共同欄位。
import { existsSync, readFileSync } from 'node:fs';
import { GateFailure } from './gate-failure.mjs';

const dayMs = 86_400_000;
const maxDays = new Map([['critical', 7], ['high', 30]]);

const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

/** YYYY-MM-DD 轉成 UTC 午夜的時間戳；格式不對或沒有這一天時回傳 null。 */
function parseDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  // 2026-02-30 這種日期會被 Date 默默進位到下個月
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? date.getTime() : null;
}

/** 過期以外的所有問題。 */
function findFormatProblems(exception, fields) {
  if (exception.malformed) return [exception.malformed];
  const { severity } = exception;
  const problems = [...exception.formatProblems];
  const filled = (field) => !isBlank(exception[field]);

  for (const [field, name] of Object.entries(fields)) {
    if (!filled(field)) problems.push(`缺少 ${name}（必填，要是有內容的字串）`);
  }

  if (filled('severity') && !maxDays.has(severity)) {
    problems.push(`${fields.severity} 是「${severity}」，只能是 ${[...maxDays.keys()].join(' 或 ')}`);
  }

  for (const field of ['added', 'expires']) {
    if (filled(field) && parseDay(exception[field]) === null) {
      problems.push(`${fields[field]} 的日期無法解析：「${exception[field]}」，格式是 YYYY-MM-DD`);
    }
  }

  const added = parseDay(exception.added);
  const expires = parseDay(exception.expires);
  // 維護者的時區可能比 UTC 早，當地的今天最多是 UTC 的明天
  if (added !== null && added > Date.now() + dayMs) {
    problems.push(`${fields.added} 在未來（${exception.added}），要填加入或續期的當天`);
  }
  if (added !== null && expires !== null && expires - added > maxDays.get(severity) * dayMs) {
    problems.push(`${severity} 的例外最長 ${maxDays.get(severity)} 天，${exception.added} 到 ${exception.expires} 超過時限`);
  }
  return problems;
}

/** 到期日當天 00:00（UTC）起視為過期。和格式問題分開，因為過期的例外只是失效，內容仍然正確。 */
function isExpired({ expires }) {
  const day = parseDay(expires);
  return day !== null && day <= Date.now();
}

/**
 * 讀取並驗證例外清單，回傳有效的例外；清單不存在時回傳空陣列，有任何問題就擋下。
 * format 是 adapter：
 * - fields：共同欄位（id、reason、severity、added、expires）→ 檔案裡的欄位名稱，全部必填
 * - parse(text)：依檔案順序回傳每一筆的共同欄位，加上 formatProblems（這種格式才有的問題）；
 *   結構不對、讀不出欄位的那一筆改成回傳 { id?, malformed: 原因 }；整份檔案讀不懂時丟出錯誤
 */
export function loadExceptions(path, { fields, parse }) {
  if (!existsSync(path)) return [];

  let exceptions;
  try {
    exceptions = parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new GateFailure(`無法讀取例外清單 ${path}：${error.message}`);
  }

  const lines = exceptions.flatMap((exception, index) => {
    const problems = findFormatProblems(exception, fields);
    if (isExpired(exception)) problems.push(`已過期（${fields.expires} 是 ${exception.expires}，以 UTC 計算），請修補後刪除這筆，或續期`);
    return problems.map((problem) => `  - 第 ${index + 1} 筆（${exception.id ?? '沒有 ID'}）：${problem}`);
  });
  if (lines.length > 0) throw new GateFailure(`例外清單 ${path} 有問題，尚未開始檢查：\n${lines.join('\n')}`);
  return exceptions;
}
