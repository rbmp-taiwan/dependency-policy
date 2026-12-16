/**
 * 等待時間（毫秒），測試可以用環境變數縮短。不是對外介面，有覆寫時印在 log。
 * 只能縮短：變長也不會跳過任何檢查，但會讓卡住的 gate 一直不結束。
 */
export function testableMs(name, defaultMs, description) {
  const override = process.env[name];
  if (override === undefined) return defaultMs;
  const ms = /^\d{1,9}$/.test(override) ? Math.min(Number(override), defaultMs) : defaultMs;
  console.log(`[gate] 測試用的覆寫生效：${name}=${override}，${description} ${ms} 毫秒`);
  return ms;
}

/**
 * 讀取資料源的逾時，規則和 testableMs 相同。回傳 { ms, timedOut }；timedOut(原因) 產生給 readSource 的結果，
 * 逾時是被縮短的就註明，這時不能繞過：否則環境變數加上已 commit 的繞過紀錄，就能放行有漏洞的部署。
 */
export function testableTimeout(name, defaultMs, description) {
  const ms = testableMs(name, defaultMs, description);
  return { ms, timedOut: (reason) => ({ unavailable: reason, ...(ms < defaultMs && { shortenedBy: name }) }) };
}

/**
 * 外部資料的來源（例如 https://nodejs.org），測試可以用環境變數換成本機的伺服器。不是對外介面，有覆寫時印在 log。
 * 只接受 127.0.0.1，所以不能用來改讀別處的資料。回傳把正式網址換成實際網址的函式。
 */
export function testableUrls(name) {
  const override = process.env[name];
  if (override === undefined) return (url) => url;
  const allowed = /^http:\/\/127\.0\.0\.1:\d+$/.test(override);
  console.log(`[gate] 測試用的覆寫生效：${name}=${override}，${allowed ? '改讀這個位址' : '只接受 http://127.0.0.1:<port>，不採用'}`);
  return allowed ? (url) => override + new URL(url).pathname : (url) => url;
}
