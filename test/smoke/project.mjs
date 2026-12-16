import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 把案例的專案檔案寫進 dir。 */
export function writeProject(dir, { files }) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

/** gate 只檢查 Docker daemon 上已有的映像，所以先拉下來。 */
export function pullImage({ inputs }) {
  if (!inputs?.image) return;
  const { status, error } = spawnSync('docker', ['pull', '--quiet', inputs.image], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (error) throw error;
  if (status !== 0) throw new Error(`無法拉取映像 ${inputs.image}`);
}
