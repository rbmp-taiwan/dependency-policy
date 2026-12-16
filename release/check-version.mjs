// 發布前確認 tag 的格式，以及它和 skill 記載的版本一致：node release/check-version.mjs <tag> [SKILL.md 的路徑]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { parse } from 'yaml';

const [tag = '', skill = fileURLToPath(new URL('../skills/dependency-policy/SKILL.md', import.meta.url))] = process.argv.slice(2);

function fail(message) {
  console.error(`[release] ${message}`);
  process.exit(1);
}

// semver.valid 會把「v1.0.0」「1.0.0+build」正規化，所以要和原本的文字相同才算；映像 tag 也不能有 +
if (!tag.startsWith('v') || semver.valid(tag.slice(1)) !== tag.slice(1)) {
  fail(`tag「${tag}」的格式不對，要像 v1.2.3 或 v1.2.3-rc.1`);
}

const frontmatter = /^---\r?\n(.*?)\r?\n---(\r?\n|$)/s.exec(readFileSync(skill, 'utf8'))?.[1];
const version = frontmatter && parse(frontmatter)?.metadata?.version;
if (!version) fail(`tag 是 ${tag}，但 ${skill} 的 frontmatter 沒有 metadata.version`);
if (`v${version}` !== tag) fail(`tag 是 ${tag}，但 ${skill} 記載的是 v${version}。請先改好 metadata.version 再重新打 tag`);

console.log(`[release] tag 與 skill 的版本一致：${tag}`);
