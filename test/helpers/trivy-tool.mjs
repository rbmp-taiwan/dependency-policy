// Trivy 的替身回應。輸出的結構取自真實的 Trivy 0.77.0，只留下 gate 會用到的欄位。

const purl = (name) => `pkg:deb/debian/${encodeURIComponent(name)}@2.6.1?arch=amd64&distro=debian-12.0`;

export const vulnerability = (id, name, overrides = {}) => ({
  VulnerabilityID: id,
  PkgName: name,
  PkgIdentifier: { PURL: purl(name) },
  InstalledVersion: '2.6.1',
  FixedVersion: '2.6.2',
  Status: 'fixed',
  Severity: 'HIGH',
  ...overrides,
});

/** 掃描報告。沒有漏洞時 Trivy 不會輸出 Vulnerabilities 這個 key。 */
export const report = (vulnerabilities = [], { os = { Family: 'debian', Name: '12.0' }, packages = ['apt', 'libstdc++6'] } = {}) => JSON.stringify({
  SchemaVersion: 2,
  ArtifactName: 'app:latest',
  Metadata: { OS: os },
  Results: os && [{
    Target: 'app:latest (debian 12.0)',
    Class: 'os-pkgs',
    Type: 'debian',
    ...(packages.length > 0 ? { Packages: packages.map((name) => ({ Name: name, Identifier: { PURL: purl(name) } })) } : {}),
    ...(vulnerabilities.length > 0 ? { Vulnerabilities: vulnerabilities } : {}),
  }],
});

const isDownload = { args: ['image'], includes: ['--download-db-only'] };

/** 掃描到這些漏洞的回應；真實的 Trivy 有漏洞時以 --exit-code 指定的 10 結束。 */
export const scanned = (...vulnerabilities) => ({ args: ['image'], stdout: report(vulnerabilities), code: vulnerabilities.length > 0 ? 10 : 0 });

/** 預設是乾淨的映像；download、scan、version 放各步驟的覆寫，優先採用。 */
export const trivy = ({ download = [], scan = [], version = [] } = {}) => [
  ...version.map((response) => ({ args: ['--version'], ...response })),
  { args: ['--version'], stdout: 'Version: 0.77.0\nVulnerability DB:\n  Version: 2\n' },
  ...download.map((response) => ({ ...isDownload, ...response })),
  isDownload,
  ...scan,
  scanned(),
];

/** 下載 DB 與掃描映像的呼叫。 */
export const downloads = ({ calls }) => calls.filter(({ args }) => args.includes('--download-db-only'));
export const scans = ({ calls }) => calls.filter(({ args }) => args[0] === 'image' && !args.includes('--download-db-only'));
