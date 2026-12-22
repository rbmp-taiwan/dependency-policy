// 讀 registry 上某個「名稱@版本」的 metadata（packument 裡的那個版本），不下載 tarball。
// 用 gate 釘住的那份 npm 附帶的 pacote 與 @npmcli/config，照 npm 的方式載入設定，
// registry 位址、scope 對應、認證、proxy、CA 就和安裝時相同（docs/adr/0002-dependency-policy-npm.md §1）。
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { GateFailure } from './gate-failure.mjs';
import { testableTimeout } from './test-override.mjs';

const require = createRequire(import.meta.url);

// 和其他 registry 請求一樣。只讀 metadata，不必像下載 tarball 那樣等更久
export const registryTimeout = testableTimeout('GATE_TEST_REGISTRY_TIMEOUT_MS', 30_000, '查詢 registry 最多等待');

/**
 * npm 的 exports 不開放附帶的函式庫，所以從釘住的 npm 的安裝位置找，不另外列為 dependency，版本就和 npm 一致。
 * 只找 npm 自己的 node_modules：npm 升級後目錄結構改變時，這裡會失敗，測試也會跟著失敗。
 */
function loadNpmLibraries() {
  const npmPath = dirname(require.resolve('npm/package.json'));
  const bundled = (path) => require(join(npmPath, 'node_modules', ...path.split('/')));
  try {
    return { npmPath, pacote: bundled('pacote'), Config: bundled('@npmcli/config'), definitions: bundled('@npmcli/config/lib/definitions') };
  } catch (error) {
    throw new GateFailure(`找不到 gate 釘住的 npm（${npmPath}）附帶的 pacote 或 @npmcli/config，npm 的目錄結構可能改了：${error.message}`);
  }
}

/**
 * 照 npm 的方式載入設定，回傳 manifest(id)：讀 id（「名稱@版本」）在 registry 上的 dist。
 * flags 是傳給 npm 的命令列參數，cwd 是執行 npm 的目錄，兩者都和執行 npm 時相同。
 * 讀不到時丟出 pacote 的錯誤，由呼叫端依 code／statusCode／type 判斷。
 */
export async function loadRegistry(flags, { cwd }) {
  const { npmPath, pacote, Config, definitions: { definitions, flatten, nerfDarts, shorthands } } = loadNpmLibraries();
  const config = new Config({
    npmPath, definitions, flatten, nerfDarts, shorthands, cwd, warn: false,
    // npm 把路徑參數當成相對於自己的工作目錄，也就是 cwd；這裡的工作目錄不是 cwd，所以先換成絕對路徑
    argv: [process.execPath, join(npmPath, 'bin', 'npm-cli.js'), ...flags.map((flag) => flag.replace(/^--prefix=(.*)$/s, (_, path) => `--prefix=${resolve(cwd, path)}`))],
  });
  try {
    await config.load();
  } catch (error) {
    throw new GateFailure(`無法讀取 npm 的設定：${error.message}`);
  }
  const options = {
    ...config.flat,
    // 冷卻期與來源限制在安裝時已經套用；這裡查的是 registry 自己提供的內容，這兩個設定會讓查詢失敗
    before: null, allowRemote: 'all',
    // 重試由 gate 負責
    retry: { ...config.flat.retry, retries: 0 },
    timeout: registryTimeout.ms,
  };
  return {
    maxSockets: config.flat.maxSockets,
    manifest: async (id) => (await pacote.manifest(id, options)).dist,
  };
}
