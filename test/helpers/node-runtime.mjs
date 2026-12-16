// Node runtime 檢查的替身：docker 的回應，以及 Node 官方資料的本機伺服器。
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { utcDay } from './records.mjs';

/** 官方資料的一筆；欄位與內容取自真實的 security-wg，overrides 的值是 undefined 時等於沒有這個欄位。 */
export const advisory = (cve, overrides = {}) => ({
  cve,
  vulnerable: '22.x || 24.x || 26.x',
  patched: '^22.24.0 || ^24.24.0 || ^26.15.0',
  severity: 'high',
  affectedEnvironments: ['all'],
  ref: 'https://nodejs.org/en/blog/vulnerability/',
  overview: 'An issue',
  ...overrides,
});

const oldAdvisory = advisory(['CVE-2016-0001'], { vulnerable: '4.x', patched: '>= 4.1.1' });

/** tar 的一個檔案，格式和 GitHub 產生的相同（ustar）。 */
function tarEntry(name, content, type = '0') {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000644\0', 100);
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('        ', 148);
  header.write(type, 156);
  header.write('ustar\x0000', 257);
  header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

export const tarball = (files) => gzipSync(Buffer.concat([
  tarEntry('pax_global_header', '52 comment=b0f1c4a1c8f5d7e2a9b3c6d4e5f60718293a4b5c\n', 'g'),
  ...Object.entries(files).map(([name, content]) => tarEntry(name, typeof content === 'string' ? content : JSON.stringify(content))),
  Buffer.alloc(1024),
]));

/** security-wg 的 tarball：records 是「編號 → 內容」，其他編號補上只影響 Node 4 的舊資料。 */
export const securityWg = (records = {}, { count = 236, files = {} } = {}) => ({
  body: tarball({
    'security-wg-main/README.md': '# Security WG\n',
    'security-wg-main/vuln/npm/1.json': {},
    'security-wg-main/vuln/core/index.json': {},
    ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`security-wg-main/vuln/core/${i + 1}.json`, records[i + 1] ?? oldAdvisory])),
    ...files,
  }),
});

/** nodejs.org 的版本清單；releases 是 [版本, 是不是安全版]。 */
export const releases = (...list) => ({ body: JSON.stringify(list.map(([version, security]) => ({ version, date: '2026-12-07', lts: false, security }))) });

/** Node 的支援時程；ends 是「major → 停止支援的日期」。 */
export const schedule = (ends) => ({ body: JSON.stringify(Object.fromEntries(Object.entries(ends).map(([major, end]) => [`v${major}`, { start: '2020-01-01', end }]))) });

export const advisoriesPath = '/nodejs/security-wg/tar.gz/refs/heads/main';
const releasesPath = '/dist/index.json';
const schedulePath = '/nodejs/Release/main/schedule.json';

/**
 * 啟動替身伺服器。三種資料各是回應清單，採用第一個還能用的：{ body, status, times, hang, disconnect }。
 * 預設沒有影響支援中版本的漏洞，也沒有任何警告。回傳 { env, requests }，env 要傳給 runGate。
 */
export async function serveNodeData(t, { advisories = [], releases: releaseReplies = [], schedule: scheduleReplies = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-node-data-'));
  const log = join(dir, 'requests.log');
  const worker = new Worker(new URL('./node-data-server.mjs', import.meta.url), {
    workerData: {
      log,
      routes: {
        [advisoriesPath]: [...advisories, securityWg()],
        [releasesPath]: [...releaseReplies, releases(['v24.24.0', false], ['v24.23.0', true])],
        [schedulePath]: [...scheduleReplies, schedule({ 22: utcDay(100), 24: utcDay(500), 26: utcDay(900) })],
      },
    },
  });
  t.after(async () => {
    await worker.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const [port] = await once(worker, 'message');
  return {
    env: { GATE_TEST_NODE_DATA_ORIGIN: `http://127.0.0.1:${port}` },
    requests: (path = advisoriesPath) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line === path) : []),
  };
}

// 找不到執行檔時 Docker 的實際輸出
const notFound = (path) => ({ code: 127, stderr: `docker: Error response from daemon: failed to create task for container: exec: "${path}": executable file not found in $PATH\n` });

/** 官方 node 映像：node 在 PATH 上。 */
export const nodeImage = (version) => [{ args: ['run'], includes: ['node'], stdout: `${version}\n` }];

/** distroless：沒有 shell，node 也不在 PATH 上。 */
export const distrolessImage = (version) => [
  { args: ['run'], includes: ['node'], ...notFound('node') },
  { args: ['run'], includes: ['/nodejs/bin/node'], stdout: `${version}\n` },
];

export const imageWithoutNode = [{ args: ['run'], ...notFound('node') }];
