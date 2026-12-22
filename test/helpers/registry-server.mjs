// npm registry 的替身伺服器，整個測試行程共用一個。runGate 會卡住主執行緒，所以放在 worker 裡執行。
// 網址是 /<fixture 目錄名>/<套件>：回應取自該目錄的 responses.json，每個請求記到 requests.log。
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';

const used = new Map();

const server = createServer((request, response) => {
  const [, fixture = '', path = ''] = /^\/([^/]*)\/(.*)$/.exec(request.url) ?? [];
  if (!/^gate-registry-\w+$/.test(fixture)) {
    response.writeHead(400).end();
    return;
  }
  const dir = join(tmpdir(), fixture);
  appendFileSync(join(dir, 'requests.log'), `${JSON.stringify({ path, authorization: request.headers.authorization })}\n`);
  const responses = JSON.parse(readFileSync(join(dir, 'responses.json'), 'utf8'));
  const count = (i) => used.get(`${fixture}#${i}`) ?? 0;
  const index = responses.findIndex((candidate, i) => candidate.path === path && count(i) < (candidate.times ?? Infinity));
  if (index === -1) {
    // 和 npmjs 對不存在的套件的回應相同
    response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found"}');
    return;
  }
  used.set(`${fixture}#${index}`, count(index) + 1);
  const reply = responses[index];
  if (reply.hang) return;
  if (reply.disconnect) {
    response.writeHead(200, { 'content-length': 1_000_000 });
    response.write('x', () => request.socket.destroy());
    return;
  }
  response.writeHead(reply.status ?? 200, { 'content-type': 'application/vnd.npm.install-v1+json' }).end(reply.body ?? '');
});
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
