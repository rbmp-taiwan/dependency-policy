// 替身的呼叫紀錄：每次呼叫一個檔案 call-<序號>.json。gate 會同時執行多個工具，共用一個檔案時會讀到寫了一半的內容。
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pathOf = (dir, index) => join(dir, `call-${index}.json`);

/** 依序回傳所有呼叫。 */
export function readCalls(dir) {
  const calls = [];
  for (;;) {
    try {
      calls.push(JSON.parse(readFileSync(pathOf(dir, calls.length), 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return calls;
      throw error;
    }
  }
}

/**
 * 記錄一次呼叫並回傳它。create 收到先前的所有呼叫，回傳這次的；有別的呼叫搶先時會重新執行。
 * 先寫完整份內容再用 link 取得序號：序號已經被用掉時 link 會失敗，不會覆寫。
 */
export function recordCall(dir, create) {
  const draft = join(dir, `draft-${process.pid}.json`);
  try {
    for (;;) {
      const previous = readCalls(dir);
      const call = create(previous);
      writeFileSync(draft, JSON.stringify(call));
      try {
        linkSync(draft, pathOf(dir, previous.length));
        return call;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  } finally {
    rmSync(draft, { force: true });
  }
}
