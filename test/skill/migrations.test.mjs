// 遷移說明：skill 的 major 升級時，一定要有對應的條目，維護者重跑才知道要改什麼。
//
// 新增條目時，發布前就要在 references/migrations.md 寫好，格式是：
//
//   ## v<major>
//
//   <一句話：為什麼要有這個 major。>
//
//   ### 步驟
//
//   1. **<檔案或元件>**：適用 <哪些專案>。<從什麼改成什麼>。
//   2. **手動清單，合併<之前或之後>**：<repo 以外要做的事>。負責人：<角色>。
//
// 每個步驟都要能從專案現況看出做過了沒有。範本要改的地方同時改範本，條目只寫舊專案和新範本比對時看不出來、
// 或有先後順序的事，例如刪除舊檔案、改名、搬動例外清單的欄位。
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
