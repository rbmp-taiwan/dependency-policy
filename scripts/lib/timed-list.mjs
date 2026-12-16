// 有期限的紀錄共用的規則：例外清單（docs/adr/0001-dependency-policy.md §3）與繞過紀錄（§4）。
// 各種檔案格式由 adapter 轉成這裡的共同欄位。
import { existsSync, readFileSync } from 'node:fs';
import { GateFailure } from './gate-failure.mjs';

export const dayMs = 86_400_000;

const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

/** YYYY-MM-DD 轉成 UTC 午夜的時間戳；格式不對或沒有這一天時回傳 null。 */
export function parseDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  // 2026-02-30 這種日期會被 Date 默默進位到下個月
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? date.getTime() : null;
}

/** 過期以外的所有問題。 */
function findFormatProblems(record, { fields, choice, limit }) {
  if (record.malformed) return [record.malformed];
  const problems = [...(record.formatProblems ?? [])];
  const filled = (field) => !isBlank(record[field]);

  for (const [field, name] of Object.entries(fields)) {
    if (!filled(field)) problems.push(`缺少 ${name}（必填，要是有內容的字串）`);
  }

  if (filled(choice.field) && !choice.values.includes(record[choice.field])) {
    problems.push(`${fields[choice.field]} 是「${record[choice.field]}」，只能是 ${choice.values.join('、')} 其中之一`);
  }

  for (const field of ['added', 'expires']) {
    if (filled(field) && parseDay(record[field]) === null) {
      problems.push(`${fields[field]} 的日期無法解析：「${record[field]}」，格式是 YYYY-MM-DD`);
    }
  }

  const added = parseDay(record.added);
  const expires = parseDay(record.expires);
  // 維護者的時區可能比 UTC 早，當地的今天最多是 UTC 的明天
  if (added !== null && added > Date.now() + dayMs) {
    problems.push(`${fields.added} 在未來（${record.added}），要填加入或續期的當天`);
  }
  const { days, subject } = limit(record);
  if (added !== null && expires !== null && expires - added > days * dayMs) {
    problems.push(`${subject}最長 ${days} 天，${record.added} 到 ${record.expires} 超過時限`);
  }
  return problems;
}

/** 到期日當天 00:00（UTC）起視為過期。和格式問題分開，因為過期只是失效，內容仍然正確。 */
function isExpired({ expires }) {
  const day = parseDay(expires);
  return day !== null && day <= Date.now();
}

/**
 * 讀取並驗證一份清單，回傳有效的紀錄；檔案不存在時回傳空陣列，有任何問題就擋下。
 * - title：這種清單在訊息裡的名稱；advice：過期時該怎麼處理
 * - fields：共同欄位 → 檔案裡的欄位名稱，全部必填，一定要有 added 與 expires
 * - choice：{ field, values }，只能從固定的值裡選的欄位
 * - limit(紀錄)：{ days, subject }，最長天數與訊息裡的主詞；days 是 undefined 時不檢查
 * - parse(text)：依檔案順序回傳每一筆的共同欄位，可以加上 id（訊息裡用來指出是哪一筆）與
 *   formatProblems（這種格式才有的問題）；結構不對、讀不出欄位的那一筆改成回傳 { id?, malformed: 原因 }；
 *   整份檔案讀不懂時丟出錯誤
 * - ignoreExpired：過期的紀錄視為無效，不列入回傳值，也不因此擋下；內容有其他問題時仍然擋下
 */
export function loadTimedList(path, rules) {
  const { title, advice, fields, parse, ignoreExpired = false } = rules;
  if (!existsSync(path)) return [];

  let records;
  try {
    records = parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new GateFailure(`無法讀取${title} ${path}：${error.message}`);
  }

  const lines = records.flatMap((record, index) => {
    const problems = findFormatProblems(record, rules);
    if (isExpired(record) && !ignoreExpired) problems.push(`已過期（${fields.expires} 是 ${record.expires}，以 UTC 計算），${advice}`);
    return problems.map((problem) => `  - 第 ${index + 1} 筆（${record.id ?? '沒有 ID'}）：${problem}`);
  });
  if (lines.length > 0) throw new GateFailure(`${title} ${path} 有問題，尚未開始檢查：\n${lines.join('\n')}`);
  if (!ignoreExpired) return records;
  for (const { id, expires } of records.filter(isExpired)) console.log(`[gate] ${title}裡的 ${id} 已過期（${expires}），視為無效`);
  return records.filter((record) => !isExpired(record));
}
