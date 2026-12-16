import jju from 'jju';

// GitHub 公布的格式。audit-ci 也接受套件名稱與路徑，放行範圍比單一漏洞大；大小寫不同則默默比對不到
const ghsaPattern = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function toException(record) {
  if (!isObject(record)) return { malformed: '要寫成「GHSA ID → 各欄位」的物件' };
  const ids = Object.keys(record);
  // audit-ci 只採用第一個 key，其餘默默略過
  if (ids.length !== 1) return { malformed: `一筆只能有一個 GHSA ID，這筆有 ${ids.length} 個` };

  const [id] = ids;
  if (!isObject(record[id])) return { id, malformed: '要寫成「GHSA ID → 各欄位」的物件' };

  const { active, notes, severity, added, expiry } = record[id];
  const formatProblems = [];
  if (!ghsaPattern.test(id)) formatProblems.push('ID 不是 GHSA 的格式（GHSA-xxxx-xxxx-xxxx，後三段小寫），不接受套件名稱或路徑');
  // audit-ci 會默默略過沒有啟用的條目
  if (active !== true) formatProblems.push('缺少 "active": true');
  return { id, reason: notes, severity, added, expires: expiry, formatProblems };
}

/** audit-ci.jsonc 的 adapter（docs/adr/0002-dependency-policy-npm.md §2）。只讀 allowlist，其他設定一律不採用。 */
export const auditCiList = {
  fields: { id: 'GHSA ID', reason: 'notes', severity: 'severity', added: 'added', expires: 'expiry' },

  parse(text) {
    // 和 audit-ci 用同一個 parser，兩邊接受的語法才會一致
    const config = jju.parse(text);
    if (!isObject(config)) throw new Error('最外層要是物件');
    const { allowlist = [] } = config;
    if (!Array.isArray(allowlist)) throw new Error('allowlist 要是陣列');
    return allowlist.map(toException);
  },
};
