// 例外清單的規則（docs/adr/0001-dependency-policy.md §3）。各種檔案格式由 lists/ 裡的 adapter 轉成共同欄位。
import { loadTimedList } from './timed-list.mjs';

/** 嚴重度 → 修補時限（天），§2。 */
export const maxDays = new Map([['critical', 7], ['high', 30]]);

/**
 * 讀取並驗證例外清單，回傳有效的例外；清單不存在時回傳空陣列，有任何問題就擋下。
 * format 是 adapter，提供 fields（id、reason、severity、added、expires 的欄位名稱）與 parse，格式見 loadTimedList。
 * ignoreExpired：過期的例外視為無效，不擋下，給每週重掃使用（§9）。
 */
export function loadExceptions(path, { fields, parse }, { ignoreExpired } = {}) {
  return loadTimedList(path, {
    title: '例外清單',
    advice: '請修補後刪除這筆，或續期',
    fields,
    choice: { field: 'severity', values: [...maxDays.keys()] },
    limit: ({ severity }) => ({ days: maxDays.get(severity), subject: `${severity} 的例外` }),
    parse,
    ignoreExpired,
  });
}
