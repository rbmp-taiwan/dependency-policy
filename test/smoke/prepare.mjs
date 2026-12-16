// 準備一個案例，讓 workflow 用真正的 uses 步驟執行：node test/smoke/prepare.mjs <案例名稱> <目錄>
// 寫入專案檔案、拉取映像，並把案例的 inputs 寫成步驟的 outputs。
import { appendFileSync } from 'node:fs';
import { cases } from './cases.mjs';
import { pullImage, writeProject } from './project.mjs';

const [name, dir] = process.argv.slice(2);
const smokeCase = cases[name];
writeProject(dir, smokeCase);
pullImage(smokeCase);
appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(smokeCase.inputs ?? {}).map(([input, value]) => `${input}=${value}\n`).join(''));
