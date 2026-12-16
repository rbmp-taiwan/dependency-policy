// 經由 gate 映像執行，環境照 Cloud Build 的步驟：專案在 /workspace，HOME 是 /builder/home，掛入 docker.sock，以 root 執行。
// 要先建立映像（gate-image/build.sh）。設定 GATE_IMAGE 可以改測別的映像，例如已經發布的。
import { spawnSync } from 'node:child_process';

const image = process.env.GATE_IMAGE || 'dependency-policy-gate:local';

function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.error) throw result.error;
  return result;
}

function mustRun(...args) {
  const { status, stdout, stderr } = docker(...args);
  if (status !== 0) throw new Error(`docker ${args[0]} 失敗：${stderr}`);
  return stdout.trim();
}

/** 經由 gate 映像執行一個案例，回傳 { code, output }。cwd 是專案目錄。 */
export function runImage({ entry, inputs = {} }, { cwd }) {
  // 專案放在 volume，不直接掛入 cwd：root 寫入的檔案會讓一般使用者刪不掉 cwd
  const container = mustRun(
    'create', '--volume', '/workspace', '--workdir', '/workspace', '--volume', '/builder/home', '--env', 'HOME=/builder/home',
    '--volume', '/var/run/docker.sock:/var/run/docker.sock',
    image, entry, ...Object.entries(inputs).map(([name, value]) => `--${name}=${value}`),
  );
  try {
    // --archive 保留原本的擁有者，所以在 Linux 上檔案不屬於 root，和實際使用時一樣
    mustRun('cp', '--archive', `${cwd}/.`, `${container}:/workspace`);
    const { status, stdout, stderr } = docker('start', '--attach', container);
    return { code: status, output: stdout + stderr };
  } finally {
    mustRun('rm', '--force', '--volumes', container);
  }
}
