// 測試的唯一入口：以子行程執行 gate 命令列，外部工具換成 PATH 上的替身。
// 測試只看結束碼、關鍵輸出與對外部工具的呼叫，不 import scripts/ 的任何模組。
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry as defaultRegistry } from './npm-tools.mjs';
import { serveRegistry } from './registry.mjs';
import { readCalls } from './tool-calls.mjs';

export { readCalls };

/** 擋下時每一段原因的第一行：以 [gate] 開頭、看得出是哪個子命令擋下的那些行。 */
export const blockedLines = ({ output }, command) => output.split('\n').filter((line) => line.startsWith(`[gate] ${command} 擋下：`));

const gatePath = fileURLToPath(new URL('../../scripts/gate.mjs', import.meta.url));
const stubPath = fileURLToPath(new URL('./tool-stub.mjs', import.meta.url));

function createTempDir(t) {
  // realpath：macOS 的暫存目錄是 symlink，Windows 可能是 8.3 短檔名，會和子行程回報的 cwd 對不上
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gate-test-')));
  // 剛被中止的替身可能還佔著目錄。Node 22 的 rmSync 在 Windows 上遇到這種情況不會重試
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** 建立 fixture 專案，回傳它的絕對路徑。files 是「相對路徑 → 內容」，物件會寫成 JSON。 */
export function createProject(t, files) {
  const dir = createTempDir(t);
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}

/** 建立替身，回傳它們的目錄。PATH 上只放這個目錄，真實工具不會被意外執行。tools 的格式見 runGate。 */
export function installStubs(t, tools) {
  const dir = createTempDir(t);
  for (const [tool, responses] of Object.entries(tools)) {
    writeFileSync(join(dir, `${tool}.json`), JSON.stringify(responses));
    if (process.platform === 'win32') {
      writeFileSync(join(dir, `${tool}.cmd`), `@"${process.execPath}" "${stubPath}" "${dir}" ${tool} %*\r\n`);
    }
    // Windows 上給 Git Bash 執行的 script 使用
    const launcher = join(dir, tool);
    writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${stubPath}" "${dir}" ${tool} "$@"\n`);
    chmodSync(launcher, 0o755);
  }
  return dir;
}

/**
 * 執行 gate。
 * tools：「工具名 → 回應清單」。回應是 { args, includes, stdout, stderr, code, times }，
 * 採用第一個符合的：args 是實際參數的開頭，includes 是出現在任何位置的參數；
 * times 是最多使用幾次，用完就往下找，不填就不限；hang: true 表示一直不結束。沒有任何回應符合時，替身以 127 結束。
 * registry：npm registry 替身的回應，格式見 serveRegistry，預設見 npm-tools 的 registry。gate 的 npm 設定指向它，
 * 使用者層與全域的 .npmrc、快取都換成暫存目錄裡的。
 * env：額外的環境變數；值是 undefined 時移除該變數。重試的等待預設縮短，不讓測試變慢。
 * 回傳 { code, output, calls, registryRequests }；registryRequests 是 registry 替身收到的請求，見 serveRegistry；output 是 stdout 加 stderr，calls 依序是每次工具呼叫的 { tool, args, stdin, cwd, files, env }，
 * stdin 是 gate 傳入的內容，files 是當時 cwd 裡的檔案，env 是工具收到的環境變數。
 */
export function runGate(t, { args, cwd, tools = {}, registry = defaultRegistry(), env: extraEnv = {} }) {
  const stubDir = installStubs(t, tools);
  const npmRegistry = serveRegistry(t, registry);
  const npmConfig = {
    npm_config_registry: npmRegistry.url,
    npm_config_userconfig: join(stubDir, 'user-npmrc'),
    npm_config_globalconfig: join(stubDir, 'global-npmrc'),
    npm_config_cache: join(stubDir, 'npm-cache'),
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path$|npm_|node_test)/i.test(name)));
  const result = spawnSync(process.execPath, [gatePath, ...args], {
    cwd,
    env: { ...env, ...npmConfig, GATE_TEST_RETRY_DELAY_MS: '1', ...extraEnv, PATH: stubDir },
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { code: result.status, output: result.stdout + result.stderr, calls: readCalls(stubDir), registryRequests: npmRegistry.requests() };
}
