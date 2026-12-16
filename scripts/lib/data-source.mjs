// 讀取外部資料源的共用流程（docs/adr/0001-dependency-policy.md §4）：重試 → 繞過紀錄 → 擋下。
import { setTimeout as sleep } from 'node:timers/promises';
import { GateFailure } from './gate-failure.mjs';
import { testableMs } from './test-override.mjs';

const attempts = 4;

// 次數不能改，而且每次都真的去讀，所以覆寫等待時間無法用來跳過讀取或檢查
const firstDelayMs = testableMs('GATE_TEST_RETRY_DELAY_MS', 5000, '第一次重試前等待');

/**
 * 執行 read，回傳 { unavailable: 原因 } 時以指數退避重試；其他回傳值原樣傳回。
 * 重試後仍讀不到時，回傳最後一次的 { unavailable }；任何一次帶有 shortenedBy 就一併回傳。read 丟出的錯誤不重試。
 */
export async function retryUnavailable(name, read) {
  let shortenedBy;
  for (let attempt = 1; ; attempt += 1) {
    const result = await read();
    if (result.unavailable === undefined) return result;
    shortenedBy ??= result.shortenedBy;
    console.error(`[gate] 讀不到${name}（第 ${attempt} 次，共 ${attempts} 次）：${result.unavailable}`);
    if (attempt === attempts) return { ...result, shortenedBy };
    await sleep(firstDelayMs * 2 ** (attempt - 1));
  }
}

/**
 * 讀取一個資料源。回傳 read 的結果；讀不到但有相符的繞過紀錄時印出那一筆並回傳 null，呼叫端略過這項檢查。
 * source 是 sources 裡的名稱，bypasses 來自 loadBypasses。
 * read 負責分清三種情況：
 * - 讀到了：回傳 unavailable 以外的任何物件，有沒有檢查到問題由呼叫端判斷
 * - 確定是資料源讀不到：回傳 { unavailable: 原因 }，只有這種能繞過；因為逾時被縮短而讀不到時另外帶 shortenedBy（見 testableTimeout），不能繞過
 * - 其他失敗，包括無法判斷的：丟出 GateFailure
 */
export async function readSource(source, bypasses, read) {
  const result = await retryUnavailable(`資料源 ${source}`, read);
  if (result.unavailable === undefined) return result;

  if (result.shortenedBy !== undefined) {
    throw new GateFailure(`讀不到資料源 ${source}，但逾時被環境變數 ${result.shortenedBy} 縮短，無法確定是資料源中斷，所以不能繞過。最後一次的原因：${result.unavailable}`);
  }
  const bypass = bypasses.find((record) => record.source === source);
  if (!bypass) {
    throw new GateFailure(`讀不到資料源 ${source}，也沒有相符的繞過紀錄，無法確認是否有問題。最後一次的原因：${result.unavailable}`);
  }
  const { reason, owner, added, expires } = bypass;
  console.log(`[gate] 繞過資料源 ${source}，這項檢查沒有執行。套用的紀錄：reason=${reason}；owner=${owner}；added=${added}；expires=${expires}`);
  return null;
}
