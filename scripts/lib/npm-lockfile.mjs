// 讀取 package-lock.json，並確認它實際會安裝的內容（docs/adr/0002-dependency-policy-npm.md §1）。
// npm ci 依 lockfile 的 resolved 下載、依 integrity 確認內容，不管它們和「名稱@版本」是否相符；npm audit signatures 也不看這兩個欄位。
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import semver from 'semver';
import { GateFailure } from './gate-failure.mjs';
import { isObject } from './is-object.mjs';

// 名稱與版本會變成 npm 的參數，所以只接受 registry 可能有的寫法
const isPackageName = (text) => typeof text === 'string' && /^(@[\w~!*'()-][\w.~!*'()-]*\/)?[\w~!*'()-][\w.~!*'()-]*$/.test(text);
const isVersion = (text) => typeof text === 'string' && /^\w[\w.+-]*$/.test(text) && semver.valid(text, { loose: true }) !== null;

/** 套件裝在哪個資料夾，也就是程式引用它的名稱；不在 node_modules 裡（專案自己與 workspace）時回傳 null。 */
function folderOf(location) {
  const start = location.lastIndexOf('node_modules/');
  return start === -1 ? null : location.slice(start + 'node_modules/'.length);
}

/** 回傳 [{ algorithm, digest }]，看不懂時回傳 null。npm 只採用其中最強的一種，所以每一個都要能比對。 */
function parseIntegrity(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const hashes = text.trim().split(/\s+/).map((part) => /^(sha1|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(part));
  return hashes.includes(null) ? null : hashes.map(([, algorithm, digest]) => ({ algorithm, digest }));
}

/** 從慣用的網址 …/<名稱>/-/<名稱>-<版本>.tgz 讀出套件；registry 用別的格式時看不出來，回傳 null。 */
function packageInUrl(url) {
  try {
    const [, name, , version] = /\/((?:@[^/]+\/)?([^/]+))\/-\/(?:@[^/]+\/)?\2-([^/]+)\.tgz$/.exec(decodeURIComponent(new URL(url).pathname)) ?? [];
    return name === undefined ? null : { name, version };
  } catch {
    return null;
  }
}

const withoutBuild = (version) => version.split('+', 1)[0];

/** 一個套件只看 lockfile 就能發現的問題；沒有時回傳 null。 */
function findProblem({ location, folder, name, version, resolved, integrity, local, bundled }, { yarnLock }) {
  if (!isPackageName(folder) || !isPackageName(name)) return '名稱或位置不合法';
  if (resolved !== undefined && (typeof resolved !== 'string' || !/^(file:|https?:\/\/)/i.test(resolved))) return `來源不是 registry：${resolved}`;
  if (local) return /(^|[\\/:])node_modules([\\/]|$)/.test(resolved) ? `來源指向另一個安裝好的套件：${resolved}` : null;
  if (bundled) return yarnLock ? '它標示為隨其他套件附帶，但旁邊有 yarn.lock，npm 可能改用那裡的來源。請刪除 yarn.lock' : null;
  if (!isVersion(version)) return `version 不合法：${version}`;
  if (integrity === undefined) return '沒有 integrity，npm 不會確認下載的內容。請刪除 node_modules 與 package-lock.json 裡的這一筆，再執行 npm install';
  if (parseIntegrity(integrity) === null) return `integrity 無法比對，只支援 sha512 與 sha1：${integrity}`;
  const actual = resolved === undefined ? null : packageInUrl(resolved);
  if (actual && (actual.name !== name || withoutBuild(actual.version) !== withoutBuild(version))) return `resolved 指向的是 ${actual.name}@${actual.version}：${resolved}`;
  return null;
}

const label = ({ name, version, location }) => `${name}@${version ?? '（沒有版本）'}（${location}）`;

function reject(title, problems) {
  if (problems.length > 0) throw new GateFailure(`${title}，不能繞過：\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
}

/**
 * 讀取 npm 會採用的 lockfile，有只看它就能發現的問題時擋下。回傳 { entries, dependencies }：
 * - entries：lockfile 的 packages 原本的內容
 * - dependencies：要安裝的每個套件，不含專案自己、workspace 與其他 link：
 *   { location, folder, name, version, resolved, integrity, local, bundled }。name 是實際的套件，用別名安裝時和 folder 不同；
 *   local 是來自 repo 裡的檔案；bundled 是內容附在上層套件裡，不另外下載
 */
export function readLockfile(cwd) {
  const path = join(cwd, 'package-lock.json');
  // npm 會改用 npm-shrinkwrap.json，但只複製 package-lock.json 去建置的地方不會，兩邊裝的就可能不同
  if (existsSync(join(cwd, 'npm-shrinkwrap.json'))) throw new GateFailure(`${cwd} 同時有 npm-shrinkwrap.json 與 package-lock.json，無法確定部署時採用哪一份。請只留下 package-lock.json`);
  let lockfile;
  try {
    lockfile = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new GateFailure(`無法讀取 ${path}：${error.message}`);
  }
  if (![2, 3].includes(lockfile?.lockfileVersion) || !isObject(lockfile.packages) || !Object.values(lockfile.packages).every(isObject)) {
    throw new GateFailure(`${path} 的格式不支援，lockfileVersion 要是 2 或 3，而且有 packages。請執行 npm install --package-lock-only --lockfile-version=3`);
  }

  const entries = lockfile.packages;
  const problems = [];
  const dependencies = [];
  for (const [location, { link, name, version, resolved, integrity, inBundle }] of Object.entries(entries)) {
    const folder = folderOf(location);
    if (folder === null) {
      if (link || resolved !== undefined || integrity !== undefined) problems.push(`${location || '專案自己'}：不在 node_modules 裡，卻有安裝來源`);
    } else if (link) {
      // 一般是 workspace 或 repo 裡的目錄
      if (typeof resolved !== 'string' || /(^|[\\/])node_modules([\\/]|$)/.test(resolved)) problems.push(`${location}：link 指向另一個安裝好的套件：${resolved}`);
    } else {
      dependencies.push({
        location,
        folder,
        name: name ?? folder,
        version,
        resolved,
        integrity,
        local: typeof resolved === 'string' && /^file:/i.test(resolved),
        bundled: inBundle === true && resolved === undefined && integrity === undefined,
      });
    }
  }
  const context = { yarnLock: existsSync(join(cwd, 'yarn.lock')) };
  for (const dependency of dependencies) {
    const problem = findProblem(dependency, context);
    if (problem) problems.push(`${label(dependency)}：${problem}`);
  }
  reject(`${path} 的內容有問題，尚未安裝`, problems);
  return { entries, dependencies };
}

export const idOf = ({ name, version }) => `${name}@${version}`;

/** 要和 registry 比對的套件。 */
export const fromRegistry = (dependencies) => dependencies.filter(({ local, bundled }) => !local && !bundled);

/** 安裝後實際沒有在這個平台的套件，例如其他平台的選用套件。要在安裝之後呼叫。 */
export const notInstalled = (cwd, dependencies) => dependencies.filter(({ location }) => !existsSync(join(cwd, location, 'package.json')));

/**
 * 確認每個套件的 integrity 就是 registry 上那個「名稱@版本」的內容，有任何不同就擋下。
 * published 是「名稱@版本」→ { sha1, sha512 }，base64。npm ci 已經確認過下載的內容符合 integrity。
 */
export function rejectForeignContent(dependencies, published) {
  reject('lockfile 的內容和 registry 上的套件不同，可能被竄改', fromRegistry(dependencies).flatMap((dependency) => {
    const expected = published.get(idOf(dependency));
    const wrong = parseIntegrity(dependency.integrity).find(({ algorithm, digest }) => expected[algorithm] !== digest);
    return wrong ? [`${label(dependency)}：lockfile 的 integrity 是 ${wrong.algorithm}-${wrong.digest}，registry 上的是 ${wrong.algorithm}-${expected[wrong.algorithm]}`] : [];
  }));
}

const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies'];

/** 安裝好的 package.json 才是實際的內容；這個平台沒有安裝的選用套件只能看 lockfile。 */
function readManifest(cwd, location, entry) {
  try {
    const manifest = JSON.parse(readFileSync(join(cwd, location, 'package.json'), 'utf8'));
    return isObject(manifest) ? manifest : entry;
  } catch {
    return entry;
  }
}

const declared = (manifest, fields) => fields.flatMap((field) => Object.entries(isObject(manifest[field]) ? manifest[field] : {}));

/** 和 Node 一樣，從 location 往上層找 folder 裝在哪裡；沒有安裝時回傳 undefined。 */
function locate(entries, location, folder) {
  for (let dir = location; ; dir = posix.dirname(dir)) {
    const candidate = ['', '.', '/'].includes(dir) ? `node_modules/${folder}` : `${dir}/node_modules/${folder}`;
    if (Object.hasOwn(entries, candidate)) return candidate;
    if (['', '.', '/'].includes(dir)) return undefined;
  }
}

/** package.json 的 overrides 裡的所有指定，展開成 [名稱, 指定的內容]。 */
function readOverrides(overrides, name) {
  if (typeof overrides === 'string') return name === undefined ? [] : [[name, overrides]];
  if (!isObject(overrides)) return [];
  return Object.entries(overrides).flatMap(([key, value]) => readOverrides(value, key === '.' ? name : /^@?[^@]*/.exec(key)[0]));
}

const isLocalSpec = (spec) => /^(file:|\.|\/|~\/|[a-z]:[\\/])|\.(tgz|tar|tar\.gz)$/i.test(spec);
const aliasTarget = (spec) => /^npm:(@?[^@]+)/i.exec(spec)?.[1];

/**
 * 確認別名與 repo 裡的檔案是有人指定的：至少一個用到它的 package.json 或 overrides 這樣寫。
 * 沒有這一步，在 lockfile 加上 name 或改成 file: 就能把套件換成另一個，內容卻和 registry 上的「另一個」一致。
 * 要在安裝與 rejectForeignContent 之後執行，這時安裝好的 package.json 才能相信。
 */
export function rejectUndeclaredSources(cwd, { entries, dependencies }) {
  const specs = new Map(dependencies.map(({ location }) => [location, []]));
  for (const [location, entry] of Object.entries(entries)) {
    if (entry.link) continue;
    // 安裝的套件不會用到自己的 devDependencies
    const fields = folderOf(location) === null ? [...dependencyFields, 'devDependencies'] : dependencyFields;
    for (const [folder, spec] of declared(readManifest(cwd, location, entry), fields)) specs.get(locate(entries, location, folder))?.push(String(spec));
  }

  const root = readManifest(cwd, '', entries[''] ?? {});
  const rootSpecs = new Map(declared(root, ['devDependencies', ...dependencyFields]));
  const overrides = readOverrides(root.overrides);

  reject('lockfile 裡有沒有人指定的來源，可能被竄改', dependencies.flatMap((dependency) => {
    const { location, folder, name, resolved, local } = dependency;
    const wanted = [
      ...specs.get(location),
      // $名稱 是引用專案自己對那個套件的指定
      ...overrides.filter(([key]) => key === folder).map(([, value]) => String(value.startsWith('$') ? rootSpecs.get(value.slice(1)) : value)),
    ];
    if (local) return wanted.some(isLocalSpec) ? [] : [`${label(dependency)}：來源是 ${resolved}，但用到它的 package.json 都沒有這樣指定`];
    if (wanted.some((spec) => (aliasTarget(spec) ?? folder) === name) || (wanted.length === 0 && name === folder)) return [];
    return [`${label(dependency)}：用到 ${folder} 的 package.json 都沒有指定要安裝 ${name}`];
  }));

  const localFiles = dependencies.filter(({ local }) => local);
  if (localFiles.length > 0) console.log(`[gate] 這些套件來自 repo 裡的檔案，沒有和 registry 比對：${localFiles.map(label).join('、')}`);
}
