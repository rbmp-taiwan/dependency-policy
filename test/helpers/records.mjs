// 例外清單與繞過紀錄的測試共用的日期與內容。

/** 今天（UTC）加上 offset 天，格式 YYYY-MM-DD。 */
export const utcDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** 一筆有效的繞過紀錄；overrides 的值是 undefined 時等於缺少該欄位。 */
export const bypassRecord = (source, overrides = {}) => ({
  source,
  reason: '資料源中斷，要部署緊急修正',
  owner: 'maintainer',
  added: utcDay(0),
  expires: utcDay(3),
  ...overrides,
});

/** 寫成 YAML 的清單；值照原樣寫入，日期不加引號，和維護者手寫的一樣。 */
export const yamlRecords = (...records) => records
  .map((fields) => Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value], i) => `${i === 0 ? '- ' : '  '}${key}: ${value}\n`).join(''))
  .join('');
