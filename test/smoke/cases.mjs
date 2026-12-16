// 用真實工具執行的 smoke test 案例。只定義在這裡，經 action 與經 gate 映像執行的是同一份（執行方式見 run.mjs）。
// 只放替身測不到的：工具真實的輸出格式，以及 npm 對設定的真實反應。規則的細節由 test/*.test.mjs 涵蓋。
//
// ansi-regex 5.0.0 與 node 22.0.0 是刻意選的，有漏洞才測得到擋下，不要升級。
// 專案檔案在執行時才產生，repo 裡沒有這些 package-lock.json 與 Dockerfile，Dependabot 與 Renovate 就不會看到它們。
import { utcDay, yamlRecords } from '../helpers/records.mjs';

const clean = { name: 'isarray', version: '2.0.5', integrity: 'sha512-xHjhDr3cNBK0BzdUJSPXZntQUx/mwMS5Rw4A7lPJ90XGAO6ISP/ePDNuo0vhqOZU+UD5JoodwCAAoZQd3FeAKw==' };
// 唯一的漏洞是 GHSA-93q8-gq69-wqmw（high，5.0.1 修補），沒有依賴
const vulnerable = { name: 'ansi-regex', version: '5.0.0', integrity: 'sha512-bY6fj56OUQ0hU1KjFNDQuJFezqKdrAyFdIevADiqrWHwSlbmBNMHp5ak2f40Pm8JTFyM2mqxkG6ngkHO11f/lg==' };
// 竄改的 lockfile：記載沒有漏洞的 5.0.1，實際安裝的是上面的 5.0.0。npm ci、npm audit signatures 與 npm audit 都會通過。
// 網址多一個斜線，registry 照樣接受，但不是慣用的格式，所以要和 registry 比對才會發現
const tampered = { ...vulnerable, version: '5.0.1', resolved: 'https://registry.npmjs.org/ansi-regex//-/ansi-regex-5.0.0.tgz' };
const vulnerableId = 'GHSA-93q8-gq69-wqmw';

// tag 只是給人看的，實際用的是 digest
const images = {
  // 只有憑證、時區這類資料套件，沒有會出現漏洞的程式，所以結論不會隨時間改變
  clean: 'gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5',
  vulnerable: 'node:22.0.0-slim@sha256:50c9001eee06b3191944e72d87e3b72fb5380c5a8f70210cb0cbe28b2f708bba',
};

/** 產生 package.json 與 package-lock.json；field 是依賴放在哪個欄位，沒有 dependency 就是零依賴的專案。 */
function npmProject(dependency, { field = 'dependencies', dir = '' } = {}) {
  const manifest = {
    name: 'smoke',
    version: '1.0.0',
    ...(dependency && { [field]: { [dependency.name]: dependency.version } }),
    // 和導入的專案一樣設定下限。runner 預裝的 npm 太舊，被誤用時安裝會失敗
    devEngines: { packageManager: { name: 'npm', version: '>=11.18.0', onFail: 'error' } },
  };
  const { name, version, integrity, resolved = `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` } = dependency ?? {};
  const lockfile = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': manifest,
      ...(dependency && {
        [`node_modules/${name}`]: {
          version,
          resolved,
          integrity,
          ...(field === 'devDependencies' && { dev: true }),
        },
      }),
    },
  };
  return { [`${dir}package.json`]: JSON.stringify(manifest, null, 2), [`${dir}package-lock.json`]: JSON.stringify(lockfile, null, 2) };
}

const npmBlocked = { code: 1, output: ['npm 擋下：漏洞檢查未通過（audit-ci）', vulnerableId] };
const npmPassed = { code: 0, output: ['[gate] npm：通過'] };

const trivyException = (id, purl) => ({ id, statement: 'smoke test', severity: 'high', added: utcDay(0), expired_at: utcDay(2), purls: `[${purl}]` });

/**
 * 案例名稱 → 內容：
 * - entry：gate 的子命令
 * - files：專案裡的檔案，「相對路徑 → 內容」
 * - inputs：要指定的參數，名稱和 action 的 inputs、子命令的參數相同；沒列出的使用預設值
 * - expected.code：結束碼；expected.output：輸出裡一定要有的文字，用來確認擋下或通過的原因正確
 */
export const cases = {
  'npm-clean': {
    entry: 'npm',
    files: npmProject(clean),
    expected: npmPassed,
  },
  'npm-vulnerable': {
    entry: 'npm',
    files: npmProject(vulnerable),
    expected: npmBlocked,
  },
  'npm-tampered-lockfile': {
    entry: 'npm',
    files: npmProject(tampered),
    expected: { code: 1, output: ['npm 擋下：lockfile 的內容和 registry 上的套件不同', 'ansi-regex@5.0.1（node_modules/ansi-regex）'] },
  },
  // 沒有蓋過這個設定時，npm audit 不連線，直接回報沒有漏洞
  'npm-vulnerable-offline': {
    entry: 'npm',
    files: { ...npmProject(vulnerable), '.npmrc': 'offline=true\n' },
    expected: npmBlocked,
  },
  // 沒有蓋過這個設定時，dev 依賴不會被檢查
  'npm-vulnerable-omit-dev': {
    entry: 'npm',
    files: { ...npmProject(vulnerable, { field: 'devDependencies' }), '.npmrc': 'omit=dev\n' },
    expected: npmBlocked,
  },
  // 和 npm-vulnerable 的差別只有例外，另外確認 lockfile-dir 有傳到
  'npm-exception': {
    entry: 'npm',
    files: {
      ...npmProject(vulnerable, { dir: 'app/' }),
      'app/audit-ci.jsonc': JSON.stringify({
        allowlist: [{ [vulnerableId]: { active: true, notes: 'smoke test', severity: 'high', added: utcDay(0), expiry: utcDay(2) } }],
      }),
    },
    inputs: { 'lockfile-dir': 'app' },
    expected: npmPassed,
  },
  // 沒有依賴時 npm audit signatures 會失敗。空的 bypass-file 要原樣傳到，換成預設值就會被下一個案例的過期紀錄擋下
  'npm-no-dependencies': {
    entry: 'npm',
    files: { ...npmProject(), 'gate-bypass.yaml': expiredBypass() },
    inputs: { 'bypass-file': '' },
    expected: npmPassed,
  },
  'npm-expired-bypass': {
    entry: 'npm',
    files: { ...npmProject(), 'gate-bypass.yaml': expiredBypass() },
    expected: { code: 1, output: ['npm 擋下：繞過紀錄', 'gate-bypass.yaml', '已過期'] },
  },
  'container-clean': {
    entry: 'container',
    files: {},
    inputs: { image: images.clean },
    expected: { code: 0, output: ['個 OS 套件（debian 13', '[gate] container：通過'] },
  },
  // OS 與 Node 各有多筆漏洞。例外各放行一筆，確認 ID 與 purl 的比對符合 Trivy 與 Node 官方資料的真實格式，其餘的照樣擋下
  'container-vulnerable': {
    entry: 'container',
    files: {
      '.trivyignore.yaml': `vulnerabilities:\n${yamlRecords(
        trivyException('CVE-2025-31115', 'pkg:deb/debian/liblzma5'),
        trivyException('CVE-2025-23083', 'pkg:generic/node'),
      )}`,
    },
    inputs: { image: images.vulnerable, runtime: 'node' },
    expected: {
      code: 1,
      output: [
        '例外放行 CVE-2025-31115（high）：liblzma5',
        '例外放行 CVE-2025-23083（high）：node 22.0.0',
        'container 擋下：',
        '- CVE-2024-33599（high）：libc6',
        '- CVE-2025-23166（high）：node 22.0.0',
      ],
    },
  },
};

function expiredBypass() {
  return yamlRecords({ source: 'npm-advisories', reason: 'smoke test', owner: 'maintainer', added: utcDay(-3), expires: utcDay(-1) });
}
