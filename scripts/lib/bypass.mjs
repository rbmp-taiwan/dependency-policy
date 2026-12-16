// 資料源中斷時的繞過紀錄 gate-bypass.yaml（docs/adr/0001-dependency-policy.md §4）。所有入口共用。
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadTimedList } from './timed-list.mjs';

const sources = ['npm-advisories', 'npm-signatures', 'trivy-db', 'node-security-wg'];

/** 每個入口都要併進自己的 options。 */
export const bypassOptions = {
  'bypass-file': { type: 'string', default: 'gate-bypass.yaml' },
};

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function parse(text) {
  // 這個 parser 把沒加引號的日期讀成字串，所以加不加引號都一樣
  const records = parseYaml(text);
  if (!Array.isArray(records)) throw new Error('最外層要是清單，每筆以「- source:」開頭；不需要繞過時請刪除這個檔案');
  return records.map((record) => {
    if (!isObject(record)) return { malformed: '要寫成有各個欄位的物件' };
    const { source, reason, owner, added, expires } = record;
    return { id: source, source, reason, owner, added, expires };
  });
}

/**
 * 讀取並驗證繞過紀錄，給 readSource 使用。file 相對於執行 gate 的目錄，因為同一份紀錄會影響多個入口；
 * 空字串表示完全不理會繞過紀錄。
 */
export function loadBypasses(file) {
  if (file === '') return [];
  return loadTimedList(resolve(file), {
    title: '繞過紀錄',
    advice: '資料源已恢復就刪除這筆，還沒恢復就續期',
    fields: { source: 'source', reason: 'reason', owner: 'owner', added: 'added', expires: 'expires' },
    choice: { field: 'source', values: sources },
    limit: () => ({ days: 3, subject: '繞過紀錄' }),
    parse,
  });
}
