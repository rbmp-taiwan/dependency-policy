// 讀取外部資料源的共用流程（docs/adr/0001-dependency-policy.md §4）：重試 → 繞過紀錄 → 擋下。
import { setTimeout as sleep } from 'node:timers/promises';
import { GateFailure } from './gate-failure.mjs';

const attempts = 4;

// 只供測試縮短等待，不是對外介面。次數不能改，所以無法用來跳過讀取或檢查
const override = process.env.GATE_TEST_RETRY_DELAY_MS;
const firstDelayMs = /^\d{1,6}$/.test(override ?? '') ? Number(override) : 5000;
if (override !== undefined) console.log(`[gate] 測試用的覆寫生效：GATE_TEST_RETRY_DELAY_MS=${override}，第一次重試前等待 ${firstDelayMs} 毫秒`);

/**
 * 執行 read，回傳 { unavailable: 原因 } 時以指數退避重試；其他回傳值原樣傳回。
 * 重試後仍讀不到時，回傳最後一次的 { unavailable }。read 丟出的錯誤不重試。
 */
export async function retryUnavailable(name, read) {
  for (let attempt = 1; ; attempt += 1) {
    const result = await read();
    if (result.unavailable === undefined) return result;
    console.error(`[gate] 讀不到${name}（第 ${attempt} 次，共 ${attempts} 次）：${result.unavailable}`);
    if (attempt === attempts) return result;
    await sleep(firstDelayMs * 2 ** (attempt - 1));
  }
}

/**
 * 讀取一個資料源。回傳 read 的結果；讀不到但有相符的繞過紀錄時印出那一筆並回傳 null，呼叫端略過這項檢查。
 * bypasses 來自 loadBypasses。
 * read 負責分清三種情況：
 * - 讀到了：回傳 unavailable 以外的任何物件，有沒有檢查到問題由呼叫端判斷
 * - 確定是資料源讀不到：回傳 { unavailable: 原因 }，只有這種能繞過
 * - 其他失敗，包括無法判斷的：丟出 GateFailure
 */
export async function readSource(source, bypasses, read) {
  const result = await retryUnavailable(`資料源 ${source}`, read);
  if (result.unavailable === undefined) return result;

  const bypass = bypasses.find((record) => record.source === source);
  if (!bypass) {
    throw new GateFailure(`讀不到資料源 ${source}，也沒有相符的繞過紀錄，無法確認是否有問題。最後一次的原因：${result.unavailable}`);
  }
  const { reason, owner, added, expires } = bypass;
  console.log(`[gate] 繞過資料源 ${source}，這項檢查沒有執行。套用的紀錄：reason=${reason}；owner=${owner}；added=${added}；expires=${expires}`);
  return null;
}
