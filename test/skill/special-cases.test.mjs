// 導入 skill 的多個 remote 與沒有範本的生態系：檢查它們依賴的 ADR 與 preset 沒有走樣。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { readSkillFile, render, skillFiles } from '../helpers/skill.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const readRepoFile = (path) => readFileSync(join(root, path), 'utf8');
const codeBlocks = (path, language) => [...readSkillFile(path).matchAll(new RegExp(`^\`\`\`${language}\\n(.*?)^\`\`\`$`, 'gms'))].map(([, code]) => code);

test('指向中央 repo 的連結，檔案都存在', () => {
  const links = skillFiles.filter((path) => path.endsWith('.md')).flatMap((path) =>
    [...readSkillFile(path).matchAll(/https:\/\/(?:github\.com\/rbmp-taiwan\/dependency-policy\/blob|raw\.githubusercontent\.com\/rbmp-taiwan\/dependency-policy)\/__VERSION__\/([\w./-]+)/g)].map(([, file]) => ({ path, file })));
  assert.ok(links.some(({ path }) => path === 'references/no-template.md'));
  assert.deepEqual(links.filter(({ file }) => !existsSync(join(root, file))), []);
});

describe('沒有範本的生態系', () => {
  // skill 不複製這份清單，而是在執行時讀 ADR
  test('ADR 0001 §12 有可以逐項討論的清單，每項都指到存在的節', () => {
    const adr = readRepoFile('docs/adr/0001-dependency-policy.md');
    const [, section] = /^### 12\. 生態系\n(.*?)^#{2,3} /ms.exec(adr);
    const [, list] = /要回答：\n\n((?:- .*\n)+)/.exec(section);
    const sections = [...adr.matchAll(/^### (\d+)\. /gm)].map(([, number]) => number);
    for (const item of list.trimEnd().split('\n')) {
      const [, number] = /第 (\d+) 節/.exec(item) ?? [];
      assert.ok(sections.includes(number), item);
    }
  });

  test('Renovate 冷卻期的範例和 preset 的 npm 規則一致', () => {
    const [example] = codeBlocks('references/no-template.md', 'json').map((code) => JSON.parse(render(code)));
    const npm = JSON.parse(readRepoFile('default.json')).packageRules.find(({ matchDatasources, minimumReleaseAge }) => matchDatasources?.includes('npm') && minimumReleaseAge);
    assert.deepEqual({ ...example, matchDatasources: npm.matchDatasources, description: npm.description }, npm);
  });
});

test('多個 remote：只在指定的 repo 執行 job 的條件可以解析', () => {
  const [condition] = codeBlocks('references/multi-remote.md', 'yaml').map((code) => parse(render(code)));
  assert.equal(condition.if, "github.repository == 'example'");
});
