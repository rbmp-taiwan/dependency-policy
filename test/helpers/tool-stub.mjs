// 外部工具的替身。由 gate.mjs 產生的啟動檔呼叫：node tool-stub.mjs <替身目錄> <工具名> <參數…>
// 把呼叫記進 calls.jsonl，再依 <工具名>.json 的設定輸出並結束。
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [dir, tool, ...args] = process.argv.slice(2);
const log = join(dir, 'calls.jsonl');
const used = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];

const responses = JSON.parse(readFileSync(join(dir, `${tool}.json`), 'utf8'));
const index = responses.findIndex(({ args: prefix = [], includes = [], times = Infinity }, i) =>
  prefix.every((arg, position) => arg === args[position])
  && includes.every((arg) => args.includes(arg))
  && used.filter((call) => call.tool === tool && call.response === i).length < times);
/** gate 沒有傳入內容時，stdin 是空的裝置；Windows 讀它可能丟出 EOF。 */
function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}
appendFileSync(log, `${JSON.stringify({ tool, args, stdin: readStdin(), cwd: process.cwd(), files: readdirSync('.'), env: process.env, response: index })}\n`);

const response = responses[index];
if (response?.hang) {
  // 和卡住的 Trivy 一樣不理會 SIGTERM。Windows 上被中止的是外層的 .cmd，所以另外看它還在不在
  process.on('SIGTERM', () => {});
  setInterval(() => {
    try {
      process.kill(process.ppid, 0);
    } catch {
      process.exit();
    }
  }, 50);
} else if (response) {
  process.stdout.write(response.stdout ?? '');
  process.stderr.write(response.stderr ?? '');
  process.exitCode = response.code ?? 0;
} else {
  process.stderr.write(`替身 ${tool} 沒有設定這個呼叫：${args.join(' ')}\n`);
  process.exitCode = 127;
}
