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
