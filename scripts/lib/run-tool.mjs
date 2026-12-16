import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { GateFailure } from './gate-failure.mjs';

// 補上 gate 自己安裝的工具（audit-ci），讓呼叫端不必設定 PATH。放在最後，PATH 上原有的優先。
process.env.PATH = [process.env.PATH, fileURLToPath(new URL('../../node_modules/.bin', import.meta.url))]
  .filter(Boolean)
  .join(delimiter);

/**
 * 執行 PATH 上的外部工具，回傳 { code, stdout, stderr, timedOut }；被訊號中止時 code 是 null。
 * 輸出預設照原樣轉給使用者，quiet 時只收集。env 預設和 gate 相同。
 * 超過 timeoutMs 就強制中止，timedOut 是 true；不填就一直等。input 是從 stdin 傳給工具的內容。
 */
export function runTool(tool, args, { cwd, env, quiet = false, timeoutMs, input }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    // 工具可能沒讀完就結束，成功與否由結束碼判斷
    child.stdin?.on('error', () => {}).end(input);
    const collected = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr']) {
      child[stream].setEncoding('utf8');
      child[stream].on('data', (text) => {
        collected[stream] += text;
        if (!quiet) process[stream].write(text);
      });
    }
    let timedOut = false;
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      // 卡住的工具可能不理會 SIGTERM
      child.kill('SIGKILL');
      // 工具留下的子行程可能還握著輸出，不等它們關閉
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new GateFailure(`無法執行 ${tool}：${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, ...collected, timedOut });
    });
  });
}

/** 讀取工具的 --version 輸出；無法執行或結束碼非 0 時擋下。 */
export async function readVersion(tool, { cwd, env }) {
  const { code, stdout, stderr } = await runTool(tool, ['--version'], { cwd, env, quiet: true });
  if (code !== 0) throw new GateFailure(`無法取得 ${tool} 的版本：${(stderr || stdout).trim()}`);
  return stdout.trim();
}
