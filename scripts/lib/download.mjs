// 下載外部資料，並分清「讀不到」與「其他失敗」，供 readSource 使用。
import { GateFailure } from './gate-failure.mjs';
import { testableTimeout } from './test-override.mjs';

// fetch 沒有整體的時限，連上但不回應時會一直等
const timeout = testableTimeout('GATE_TEST_DOWNLOAD_TIMEOUT_MS', 60_000, '下載最多等待');

// 只列網路中斷。憑證錯誤之類的不算，它們代表環境有問題或連線被攔截
const outageCode = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_(SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/;

/** 回傳 { body: Buffer }；確定是讀不到時回傳 readSource 使用的 { unavailable: 原因 }，其他失敗丟出 GateFailure。 */
export async function download(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout.ms) });
    if (response.ok) return { body: Buffer.from(await response.arrayBuffer()) };
    const description = `${url} 回應 HTTP ${response.status}`;
    if (response.status >= 500 || response.status === 429) return { unavailable: description };
    throw new GateFailure(description);
  } catch (error) {
    if (error instanceof GateFailure) throw error;
    const description = `${url}：${[error.message, error.cause?.code, error.cause?.message].filter(Boolean).join(' ')}`;
    if (error.name === 'TimeoutError') return timeout.timedOut(description);
    if (outageCode.test(error.cause?.code)) return { unavailable: description };
    throw new GateFailure(description);
  }
}
