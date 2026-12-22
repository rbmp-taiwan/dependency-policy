// lockfile 和 registry 上已驗簽的內容要一致（docs/adr/0002-dependency-policy-npm.md §1）。
// npm audit signatures 只驗證 registry 上「名稱@版本」的簽章，不看 lockfile 的 resolved 與 integrity，所以由 gate 比對。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProject, runGate } from './helpers/gate.mjs';
import { auditCi, lockedLodash, lodash, lodashDist, npm, npmProject, packument, registry } from './helpers/npm-tools.mjs';
import { bypassRecord, yamlRecords } from './helpers/records.mjs';

// 真實的 ansi-regex，用來假造 lodash 的內容
const otherIntegrity = 'sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==';
const otherSha1 = 'sha1-CCyyyJyf6GWaMRpTvWpNxTAdswQ=';
const bypassed = yamlRecords(bypassRecord('npm-signatures'));

/**
 * packages 是 lockfile 的內容，專案自己的那一筆取自 manifest；files 是其他檔案，例如安裝好的 package.json。
 * published 是 registry 替身上 lodash 以外的套件。
 */
function run(t, packages, { responses = [], published = [], manifest = {}, files = {}, bypass = bypassed, lockfile = {} } = {}) {
  const root = { ...npmProject['package.json'], ...manifest };
  const result = runGate(t, {
    args: ['npm'],
    cwd: createProject(t, {
      'package.json': root,
      'package-lock.json': { name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': root, ...packages }, ...lockfile },
      'gate-bypass.yaml': bypass,
      ...files,
    }),
    tools: { npm: npm(...responses), 'audit-ci': auditCi() },
    registry: registry(...published),
  });
  return {
    ...result,
    installed: result.calls.some(({ args }) => args[0] === 'ci'),
    packs: result.calls.filter(({ args }) => args[0] === 'pack'),
    queried: result.registryRequests.map(({ path }) => decodeURIComponent(path)),
  };
}

function assertPassed(result) {
  assert.equal(result.code, 0, result.output);
}

/** 擋下並指出套件。每個案例都有有效的繞過紀錄，所以也確認了不能繞過。 */
function assertBlocked(result, ...patterns) {
  assert.equal(result.code, 1, result.output);
  for (const pattern of patterns) assert.match(result.output.slice(result.output.indexOf('擋下：')), pattern);
  assert.doesNotMatch(result.output, /TypeError|Cannot read/);
}

test('lockfile 的 integrity 和 registry 不同時擋下，指出套件，而且不能繞過', (t) => {
  const result = run(t, { 'node_modules/lodash': { ...lockedLodash, integrity: otherIntegrity } });

  assertBlocked(result, /lodash@4\.17\.11/, /node_modules\/lodash/, /integrity/);
});

/** 只看 lockfile 就能發現：還沒安裝就擋下。 */
function assertRejected(result, ...patterns) {
  assertBlocked(result, ...patterns);
  assert.equal(result.installed, false, '不應該開始安裝');
}

const sha1 = `sha1-${Buffer.from(lodash.shasum, 'hex').toString('base64')}`;

test('只有 sha1，或同時有 sha1 與 sha512 時也能比對', (t) => {
  for (const integrity of [sha1, `${sha1} ${lodash.integrity}`]) {
    assertPassed(run(t, { 'node_modules/lodash': { ...lockedLodash, integrity } }));
  }
  // npm 只採用最強的一種，其中一個正確不代表內容正確
  for (const integrity of [otherSha1, `${sha1} ${otherIntegrity}`, `${lodash.integrity} ${otherIntegrity}`]) {
    assertBlocked(run(t, { 'node_modules/lodash': { ...lockedLodash, integrity } }), /lodash@4\.17\.11/);
  }
});

test('繞過簽章驗證時，內容不同仍然擋下', (t) => {
  const outage = { args: ['audit', 'signatures'], stdout: '{"error":{"summary":"fetch failed","detail":"connect ECONNREFUSED"}}', code: 1 };

  assertPassed(run(t, { 'node_modules/lodash': lockedLodash }, { responses: [outage] }));
  assertBlocked(run(t, { 'node_modules/lodash': { ...lockedLodash, integrity: otherIntegrity } }, { responses: [outage] }), /lodash@4\.17\.11/);
});

const npmjs = 'https://registry.npmjs.org';
for (const [name, entry, pattern] of [
  ['resolved 是同一個套件的其他版本', { resolved: `${npmjs}/lodash/-/lodash-4.17.10.tgz` }, /lodash@4\.17\.10/],
  ['resolved 是別的套件', { resolved: `${npmjs}/ansi-regex/-/ansi-regex-5.0.1.tgz` }, /ansi-regex@5\.0\.1/],
  ['resolved 是同名但有 scope 的套件', { resolved: `${npmjs}/@evil/lodash/-/lodash-4.17.11.tgz` }, /@evil\/lodash@4\.17\.11/],
  ['來源是 git', { resolved: 'git+ssh://git@github.com/lodash/lodash.git#0123456789012345678901234567890123456789', integrity: undefined }, /不是 registry/],
  ['沒有 integrity', { integrity: undefined }, /沒有 integrity/],
  ['沒有 integrity 也沒有 resolved', { integrity: undefined, resolved: undefined }, /沒有 integrity/],
  ['標示為附帶的套件卻有 resolved', { integrity: undefined, inBundle: true }, /沒有 integrity/],
  ['integrity 是不支援的演算法', { integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=' }, /integrity/],
  ['integrity 有一部分看不懂', { integrity: `${lodash.integrity} md5-x` }, /integrity/],
  ['integrity 是空字串', { integrity: '' }, /integrity/],
  ['沒有版本', { version: undefined }, /version/],
  ['版本是另一種寫法的來源', { version: 'file:evil.tgz' }, /version/],
  ['名稱像參數', { name: '../evil' }, /名稱/],
  ['link 指向另一個安裝好的套件', { link: true, resolved: 'node_modules/evil' }, /node_modules\/evil/],
  ['檔案指向另一個安裝好的套件', { resolved: 'file:node_modules/evil' }, /node_modules\/evil/],
]) {
  test(`lockfile ${name}時，安裝前就擋下`, (t) => {
    assertRejected(run(t, { 'node_modules/lodash': { ...lockedLodash, ...entry } }), /node_modules\/lodash/, pattern);
  });
}

test('一次列出所有有問題的套件', (t) => {
  assertRejected(run(t, {
    'node_modules/lodash': { ...lockedLodash, integrity: undefined },
    'node_modules/a/node_modules/b': { version: '1.0.0' },
  }), /lodash@4\.17\.11/, /b@1\.0\.0（node_modules\/a\/node_modules\/b）/);
});

test('不在 node_modules 裡的項目有安裝來源時擋下', (t) => {
  assertRejected(run(t, { 'packages/a': lockedLodash }), /packages\/a/);
});

for (const [name, lockfile] of [
  ['是舊格式', { lockfileVersion: 1, packages: undefined, dependencies: { lodash: lockedLodash } }],
  ['沒有 packages', { packages: undefined }],
  ['裡的項目不是物件', { packages: { 'node_modules/lodash': null } }],
]) {
  test(`lockfile ${name}時擋下，並說明怎麼更新`, (t) => {
    assertRejected(run(t, {}, { lockfile }), /package-lock\.json/, /npm install/);
  });
}

test('lockfile 不是 JSON 時擋下', (t) => {
  assertRejected(run(t, {}, { files: { 'package-lock.json': '<<<<<<< HEAD\n' } }), /package-lock\.json/);
});

test('另有 npm-shrinkwrap.json 時擋下，npm 會改用它', (t) => {
  assertRejected(run(t, { 'node_modules/lodash': lockedLodash }, { files: { 'npm-shrinkwrap.json': '{}' } }), /npm-shrinkwrap\.json/);
});

for (const [name, resolved] of [
  ['沒有 resolved（omit-lockfile-registry-resolved）', undefined],
  ['其他 registry 的網址格式', 'https://npm.pkg.github.com/download/lodash/4.17.11/0123abc'],
  ['有路徑前綴的鏡像', 'https://registry.example.com/api/npm/npm/lodash/-/lodash-4.17.11.tgz'],
]) {
  test(`${name}時照常比對 integrity`, (t) => {
    assertPassed(run(t, { 'node_modules/lodash': { ...lockedLodash, resolved } }));
    assertBlocked(run(t, { 'node_modules/lodash': { ...lockedLodash, resolved, integrity: otherIntegrity } }), /lodash@4\.17\.11/);
  });
}

/** registry 上的其他套件，內容和 lodash 相同。 */
function published(...ids) {
  const versions = Map.groupBy(ids, (id) => id.slice(0, id.lastIndexOf('@')));
  return [...versions].map(([name, list]) => packument(name, Object.fromEntries(list.map((id) => [id.slice(name.length + 1), lodashDist]))));
}
const locked = (overrides) => ({ integrity: lodash.integrity, ...overrides });

test('有 scope 的套件，網址的寫法不影響結果', (t) => {
  for (const path of ['@babel/core/-/core-7.0.0.tgz', '@babel%2fcore/-/core-7.0.0.tgz', '@babel/core/-/@babel/core-7.0.0.tgz']) {
    assertPassed(run(t, { 'node_modules/@babel/core': locked({ version: '7.0.0', resolved: `${npmjs}/${path}` }) }, {
      published: published('@babel/core@7.0.0'), manifest: { dependencies: { '@babel/core': '^7.0.0' } },
    }));
  }
});

test('同一個「名稱@版本」只查一次，同名的不同版本各自比對', (t) => {
  const packages = (integrity) => ({
    'node_modules/a': locked({ version: '1.0.0' }),
    'node_modules/b': locked({ version: '1.0.0' }),
    'node_modules/b/node_modules/a': locked({ version: '2.0.0', integrity }),
    'node_modules/c/node_modules/a': locked({ version: '2.0.0', integrity }),
    'node_modules/c': locked({ version: '1.0.0' }),
  });
  const options = { manifest: { dependencies: { a: '1', b: '1', c: '1' } }, published: published('a@1.0.0', 'a@2.0.0', 'b@1.0.0', 'c@1.0.0') };

  const result = run(t, packages(lodash.integrity), options);
  assertPassed(result);
  assert.deepEqual(result.queried.filter((name) => name !== 'a').sort(), ['b', 'c']);
  assert.ok(result.queried.filter((name) => name === 'a').length <= 2, result.queried.join());
  assert.deepEqual(result.packs, []);

  assertBlocked(run(t, packages(otherIntegrity), options), /a@2\.0\.0（node_modules\/b\/node_modules\/a）/);
});

test('上千個套件同時查詢，每個都查到', (t) => {
  const ids = Array.from({ length: 60 }, (_, i) => `p${i}`);
  const result = run(t, Object.fromEntries(ids.map((name) => [`node_modules/${name}`, locked({ version: '1.0.0' })])), {
    manifest: { dependencies: {} }, published: published(...ids.map((name) => `${name}@1.0.0`)),
  });

  assertPassed(result);
  assert.deepEqual(new Set(result.queried), new Set(ids));
  assert.deepEqual(result.packs, []);
});

test('附帶在其他套件裡的內容不另外查詢；有 yarn.lock 時擋下，npm 會從那裡找來源', (t) => {
  const packages = { 'node_modules/lodash': lockedLodash, 'node_modules/lodash/node_modules/inner': { version: '1.0.0', inBundle: true } };
  const result = run(t, packages);

  assertPassed(result);
  assert.deepEqual(result.queried, ['lodash']);
  assertRejected(run(t, packages, { files: { 'yarn.lock': '' } }), /inner@1\.0\.0.*yarn\.lock/);
});

test('workspace 的 link 不比對，裡面的依賴照樣比對', (t) => {
  const packages = (integrity) => ({
    'node_modules/a': { resolved: 'packages/a', link: true },
    'packages/a': { version: '1.0.0', dependencies: { lodash: '^4.0.0' } },
    'packages/a/node_modules/lodash': { ...lockedLodash, integrity },
  });
  const options = { manifest: { dependencies: {}, workspaces: ['packages/*'] } };

  assertPassed(run(t, packages(lodash.integrity), options));
  assertBlocked(run(t, packages(otherIntegrity), options), /packages\/a\/node_modules\/lodash/);
});

// 別名：安裝的是 name，程式用資料夾的名稱引用
const fork = locked({ name: '@forks/lodash', version: '4.17.11' });
const forkPublished = { published: published('@forks/lodash@4.17.11', 'a@1.0.0') };
const a = locked({ version: '1.0.0', dependencies: { lodash: 'npm:@forks/lodash@^4' } });

for (const [name, packages, options] of [
  ['專案自己', { 'node_modules/lodash': fork }, { manifest: { dependencies: { lodash: 'npm:@forks/lodash@^4' } } }],
  ['專案的 devDependencies', { 'node_modules/lodash': fork }, { manifest: { dependencies: {}, devDependencies: { lodash: 'npm:@forks/lodash' } } }],
  ['安裝好的套件', { 'node_modules/a': a, 'node_modules/a/node_modules/lodash': fork }, {
    manifest: { dependencies: { a: '1' } }, files: { 'node_modules/a/package.json': { dependencies: { lodash: 'npm:@forks/lodash@^4' } } },
  }],
  ['overrides', { 'node_modules/a': a, 'node_modules/lodash': fork }, {
    manifest: { dependencies: { a: '1' }, overrides: { a: { 'lodash@^4': 'npm:@forks/lodash@4' } } }, files: { 'node_modules/a/package.json': { dependencies: { lodash: '^4' } } },
  }],
  ['overrides 引用專案的指定', { 'node_modules/a/node_modules/lodash': fork }, {
    manifest: { dependencies: { lodash: 'npm:@forks/lodash@4' }, overrides: { lodash: { '.': '$lodash' } } },
  }],
]) {
  test(`由${name}指定的別名，比對實際安裝的套件`, (t) => {
    const result = run(t, packages, { ...forkPublished, ...options });

    assertPassed(result);
    assert.ok(result.queried.includes('@forks/lodash'), result.queried.join());
  });
}

test('lockfile 把套件換成沒有人指定的別名時擋下，即使內容和 registry 一致', (t) => {
  assertBlocked(run(t, { 'node_modules/lodash': fork }, forkPublished), /@forks\/lodash@4\.17\.11（node_modules\/lodash）/);
  // lockfile 裡記載的指定也可能是假的，以安裝好的 package.json 為準
  assertBlocked(run(t, { 'node_modules/a': a, 'node_modules/a/node_modules/lodash': fork }, {
    ...forkPublished, manifest: { dependencies: { a: '1' } }, files: { 'node_modules/a/package.json': { dependencies: { lodash: '^4' } } },
  }), /@forks\/lodash@4\.17\.11/);
});

test('repo 裡的檔案要有人指定才採用，並在 log 註明沒有比對', (t) => {
  const packages = { 'node_modules/lodash': { version: '4.17.11', resolved: 'file:vendor/lodash.tgz', integrity: otherIntegrity } };
  const result = run(t, packages, { manifest: { dependencies: { lodash: 'file:vendor/lodash.tgz' } } });

  assertPassed(result);
  assert.match(result.output, /沒有和 registry 比對.*lodash@4\.17\.11/);
  assertBlocked(run(t, packages), /lodash@4\.17\.11.*file:vendor\/lodash\.tgz/);
});

test('安裝時不接受 git 與 registry 以外的網址，不依賴專案的 .npmrc；失敗時列出可能的套件', (t) => {
  const foreign = { ...lockedLodash, resolved: 'https://evil.example/lodash/-/lodash-4.17.11.tgz' };
  // 取自真實的 npm 11.21.3，沒有指出是哪個套件
  const refused = { args: ['ci'], includes: ['--allow-git=none', '--allow-remote=none', '--install-strategy=hoisted'], stderr: 'npm error code EALLOWREMOTE\nnpm error Fetching packages of type "remote" have been disabled\n', code: 1 };

  assertBlocked(run(t, { 'node_modules/lodash': foreign }, { responses: [refused] }), /安裝失敗/, /lodash@4\.17\.11.*evil\.example/);
});

test('比對前列出套件數，以及其中幾個沒有安裝在這個平台', (t) => {
  const packages = {
    'node_modules/lodash': lockedLodash,
    // 其他平台的選用套件，npm ci 不會安裝
    'node_modules/@esbuild/win32-x64': locked({ version: '0.20.0', optional: true, os: ['win32'], cpu: ['x64'] }),
  };
  const options = {
    manifest: { dependencies: { lodash: '4.17.11' }, optionalDependencies: { '@esbuild/win32-x64': '0.20.0' } },
    published: published('@esbuild/win32-x64@0.20.0'),
  };
  const installedFiles = (...folders) => Object.fromEntries(folders.map((folder) => [`node_modules/${folder}/package.json`, { name: folder, version: '1.0.0' }]));

  const missing = run(t, packages, { ...options, files: installedFiles('lodash') });
  assertPassed(missing);
  assert.match(missing.output, /\[gate\] 和 registry 比對 2 個套件，其中 1 個沒有安裝在這個平台\n/);

  const all = run(t, packages, { ...options, files: installedFiles('lodash', '@esbuild/win32-x64') });
  assertPassed(all);
  assert.match(all.output, /\[gate\] 和 registry 比對 2 個套件，其中 0 個沒有安裝在這個平台\n/);
});
