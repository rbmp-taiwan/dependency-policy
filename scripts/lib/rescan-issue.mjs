// 每週重掃的追蹤 issue（docs/adr/0001-dependency-policy.md §9）：每個服務一張，第一次發現日也存在 issue 裡。
import { gunzipSync, gzipSync } from 'node:zlib';
import { maxDays } from './exceptions.mjs';
import { GateFailure } from './gate-failure.mjs';
import { dayMs, parseDay } from './timed-list.mjs';

// GitHub 的上限是 65,536 個字元
const maxBodyLength = 65_000;
const maxCommentSectionLength = 20_000;
const maxValueLength = 300;

// 標題與標記都能認出是哪個服務。其中一個被改掉時，靠另一個找到
const titleOf = (service) => `每週重掃：${service} 的映像漏洞`;
const titlePattern = /^每週重掃：(\S+) 的映像漏洞$/;
const markerTag = 'dependency-policy:rescan';
const markerPattern = /<!-- dependency-policy:rescan service=(\S+) state=(\S+) -->/;

/** 服務名稱會放進標題與 HTML 註解，所以限制可用的字元。 */
export const isServiceName = (text) => /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,99}$/.test(text);

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (day, days) => new Date(parseDay(day) + days * dayMs).toISOString().slice(0, 10);

const keyOf = ({ scope, id, package: name }) => JSON.stringify([scope, id, name]);

/** 檢查範圍 → 名稱。OS 套件每次都會檢查，其他的看有沒有指定。 */
const scopeTitles = { os: 'OS 套件', runtime: '語言 runtime' };

/**
 * 存進 issue 的紀錄：scopes 是這個服務檢查過的範圍，entries 是每一筆發現 { scope, id, package, firstSeen, listed, reminded }。
 * listed：上次有沒有列在內文；reminded：已經提醒過逾期的期限，沒有就是空字串。
 * OS 套件以外的範圍可能這次沒有檢查，要從紀錄列出先前的發現，所以另外存 severity、installedVersion 與 fixedVersion。
 * 壓縮是為了在內文的長度上限內放得下幾千筆；gzip 有檢查碼，被改過一個字也會發現。
 */
function packState({ scopes, entries }) {
  const findings = entries
    .map(({ scope, id, package: name, firstSeen, listed, reminded, severity, installedVersion, fixedVersion }) => [
      scope, id, name, firstSeen, listed ? 1 : 0, reminded, ...(scope === 'os' ? [] : [severity, installedVersion, fixedVersion]),
    ])
    .sort((a, b) => (a.join() < b.join() ? -1 : 1));
  return gzipSync(JSON.stringify({ version: 1, scopes: [...scopes].sort(), findings }), { level: 9 }).toString('base64');
}

function unpackState(text) {
  const { version, scopes, findings } = JSON.parse(gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 1 << 26 }).toString('utf8'));
  if (version !== 1) throw new Error(`不支援的紀錄版本 ${version}`);
  if (!scopes.every((scope) => Object.hasOwn(scopeTitles, scope))) throw new Error(`不認得的檢查範圍：${scopes.join('、')}`);
  const entries = findings.map(([scope, id, name, firstSeen, listed, reminded, severity, installedVersion, fixedVersion]) => {
    if (parseDay(firstSeen) === null) throw new Error(`第一次發現日無法解析：${firstSeen}`);
    return { scope, id, package: name, firstSeen, listed: listed === 1, reminded, severity, installedVersion, fixedVersion };
  });
  return { scopes, entries };
}

/** 值一律放進行內程式碼，@ 與 # 才不會變成提及或連結。 */
function code(value) {
  const text = String(value).replace(/[`\s]+/g, ' ').trim();
  return `\`${text.length > maxValueLength ? `${text.slice(0, maxValueLength)}…` : text}\``;
}

const cell = (value) => code(value).replaceAll('|', '\\|');

/** 同一個漏洞在同一個套件只算一筆。有例外的版本不列出；全部都有例外時 listed 是 false。 */
function groupFindings(findings) {
  const groups = new Map();
  for (const finding of findings) groups.set(keyOf(finding), [...(groups.get(keyOf(finding)) ?? []), finding]);
  return [...groups.values()].map((items) => {
    const active = items.filter(({ exception }) => !exception);
    const shown = active.length > 0 ? active : items;
    const join = (field) => [...new Set(shown.map((item) => item[field]))].join('、');
    return {
      ...shown[0],
      severity: shown.some(({ severity }) => severity === 'critical') ? 'critical' : 'high',
      installedVersion: join('installedVersion'),
      fixedVersion: join('fixedVersion'),
      listed: active.length > 0,
    };
  });
}

/** 加上第一次發現日與期限。期限當天（UTC）起算逾期，和例外的到期日相同。 */
function track(finding, previous) {
  const firstSeen = previous?.firstSeen ?? today();
  const deadline = addDays(firstSeen, maxDays.get(finding.severity));
  const overdue = deadline <= today();
  const isNew = finding.listed && !previous?.listed;
  const remind = finding.listed && overdue && previous?.reminded !== deadline;
  return { ...finding, firstSeen, deadline, overdue, isNew, remind, reminded: remind ? deadline : previous?.reminded ?? '' };
}

/** 依序放入，直到超過長度；放不下的筆數交給 omitted 說明。 */
function fitLines(lines, maxLength, omitted) {
  const kept = [];
  let length = omitted(lines.length).length + 1;
  for (const line of lines) {
    length += line.length + 1;
    if (length > maxLength) return [...kept, omitted(lines.length - kept.length)];
    kept.push(line);
  }
  return kept;
}

const deadlineText = ({ deadline, overdue }) => `${deadline}${overdue ? '（已逾期）' : ''}`;

const toRow = (finding) => `| ${[
  deadlineText(finding), finding.severity, cell(finding.id), cell(finding.package), cell(finding.installedVersion), cell(finding.fixedVersion), finding.firstSeen,
].join(' | ')} |`;

const toItem = (finding) => `- ${code(finding.id)}（${finding.severity}）：${code(finding.package)} ${code(finding.installedVersion)}，修補版本 ${code(finding.fixedVersion)}，期限 ${deadlineText(finding)}`;

function buildBody({ service, image, runUrl, listed, entries, scopes, skipped, open }) {
  const marker = `<!-- ${markerTag} service=${service} state=${packState({ scopes, entries })} -->`;
  const nothingListed = open
    ? '檢查過的範圍沒有需要處理的漏洞。還有範圍沒有檢查，所以這張 issue 保持開啟。'
    : '目前沒有需要處理的漏洞。之後又出現時，這張 issue 會重新開啟。';
  const head = [
    listed.length > 0
      ? `這個服務的映像有 ${listed.length} 筆 high／critical 漏洞。請在期限前更新映像並重新部署，或加入有到期日的例外。`
      : nothingListed,
    '',
    `- 服務：${code(service)}`,
    `- 映像：${code(image)}`,
    `- 最後檢查：${today()}（UTC）${runUrl ? `，[工作紀錄](${runUrl})` : ''}`,
    ...(skipped.length > 0 ? [`- **這次沒有檢查${skipped.join('、')}**：先前檢查過，這次的重掃卻沒有指定。先前的發現保留在下面，不代表現況。請把參數加回重掃 workflow`] : []),
    '',
  ];
  const tableHead = ['| 期限 | 嚴重度 | 漏洞 | 套件 | 目前版本 | 修補版本 | 第一次發現 |', '|---|---|---|---|---|---|---|'];
  const foot = ['', '這張 issue 由每週重掃更新，手動修改的內容會被覆蓋。第一次發現日存在內文最後的隱藏註解裡，請不要更動。', '', marker];
  const available = maxBodyLength - [...head, ...tableHead, ...foot].join('\n').length;
  if (available < 0) throw new GateFailure(`漏洞太多（${entries.length} 筆），超過一張 issue 能保存的長度。issue 沒有更新`);
  const rows = fitLines(listed.map(toRow), available, (count) => `\n另外 ${count} 筆放不下，期限都比上面的晚或相同。完整清單在工作紀錄裡。`);
  return [...head, ...(listed.length > 0 ? [...tableHead, ...rows] : []), ...foot].join('\n');
}

function buildComment(listed) {
  const section = (title, findings) => (findings.length === 0 ? [] : [
    title, '', ...fitLines(findings.map(toItem), maxCommentSectionLength, (count) => `- 另外 ${count} 筆見內文`), '',
  ]);
  const added = listed.filter(({ isNew }) => isNew);
  const overdue = listed.filter(({ isNew, remind }) => remind && !isNew);
  return [
    ...section(`新的發現，共 ${added.length} 筆：`, added),
    ...section(`已經逾期，共 ${overdue.length} 筆，請儘快處理：`, overdue),
  ].join('\n').trim();
}

/** 只找這個 token 的身分開立的 issue：別人可以貼上同樣的標記，假造第一次發現日。沒有時回傳 undefined。 */
function findIssue(issues, service) {
  const recognized = issues.map((issue) => {
    const marker = markerPattern.exec(issue.body);
    return { ...issue, state: marker?.[2], open: issue.state === 'OPEN', services: [marker?.[1], titlePattern.exec(issue.title)?.[1]], tagged: issue.body.includes(markerTag) };
  });
  const [issue, ...others] = recognized.filter((item) => item.viewerDidAuthor && item.services.includes(service)).sort((a, b) => a.number - b.number);
  for (const { number } of others) console.log(`[gate] 警告：issue #${number} 也屬於服務 ${service}，只更新最早的 #${issue.number}。請手動刪除多出來的`);
  for (const { number } of recognized.filter((item) => !item.viewerDidAuthor && item.services[0] === service)) {
    console.log(`[gate] 警告：issue #${number} 有服務 ${service} 的標記，但不是這個 token 的身分開立的，不採用`);
  }

  const repair = '請從 issue 的編輯紀錄找回最後的隱藏註解，貼回內文。要放棄原本的紀錄、重新起算時，刪除那張 issue';
  if (!issue) {
    const broken = recognized.find((item) => item.viewerDidAuthor && item.tagged && item.services.every((name) => name === undefined));
    if (broken) throw new GateFailure(`issue #${broken.number} 的標題與隱藏註解都被改過，看不出屬於哪個服務，所以無法確定服務 ${service} 有沒有 issue。沒有做任何修改。${repair}`);
    return undefined;
  }
  try {
    if (issue.services[0] !== service) throw new Error('找不到這個服務的隱藏註解');
    return { ...issue, state: unpackState(issue.state) };
  } catch (error) {
    throw new GateFailure(`讀不出 issue #${issue.number} 保存的第一次發現日（${error.message}），沒有做任何修改。${repair}`);
  }
}

/**
 * 依這次的發現開立、更新、關閉或重新開啟服務的 issue，回傳結論。
 * scopes 是這次檢查的範圍，findings 要是這些範圍完整的結果，有有效例外的另外帶 exception。
 * 先前檢查過、這次沒有的範圍，發現維持上次的結果，issue 也不關閉。
 * tracker 來自 issueTracker。
 */
export async function syncRescanIssue({ service, image, runUrl, scopes: checked, findings, tracker }) {
  const issue = findIssue(await tracker.list(), service);
  const previous = issue?.state ?? { scopes: [], entries: [] };
  const previousByKey = new Map(previous.entries.map((entry) => [keyOf(entry), entry]));
  const skippedScopes = previous.scopes.filter((scope) => !checked.includes(scope));
  const skipped = skippedScopes.map((scope) => scopeTitles[scope]);
  const kept = previous.entries.filter(({ scope }) => skippedScopes.includes(scope));
  const entries = [...groupFindings(findings), ...kept].map((finding) => track(finding, previousByKey.get(keyOf(finding))));
  const scopes = [...checked, ...skippedScopes];
  if (skipped.length > 0) console.log(`[gate] 警告：這次沒有檢查${skipped.join('、')}，但服務 ${service} 先前檢查過。先前的發現保留，issue 不會關閉。請把參數加回重掃 workflow`);

  const listed = entries
    .filter((entry) => entry.listed)
    .sort((a, b) => (a.deadline + a.severity + a.id < b.deadline + b.severity + b.id ? -1 : 1));
  const open = listed.length > 0 || (skipped.length > 0 && issue.open);
  const summary = `重掃完成，${listed.length} 筆需要處理的漏洞`;
  const content = () => ({ title: titleOf(service), body: buildBody({ service, image, runUrl, listed, entries, scopes, skipped, open }) });

  if (!issue) {
    return listed.length === 0 ? summary : `${summary}，已開立 issue #${await tracker.create(content())}`;
  }

  // 已關閉時只有保存的紀錄變了才更新，例如有例外的漏洞已經修補
  if (!open && !issue.open && packState({ scopes, entries }) === packState(issue.state)) return summary;
  // 先留言再更新：更新失敗時，下次會重複留言，而不是漏掉通知
  const comment = buildComment(listed);
  if (comment) await tracker.comment(issue.number, comment);
  await tracker.update(issue.number, { ...content(), state: open ? 'open' : 'closed' });
  const action = open ? '重新開啟' : '關閉';
  return `${summary}，已${issue.open === open ? '更新' : action} issue #${issue.number}`;
}
