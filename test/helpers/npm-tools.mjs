// npm 入口各步驟的替身回應：預設是乾淨的專案，測試再覆寫個別步驟。

/** registry 上的 lodash 4.17.11，取自真實的 npm pack --json。 */
export const lodash = {
  id: 'lodash@4.17.11',
  name: 'lodash',
  version: '4.17.11',
  shasum: 'b39ea6229ef607ecd89e2c8df12536891cac9b8d',
  integrity: 'sha512-cQKh8igo5QUhZ7lg38DYWAxMvjSAKG0A8wGSVimP07SIUEK2UO+arSRKbRZWtelMtN5V0Hkwh5ryOto/SshYIg==',
};

/** lockfile 裡 lodash 的那一筆。 */
export const lockedLodash = {
  version: lodash.version,
  resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.11.tgz',
  integrity: lodash.integrity,
};

export const npmProject = {
  'package.json': { name: 'fixture', version: '1.0.0', dependencies: { lodash: '4.17.11' } },
  'package-lock.json': {
    name: 'fixture',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture', version: '1.0.0', dependencies: { lodash: '4.17.11' } },
      'node_modules/lodash': lockedLodash,
    },
  },
};

export const auditReport = (vulnerabilities = {}) => JSON.stringify({ auditReportVersion: 2, vulnerabilities, metadata: {} });

/** overrides 放在前面，優先採用。 */
export const npm = (...overrides) => [
  ...overrides,
  { args: ['--version'], stdout: '11.18.0\n' },
  { args: ['config', 'get', 'workspace'], stdout: '\n' },
  { args: ['ci'], stdout: 'added 1 package\n' },
  { args: ['pack'], stdout: JSON.stringify([lodash]) },
  { args: ['audit', 'signatures'], stdout: '{"invalid":[],"missing":[]}\n' },
  { args: ['audit', '--json'], stdout: auditReport() },
];

export const auditCi = (...overrides) => [
  ...overrides,
  { args: ['--version'], stdout: '7.1.1\n' },
  { stdout: 'Passed npm security audit.\n' },
];

/** 只留下真正的檢查步驟，略過查版本與設定的呼叫。 */
export const steps = (calls) => calls.filter(({ args }) => !['--version', 'config'].includes(args[0]));
