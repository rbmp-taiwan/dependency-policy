import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { GateFailure } from './gate-failure.mjs';

// 補上 gate 自己安裝的工具（audit-ci），讓呼叫端不必設定 PATH。放在最後，PATH 上原有的優先。
process.env.PATH = [process.env.PATH, fileURLToPath(new URL('../../node_modules/.bin', import.meta.url))]
  .filter(Boolean)
  .join(delimiter);

/**
 * 執行 PATH 上的外部工具，回傳 { code, stdout, stderr }；被訊號中止時 code 是 null。
 * 輸出預設照原樣轉給使用者，quiet 時只收集。
 */
export function runTool(tool, args, { cwd, quiet = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const collected = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr']) {
      child[stream].setEncoding('utf8');
      child[stream].on('data', (text) => {
        collected[stream] += text;
        if (!quiet) process[stream].write(text);
      });
    }
    child.on('error', (error) => reject(new GateFailure(`無法執行 ${tool}：${error.message}`)));
    child.on('close', (code) => resolve({ code, ...collected }));
  });
}

/** 讀取工具的 --version 輸出；無法執行或結束碼非 0 時擋下。 */
export async function readVersion(tool, { cwd }) {
  const { code, stdout, stderr } = await runTool(tool, ['--version'], { cwd, quiet: true });
  if (code !== 0) throw new GateFailure(`無法取得 ${tool} 的版本：${(stderr || stdout).trim()}`);
  return stdout.trim();
}
