// Node 官方資料的替身伺服器。runGate 會卡住主執行緒，所以放在 worker 裡執行。
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parentPort, workerData } from 'node:worker_threads';

const { routes, log } = workerData;
const used = new Map();

const server = createServer((request, response) => {
  appendFileSync(log, `${request.url}\n`);
  const reply = (routes[request.url] ?? []).find((candidate) => (used.get(candidate) ?? 0) < (candidate.times ?? Infinity));
  if (!reply) {
    response.writeHead(404).end();
    return;
  }
  used.set(reply, (used.get(reply) ?? 0) + 1);
  if (reply.hang) return;
  if (reply.disconnect) {
    response.writeHead(200, { 'content-length': 1_000_000 });
    response.write('x', () => request.socket.destroy());
    return;
  }
  response.writeHead(reply.status ?? 200).end(reply.body);
});
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
