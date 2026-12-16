#!/usr/bin/env node
// gate 命令列入口。每個子命令是 entries/ 裡的一個入口；composite action 與 gate 映像只負責準備工具與轉交參數。
// 結束碼：0 可以部署，1 擋下，2 用法錯誤（一樣不能部署）。
import { parseArgs } from 'node:util';
import { containerEntry } from './entries/container.mjs';
import { npmEntry } from './entries/npm.mjs';
import { GateFailure } from './lib/gate-failure.mjs';

/**
 * 子命令 → 入口。入口提供 options（node:util parseArgs 的格式）與 run(參數值)，擋下時丟出 GateFailure。
 * required 列出必填的參數，沒有就不用提供；空字串也算沒填。
 */
const entries = { npm: npmEntry, container: containerEntry };

function parseCommand([name, ...args]) {
  if (!Object.hasOwn(entries, name ?? '')) throw new Error(`不認得的子命令：${name ?? '（未填）'}`);
  const entry = entries[name];
  const { values } = parseArgs({ args, options: entry.options, strict: true });
  for (const option of entry.required ?? []) {
    if (!values[option]) throw new Error(`${name} 必須指定 --${option}`);
  }
  return { name, entry, values };
}

let command;
try {
  command = parseCommand(process.argv.slice(2));
} catch (error) {
  console.error(`[gate] ${error.message}`);
  console.error(`用法：gate <${Object.keys(entries).join('|')}> [--參數 值]`);
  process.exit(2);
}

try {
  await command.entry.run(command.values);
  console.log(`\n[gate] ${command.name}：通過`);
} catch (error) {
  if (!(error instanceof GateFailure)) throw error;
  console.error(`\n[gate] ${command.name} 擋下：${error.message}`);
  process.exitCode = 1;
}
