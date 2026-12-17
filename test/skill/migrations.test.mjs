// 遷移說明：skill 的 major 升級時，一定要有對應的條目，維護者重跑才知道要改什麼。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { readSkillFile } from '../helpers/skill.mjs';

test('v2 起到目前版本的每個 major 各有一個條目，由新到舊，而且都有步驟', () => {
  const { version } = parse(/^---\r?\n(.*?)\r?\n---/s.exec(readSkillFile('SKILL.md'))[1]).metadata;
  const current = Number(version.split('.')[0]);
  const expected = Array.from({ length: Math.max(current - 1, 0) }, (_, index) => `v${current - index}`);

  const entries = readSkillFile('references/migrations.md').split(/^## (?=v\d)/m).slice(1);
  assert.deepEqual(entries.map((entry) => entry.split(/\r?\n/)[0]), expected);
  for (const entry of entries) assert.match(entry, /^### 步驟\r?\n\s*1\. /m);
});
