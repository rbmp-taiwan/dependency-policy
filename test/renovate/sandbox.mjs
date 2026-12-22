// 在 Renovate 映像內執行：起一個假的 GitHub／GHCR／npm／Docker Hub，再對範例專案跑 Renovate 的 local dry-run。
// 容器沒有網路，這些主機名稱都指到 127.0.0.1，所以結果只取決於下面的假資料，不會因為外部發版而改變。
// 用法：sandbox.mjs <範例專案目錄> <default.json> <輸出檔> [覆寫 renovate.json 的 JSON]
// 輸出檔是 JSON：`config` 是解析完的設定，`branches` 是 Renovate 算出的分支。
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { createInterface } from 'node:readline';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

const days = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const digest = (c) => `sha256:${c.repeat(64)}`;

// 冷卻期是 3 天，所以用 2.9 天與 3.1 天夾住邊界。
const FRESH = days(2.9);
const SETTLED = days(3.1);

const npmPackages = {
  'example-settled': { '1.0.0': days(400), '1.1.0': SETTLED, '1.2.0': FRESH },
  'example-fresh': { '1.0.0': days(400), '1.0.1': FRESH },
  'example-major-a': { '1.0.0': days(400), '2.0.0': SETTLED },
  'example-major-b': { '1.0.0': days(400), '2.0.0': SETTLED },
  'example-vuln-settled': { '1.0.0': days(400), '1.0.1': SETTLED },
  'example-vuln-fresh': { '1.0.0': days(400), '1.0.1': FRESH },
  'example-range': { '1.0.0': days(400), '1.1.0': SETTLED, '1.2.0': FRESH },
  // 範例專案的 lockfile 故意沒有它，就像 workspace 被 hoist 時 Renovate 找不到鎖定版本。
  'example-range-unlocked': { '1.0.0': days(400), '1.0.1': FRESH },
};

// 中央 repo 剛發布的版本：冷卻期若只套到其中一處，三處就會錯開。
const centralTags = { 'v1.0.0': ['1', days(60)], 'v1.1.0': ['2', days(1)], 'v2.0.0': ['3', days(1)], 'v2.1.0-rc.1': ['4', days(1)] };

const images = {
  'rbmp-taiwan/dependency-policy-gate': { 'v1.0.0': digest('1'), 'v1.1.0': digest('2'), 'v2.0.0': digest('3'), 'v2.1.0-rc.1': digest('4') },
  'library/example-base': { 24: digest('b') },
};

function respond(host, req, body) {
  const url = new URL(req.url, `https://${host}`);
  const path = decodeURIComponent(url.pathname);
  if (host === 'api.github.com') {
    if (path === '/repos/rbmp-taiwan/dependency-policy/contents/default.json' && url.searchParams.get('ref') === 'v1.0.0') {
      return { json: { content: readFileSync(process.env.PRESET_FILE).toString('base64') } };
    }
    if (path === '/graphql') {
      const { query, variables } = JSON.parse(body);
      const known = variables.owner === 'rbmp-taiwan' && variables.name === 'dependency-policy';
      const nodes = !known || !query.includes('refs/tags/')
        ? []
        : Object.entries(centralTags).map(([version, [c, releaseTimestamp]]) => ({
            version,
            target: { type: 'Commit', oid: c.repeat(40), releaseTimestamp },
          }));
      return { json: { data: { repository: { isRepoPrivate: false, payload: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } } };
    }
  }
  if (host === 'registry.npmjs.org') {
    const name = path.slice(1);
    const time = npmPackages[name];
    if (time) {
      const versions = Object.keys(time);
      return {
        json: {
          name,
          'dist-tags': { latest: versions.at(-1) },
          time,
          versions: Object.fromEntries(versions.map((v) => [v, { name, version: v }])),
        },
      };
    }
  }
  if (host === 'hub.docker.com' && path === '/v2/repositories/library/example-base/tags') {
    const pushed = days(0.1);
    return { json: { count: 1, next: null, results: [{ id: 1, name: '24', last_updated: pushed, tag_last_pushed: pushed, digest: digest('b'), images: [] }] } };
  }
  if (host === 'ghcr.io' || host === 'index.docker.io') {
    if (path === '/v2/') return { json: {} };
    const match = /^\/v2\/(.+)\/(tags\/list|manifests\/(.+))$/.exec(path);
    const tags = match && images[match[1]];
    if (tags && match[2] === 'tags/list') return { json: { name: match[1], tags: Object.keys(tags) } };
    if (tags?.[match[3]]) {
      return {
        headers: { 'docker-content-digest': tags[match[3]], 'content-type': 'application/vnd.oci.image.index.v1+json' },
        json: { schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [] },
      };
    }
  }
  return null;
}

const CERT = '/tmp/cert.pem';
const KEY = '/tmp/key.pem';
const LOG = '/tmp/renovate.ndjson';

// 分支的完整設定只出現在 trace log，整份超過 200 MB，所以在容器內就挑出需要的兩筆。
const wanted = {
  'Full resolved config and hostRules including presets': 'config',
  branches: 'branches',
};

if (isMainThread) {
  const [consumer, preset, output, override] = process.argv.slice(2);
  const work = '/tmp/consumer';
  const osv = '/tmp/osv';
  cpSync(consumer, work, { recursive: true });
  if (override) writeFileSync(`${work}/renovate.json`, override);

  const hosts = ['api.github.com', 'registry.npmjs.org', 'ghcr.io', 'index.docker.io', 'hub.docker.com'];
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=sandbox',
    '-addext', `subjectAltName=${hosts.map((h) => `DNS:${h}`).join(',')}`, '-keyout', KEY, '-out', CERT,
  ], { stdio: 'ignore' });

  // local 平台讀不到 Dependabot alerts，所以用 OSV 產生安全更新；兩者都套用 `vulnerabilityAlerts`。
  mkdirSync(osv);
  writeFileSync(`${osv}/npm.nedb`, ['example-vuln-settled', 'example-vuln-fresh'].map((name) => JSON.stringify({
    _id: name,
    id: `GHSA-${name}`,
    modified: days(1),
    affected: [{
      package: { name, ecosystem: 'npm', purl: `pkg:npm/${name}` },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.0.1' }] }],
    }],
  })).join('\n') + '\n');

  const server = new Worker(new URL(import.meta.url), { env: { ...process.env, PRESET_FILE: preset } });
  await new Promise((resolve, reject) => server.once('message', resolve).once('error', reject));

  const result = spawnSync('renovate', ['--platform=local'], {
    cwd: work,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    env: {
      ...process.env,
      NODE_EXTRA_CA_CERTS: CERT,
      OSV_OFFLINE_ROOT_DIR: osv,
      OSV_OFFLINE_DISABLE_DOWNLOAD: 'true',
      RENOVATE_OSV_VULNERABILITY_ALERTS: 'true',
      RENOVATE_GITHUB_COM_TOKEN: 'sandbox-not-a-real-token',
      RENOVATE_PRINT_CONFIG: 'true',
      LOG_LEVEL: 'fatal',
      LOG_FILE: LOG,
      LOG_FILE_LEVEL: 'trace',
    },
  });
  process.stderr.write(result.stdout + result.stderr);
  await server.terminate();

  const found = {};
  for await (const line of createInterface({ input: createReadStream(LOG) })) {
    const record = JSON.parse(line);
    const key = wanted[record.msg];
    if (key) found[key] = record[key];
  }
  writeFileSync(output, JSON.stringify(found));
  process.exit(result.status ?? 1);
} else {
  https.createServer({ cert: readFileSync(CERT), key: readFileSync(KEY) }, (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const reply = respond(req.headers.host, req, body);
      if (!reply) process.stderr.write(`沙箱沒有這個回應：${req.method} ${req.headers.host}${req.url}\n`);
      res.writeHead(reply ? 200 : 404, { 'content-type': 'application/json', ...reply?.headers });
      res.end(JSON.stringify(reply?.json ?? { message: 'Not Found' }));
    });
  }).listen(443, '127.0.0.1', () => parentPort.postMessage('ready'));
}
