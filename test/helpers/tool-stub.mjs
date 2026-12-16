// 外部工具的替身。由 gate.mjs 產生的啟動檔呼叫：node tool-stub.mjs <替身目錄> <工具名> <參數…>
// 把呼叫記進 calls.jsonl，再依 <工具名>.json 的設定輸出並結束。
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, tool, ...args] = process.argv.slice(2);
appendFileSync(join(dir, 'calls.jsonl'), `${JSON.stringify({ tool, args, cwd: process.cwd() })}\n`);

const responses = JSON.parse(readFileSync(join(dir, `${tool}.json`), 'utf8'));
const response = responses.find(({ args: prefix = [] }) => prefix.every((arg, i) => arg === args[i]));
if (response) {
  process.stdout.write(response.stdout ?? '');
  process.stderr.write(response.stderr ?? '');
  process.exitCode = response.code ?? 0;
} else {
  process.stderr.write(`替身 ${tool} 沒有設定這個呼叫：${args.join(' ')}\n`);
  process.exitCode = 127;
}
