import { scanNodeRuntime } from './node-runtime.mjs';

/**
 * 支援的 runtime：名稱 → { title, scan }。名稱同時是 --runtime 的值與例外裡 pkg:generic/<名稱> 的名稱。
 * scan(image, bypasses) 回傳所有 high／critical 漏洞，格式和 scanOsPackages 相同，還沒套用例外清單；
 * 繞過資料源時回傳空陣列。
 */
export const runtimes = {
  node: { title: 'Node runtime', scan: scanNodeRuntime },
};
