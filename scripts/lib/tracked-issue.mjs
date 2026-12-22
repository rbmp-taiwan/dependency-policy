// 每週重掃的追蹤 issue 共用的規則（docs/adr/0001-dependency-policy.md §9）：怎麼辨認、怎麼開關與留 comment，
// 以及內文的格式。映像重掃與 lockfile 重掃各自決定內容與隱藏註解裡存什麼。
import { gunzipSync, gzipSync } from 'node:zlib';
import { GateFailure } from './gate-failure.mjs';

// GitHub 的上限是 65,536 個字元
export const maxBodyLength = 65_000;
export const maxCommentSectionLength = 20_000;
const maxValueLength = 300;

export const today = () => new Date().toISOString().slice(0, 10);

/** 隱藏註解裡的紀錄：壓縮是為了在內文的長度上限內放得下幾千筆；gzip 有檢查碼，被改過一個字也會發現。 */
export const pack = (value) => gzipSync(JSON.stringify(value), { level: 9 }).toString('base64');
export const unpack = (text) => JSON.parse(gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 1 << 26 }).toString('utf8'));

/** 值一律放進行內程式碼，@ 與 # 才不會變成提及或連結。 */
export function code(value) {
  const text = String(value).replace(/[`\s]+/g, ' ').trim();
  return `\`${text.length > maxValueLength ? `${text.slice(0, maxValueLength)}…` : text}\``;
}

export const cell = (value) => code(value).replaceAll('|', '\\|');

/** 依序放入，直到超過長度；放不下的筆數交給 omitted 說明。 */
export function fitLines(lines, maxLength, omitted) {
  const kept = [];
  let length = omitted(lines.length).length + 1;
  for (const line of lines) {
    length += line.length + 1;
    if (length > maxLength) return [...kept, omitted(lines.length - kept.length)];
    kept.push(line);
  }
  return kept;
}

/**
 * 從 tracker.list() 的結果找出 key 的 issue，回傳 { number, title, body, open, state }，state 是讀出的紀錄；沒有時回傳 undefined。
 * 只找這個 token 的身分開立的 issue：別人可以貼上同樣的標記，假造紀錄。紀錄讀不出時擋下，不做任何修改。
 * kind 是這種 issue 的辨認方式：
 * - subject：訊息裡的名稱，直接接在「屬於」「哪個」這類字後面，例如「服務」；
 * - titlePattern、markerPattern：從標題與隱藏註解讀出 key，markerPattern 的第二組是紀錄；
 * - markerTag：隱藏註解的開頭，用來認出標題與註解都被改過的 issue；
 * - saved：紀錄在訊息裡的名稱；reset：放棄紀錄的後果，接在「要放棄原本的紀錄、」後面；
 * - unpackState(text)：讀出紀錄，讀不出時丟出錯誤。
 */
export function findTrackedIssue(issues, key, kind) {
  const { subject, titlePattern, markerPattern, markerTag, saved, reset, unpackState } = kind;
  const recognized = issues.map((issue) => {
    const marker = markerPattern.exec(issue.body);
    return { ...issue, state: marker?.[2], open: issue.state === 'OPEN', keys: [marker?.[1], titlePattern.exec(issue.title)?.[1]], tagged: issue.body.includes(markerTag) };
  });
  const [issue, ...others] = recognized.filter((item) => item.viewerDidAuthor && item.keys.includes(key)).sort((a, b) => a.number - b.number);
  for (const { number } of others) console.log(`[gate] 警告：issue #${number} 也屬於${subject} ${key}，只更新最早的 #${issue.number}。請手動刪除多出來的`);
  for (const { number } of recognized.filter((item) => !item.viewerDidAuthor && item.keys[0] === key)) {
    console.log(`[gate] 警告：issue #${number} 有${subject} ${key} 的標記，但不是這個 token 的身分開立的，不採用`);
  }

  const repair = `請從 issue 的編輯紀錄找回最後的隱藏註解，貼回內文。要放棄原本的紀錄、${reset}時，刪除那張 issue`;
  if (!issue) {
    const broken = recognized.find((item) => item.viewerDidAuthor && item.tagged && item.keys.every((name) => name === undefined));
    if (broken) throw new GateFailure(`issue #${broken.number} 的標題與隱藏註解都被改過，看不出屬於哪個${subject}，所以無法確定${subject} ${key} 有沒有 issue。沒有做任何修改。${repair}`);
    return undefined;
  }
  try {
    if (issue.keys[0] !== key) throw new Error(`找不到這個${subject}的隱藏註解`);
    return { ...issue, state: unpackState(issue.state) };
  } catch (error) {
    throw new GateFailure(`讀不出 issue #${issue.number} 保存的${saved}（${error.message}），沒有做任何修改。${repair}`);
  }
}

/**
 * 依這次的結果開立、更新、關閉或重新開啟 issue，回傳結論。
 * issue 來自 findTrackedIssue；open：這次結束時 issue 該不該開著；unchanged：已關閉的 issue 保存的紀錄和這次相同；
 * comment：要留的 comment，空字串表示不留，開立時也一樣；content()：{ title, body }；summary：結論的開頭。
 */
export async function writeTrackedIssue({ tracker, issue, open, unchanged, comment, content, summary }) {
  if (!issue) {
    if (!open) return summary;
    const number = await tracker.create(content());
    if (comment) await tracker.comment(number, comment);
    return `${summary}，已開立 issue #${number}`;
  }

  // 已關閉時只有保存的紀錄變了才更新
  if (!open && !issue.open && unchanged) return summary;
  // 先留言再更新：更新失敗時，下次會重複留言，而不是漏掉通知
  if (comment) await tracker.comment(issue.number, comment);
  await tracker.update(issue.number, { ...content(), state: open ? 'open' : 'closed' });
  const action = open ? '重新開啟' : '關閉';
  return `${summary}，已${issue.open === open ? '更新' : action} issue #${issue.number}`;
}
