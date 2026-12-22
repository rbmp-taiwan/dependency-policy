// 導入 skill 的範本：測試照 skill 的說明代入與組合，再檢查結果。
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const skillDir = fileURLToPath(new URL('../../skills/dependency-policy/', import.meta.url));

/** skill 裡的所有檔案，相對於 skill 目錄，一律用 / 分隔。 */
export const skillFiles = readdirSync(skillDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(skillDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .sort();

export const readSkillFile = (path) => readFileSync(join(skillDir, path), 'utf8');

/** 代入值的佔位符，例如 __VERSION__。GitHub Actions 的 ${{ }} 不算。 */
export const placeholders = (text) => [...new Set(text.match(/__[A-Z][A-Z_]*[A-Z]__/g) ?? [])];

const samples = {
  __SHA__: 'ab'.repeat(20),
  __TAG__: 'v1.0.0',
  __LOCKFILE_DIR__: '.',
  // YAML 裡沒有引號就無法解析的寫法
  __NODE_VERSION__: '>=24.20.0 <25',
  __VERIFY_COMMAND__: 'npm test',
};

/** 每個佔位符換成範例值。 */
export const render = (text) => placeholders(text).reduce((result, name) => result.replaceAll(name, samples[name] ?? 'example'), text);

const stepsMarker = /^( *)# __(PR_STEPS|DEPLOY_STEPS|CLOUD_BUILD_STEPS|RESCAN_JOBS)__.*$/m;
const imageJobMarker = /^( *)# __IMAGE_RESCAN_JOB__.*$/m;

/** 這個外殼可以接的步驟範本，每個生態系一份；沒有標記時回傳 null。 */
export function stepsFor(shell) {
  const [, , kind] = stepsMarker.exec(readSkillFile(shell)) ?? [];
  if (kind === undefined) return null;
  const file = `${kind.toLowerCase().replaceAll('_', '-')}.yml`;
  return skillFiles.filter((path) => path.startsWith('templates/') && !path.startsWith('templates/common/') && path.endsWith(`/${file}`));
}

/** 把 file 接在 text 的 marker 那一行：取代那一行，並對齊縮排。file 是 null 時只刪除那一行。 */
function insertAt(text, marker, file) {
  const [, indent] = marker.exec(text);
  const lines = file === null ? [] : readSkillFile(file).trimEnd().split('\n').map((line) => (line === '' ? '' : indent + line));
  return text.replace(file === null ? new RegExp(`${marker.source}\\n?`, 'm') : marker, () => lines.join('\n'));
}

/** 把步驟接在外殼的標記上。還沒有代入值。 */
export const composeSteps = (shell, steps) => insertAt(readSkillFile(shell), stepsMarker, steps);

/** 每週重掃的 workflow：生態系的 lockfile 重掃 job，容器專案再加上映像重掃的 job。還沒有代入值。 */
export const composeRescan = (steps, { image }) => insertAt(composeSteps('templates/common/rescan.yml', steps), imageJobMarker, image ? 'templates/common/rescan-image-job.yml' : null);

/**
 * 把 workflow 外殼和每個生態系的步驟組合成完整的 workflow，回傳 [{ name, text }]。
 * 新的生態系或管道只要放進 templates/ 就會出現在這裡。
 */
export function composedWorkflows() {
  return skillFiles
    .filter((path) => /^templates\/common\/.*\.ya?ml$/.test(path) && /^jobs:/m.test(readSkillFile(path)))
    .flatMap((path) => {
      const steps = stepsFor(path);
      if (steps === null) return [{ name: path, text: render(readSkillFile(path)) }];
      if (imageJobMarker.test(readSkillFile(path))) {
        return steps.flatMap((file) => [false, true].map((image) => ({ name: `${path} + ${file}${image ? ' + 映像重掃' : ''}`, text: render(composeRescan(file, { image })) })));
      }
      return steps.map((file) => ({ name: `${path} + ${file}`, text: render(composeSteps(path, file)) }));
    });
}

/** 參考檔裡某種語言的所有程式碼區塊。 */
export const codeBlocks = (path, language) => [...readSkillFile(path).matchAll(new RegExp(`^\`\`\`${language}\\n(.*?)^\`\`\`$`, 'gms'))].map(([, code]) => code);
