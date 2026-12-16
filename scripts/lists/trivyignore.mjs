import { parseDocument } from 'yaml';
import { runtimes } from '../lib/runtimes.mjs';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// Trivy 會默默略過不認得的欄位。把 purls 打錯就會變成放行所有套件，所以這裡一律擋下
const knownFields = ['id', 'statement', 'severity', 'added', 'expired_at', 'purls'];

/** 拆開 package URL；格式不對時回傳 null。 */
function parsePurl(text) {
  const match = /^pkg:\/*([^/?#@]+)\/([^?#@]+)(?:@([^?#]*))?(?:\?([^#]*))?$/.exec(text);
  if (!match) return null;
  try {
    const [, type, path, version, qualifiers] = match;
    const segments = path.split('/').map(decodeURIComponent);
    if (segments.includes('')) return null;
    return {
      type: type.toLowerCase(),
      path: segments.join('/'),
      version: version && decodeURIComponent(version),
      qualifiers: new URLSearchParams(qualifiers),
    };
  } catch {
    return null;
  }
}

/** 例外的 purl 沒寫版本或參數時，不限制那一項。和 Trivy 對 purls 的比對方式相同。 */
function matches(pattern, target) {
  return pattern.type === target.type
    && pattern.path === target.path
    && (!pattern.version || pattern.version === target.version)
    && [...pattern.qualifiers].every(([key, value]) => target.qualifiers.get(key) === value);
}

function readPurls(purls) {
  if (!Array.isArray(purls) || purls.length === 0) return { problems: ['purls 要是陣列，而且至少有一個；不限定套件就整個拿掉'] };
  const parsed = purls.map((purl) => (typeof purl === 'string' ? parsePurl(purl) : null));
  const problems = purls.filter((_, i) => parsed[i] === null).map((purl) => `purls 裡的「${purl}」不是合法的 purl，格式例如 pkg:deb/debian/apt`);
  const isRuntime = (purl) => purl?.type === 'generic';
  // 名稱打錯的條目不會套用到任何檢查，作者卻會以為已經放行
  problems.push(...purls.filter((_, i) => isRuntime(parsed[i]) && !Object.hasOwn(runtimes, parsed[i].path))
    .map((purl) => `purls 裡的「${purl}」不是支援的 runtime，可以用的是 ${Object.keys(runtimes).map((name) => `pkg:generic/${name}`).join('、')}`));
  const runtimeCount = parsed.filter(isRuntime).length;
  if (runtimeCount > 0 && runtimeCount < parsed.length) problems.push('同一筆不能同時放行 runtime（pkg:generic/…）與 OS 套件，請分成兩筆');
  return { problems, parsed, scope: runtimeCount > 0 ? 'runtime' : 'os' };
}

/** node 是 expired_at 在 YAML 裡的節點；解析後的值都是字串，看不出有沒有加引號。 */
function isPlainDate(node) {
  return node?.type === 'PLAIN' && node.tag === undefined;
}

function toException(record, expiryNode) {
  if (!isObject(record)) return { malformed: '要寫成有各個欄位的物件' };
  const { id, statement, severity, added, expired_at: expires, purls } = record;
  const formatProblems = Object.keys(record)
    .filter((field) => !knownFields.includes(field))
    .map((field) => `不認得的欄位 ${field}，可以用的是 ${knownFields.join('、')}`);
  if (typeof expires === 'string' && !isPlainDate(expiryNode)) {
    formatProblems.push('expired_at 的日期不能加引號或寫成字串，否則 Trivy 讀這份檔案時會整個中止');
  }
  const { problems = [], parsed = null, scope = 'os' } = purls === undefined ? {} : readPurls(purls);
  return { id, reason: statement, severity, added, expires, formatProblems: [...formatProblems, ...problems], scope, purls: parsed };
}

/**
 * .trivyignore.yaml 的 adapter（docs/adr/0001-dependency-policy.md §3）。只讀 vulnerabilities，其他區段不影響 gate。
 * 每筆另外有 scope：'runtime' 是標明 pkg:generic/<runtime> 的條目，'os' 是其他條目。比對用 findException。
 */
export const trivyIgnoreList = {
  fields: { id: 'id', reason: 'statement', severity: 'severity', added: 'added', expires: 'expired_at' },

  parse(text) {
    const document = parseDocument(text);
    if (document.errors.length > 0) throw document.errors[0];
    const content = document.toJS();
    if (!isObject(content)) throw new Error('最外層要是物件，例外寫在 vulnerabilities 底下');
    const records = content.vulnerabilities ?? [];
    if (!Array.isArray(records)) throw new Error('vulnerabilities 要是陣列');
    return records.map((record, i) => toException(record, document.getIn(['vulnerabilities', i, 'expired_at'], true)));
  },
};

/**
 * 找出放行這個漏洞的例外，沒有就回傳 undefined。finding 是 { id, purl }。
 * scope 是 'os' 或 'runtime'，只採用同一種條目，所以 OS 的例外不會放行 runtime，反過來也一樣。
 */
export function findException(exceptions, scope, { id, purl }) {
  const target = typeof purl === 'string' ? parsePurl(purl) : null;
  return exceptions.find((exception) => exception.scope === scope
    && exception.id === id
    && (exception.purls === null || (target !== null && exception.purls.some((pattern) => matches(pattern, target)))));
}
