import { resolve } from 'node:path';
import { bypassOptions, loadBypasses } from '../lib/bypass.mjs';
import { readSource } from '../lib/data-source.mjs';
import { loadExceptions } from '../lib/exceptions.mjs';
import { GateFailure } from '../lib/gate-failure.mjs';
import { checkTrivyVersion, databaseReader, scanOsPackages } from '../lib/trivy.mjs';
import { findException, trivyIgnoreList } from '../lists/trivyignore.mjs';

const describe = (finding) => `${finding.id}（${finding.severity}）：${finding.package} ${finding.installedVersion}，修補版本 ${finding.fixedVersion}`;

/** 例外由 gate 自己比對，不把清單交給 Trivy：完整的發現才看得到，Trivy 也不會採用沒驗證過的內容。 */
async function checkOsPackages(image, { exceptions, bypasses }) {
  const database = await readSource('trivy-db', bypasses, databaseReader());
  if (!database) return;

  const findings = (await scanOsPackages(image)).map((finding) => ({ ...finding, exception: findException(exceptions, 'os', finding) }));
  for (const finding of findings.filter(({ exception }) => exception)) {
    console.log(`[gate] 例外放行 ${describe(finding)}。到期日 ${finding.exception.expires}`);
  }

  const blocked = findings.filter(({ exception }) => !exception);
  if (blocked.length > 0) {
    throw new GateFailure(`映像 ${image} 的 OS 套件有 ${blocked.length} 筆已有修補的 high／critical 漏洞：\n${blocked.map((finding) => `  - ${describe(finding)}`).join('\n')}`);
  }
}

export const containerEntry = {
  options: {
    image: { type: 'string' },
    trivyignore: { type: 'string', default: '.trivyignore.yaml' },
    ...bypassOptions,
  },
  required: ['image'],

  async run({ image, trivyignore, 'bypass-file': bypassFile }) {
    const exceptions = loadExceptions(resolve(trivyignore), trivyIgnoreList);
    const bypasses = loadBypasses(bypassFile);

    await checkTrivyVersion();
    await checkOsPackages(image, { exceptions, bypasses });
  },
};
