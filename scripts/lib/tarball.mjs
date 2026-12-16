import { gunzipSync } from 'node:zlib';

const blockSize = 512;

/**
 * 讀取 .tar.gz，回傳「路徑 → 內容（Buffer）」，只包含一般檔案。格式不對時丟出錯誤。
 * 不支援超過 100 個字元的路徑：它們的完整名稱寫在另外的標頭裡，這裡會讀到被截斷的名稱。
 */
export function readTarball(compressed) {
  const tar = gunzipSync(compressed);
  const files = new Map();
  let offset = 0;
  const text = (start, length) => tar.toString('utf8', offset + start, offset + start + length).split('\0', 1)[0];
  while (offset + blockSize <= tar.length && tar[offset] !== 0) {
    const name = text(0, 100);
    const size = Number.parseInt(text(124, 12), 8);
    const start = offset + blockSize;
    if (Number.isNaN(size) || start + size > tar.length) throw new Error('tar 的內容不完整');
    const type = text(156, 1);
    if (type === '0' || type === '') files.set(name, tar.subarray(start, start + size));
    offset = start + Math.ceil(size / blockSize) * blockSize;
  }
  return files;
}
