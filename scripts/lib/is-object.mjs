/** 有各個欄位的物件；JSON 與 YAML 的陣列與 null 都不算。 */
export const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
