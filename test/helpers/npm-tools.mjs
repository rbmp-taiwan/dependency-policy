// npm 入口各步驟的替身回應：預設是乾淨的專案，測試再覆寫個別步驟。

export const npmProject = {
  'package.json': { name: 'fixture', version: '1.0.0', dependencies: { lodash: '4.17.11' } },
  'package-lock.json': {
    name: 'fixture',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture', version: '1.0.0', dependencies: { lodash: '4.17.11' } },
      'node_modules/lodash': { version: '4.17.11' },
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
