// npm registry 的替身：worker 裡的伺服器（registry-server.mjs）加上每次執行各自的回應與請求紀錄。
// runGate 預設就用它，gate 的 npm 設定也指到暫存目錄，開發者自己的 .npmrc 與快取不會影響測試。
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';

const worker = new Worker(new URL('./registry-server.mjs', import.meta.url));
const [port] = await once(worker, 'message');
// 測試結束時不必等它
worker.unref();

/**
 * 建立一份 registry，回傳 { url, requests }。url 以 / 結尾，可以直接當成 npm 的 registry 設定。
 * responses 是 { path, status, body, times, hang, disconnect }，採用第一個 path 相符而且還能用的；都不符時回 404。
 * path 是套件名稱在網址裡的樣子，例如 lodash、@scope%2fname。requests() 依序回傳收到的 { path, authorization }。
 */
export function serveRegistry(t, responses) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-registry-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses));
  const log = join(dir, 'requests.log');
  return {
    url: `http://127.0.0.1:${port}/${basename(dir)}/`,
    requests: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []),
  };
}
