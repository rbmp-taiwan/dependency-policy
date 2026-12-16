/**
 * 所有外部資料源的名稱（docs/adr/0001-dependency-policy.md §4），也是 gate-bypass.yaml 的 source 可以填的值。
 * readSource 與繞過紀錄的驗證都用這一份。
 */
export const sources = {
  npmAdvisories: 'npm-advisories',
  npmSignatures: 'npm-signatures',
  trivyDb: 'trivy-db',
  nodeSecurityWg: 'node-security-wg',
};
