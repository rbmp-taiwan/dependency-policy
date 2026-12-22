// lockfile 重掃的追蹤 issue（docs/adr/0001-dependency-policy.md §9）：每份 lockfile 一張，只用來通知，不計期限。
// 隱藏註解只存上次列出了哪些漏洞，用來判斷這次有沒有新的發現。
import { GateFailure } from './gate-failure.mjs';
import {
  cell, code, findTrackedIssue, fitLines, maxBodyLength, maxCommentSectionLength, pack, today, unpack, writeTrackedIssue,
} from './tracked-issue.mjs';

// 標題與標記都能認出是哪份 lockfile。標記和映像重掃的不同，兩種 issue 才不會互相誤認
const titleOf = (lockfile) => `每週重掃：${lockfile} 的依賴漏洞`;
const titlePattern = /^每週重掃：(\S+) 的依賴漏洞$/;
const markerTag = 'dependency-policy:lockfile-rescan';
const markerPattern = /<!-- dependency-policy:lockfile-rescan lockfile=(\S+) state=(\S+) -->/;

/** lockfile 的路徑會放進標題與 HTML 註解，所以限制可用的字元。 */
export const isLockfilePath = (text) => /^[A-Za-z0-9._@+-][A-Za-z0-9._@+/-]{0,199}$/.test(text) && !text.split('/').includes('..');

const keyOf = ({ id, package: name }) => JSON.stringify([id, name]);

const packState = (findings) => pack({ version: 1, findings: findings.map(({ id, package: name }) => [id, name]).sort() });

function unpackState(text) {
  const { version, findings } = unpack(text);
  if (version !== 1) throw new Error(`不支援的紀錄版本 ${version}`);
  if (!Array.isArray(findings) || !findings.every((item) => Array.isArray(item) && item.length === 2)) throw new Error('紀錄的格式不對');
  return findings.map(([id, name]) => ({ id, package: name }));
}

const issueKind = {
  // 訊息是「屬於${subject}」，英文和前面的中文之間要空一格
  subject: ' lockfile',
  titlePattern,
  markerPattern,
  markerTag,
  saved: '上次列出的漏洞',
  reset: '把所有漏洞都當成新的發現',
  unpackState,
};

const toRow = (finding) => `| ${[
  finding.severity, cell(finding.id), cell(finding.package), cell(finding.installedVersion), cell(finding.fixedVersion), cell(finding.fix), cell(finding.via),
].join(' | ')} |`;

const toItem = (finding) => `- ${code(finding.id)}（${finding.severity}）：${code(finding.package)} ${code(finding.installedVersion)}，修補版本 ${code(finding.fixedVersion)}，經由 ${code(finding.via)}，修補方式 ${code(finding.fix)}`;

function buildBody({ lockfile, runUrl, findings }) {
  const marker = `<!-- ${markerTag} lockfile=${lockfile} state=${packState(findings)} -->`;
  const head = [
    findings.length > 0
      ? `這份 lockfile 有 ${findings.length} 筆 gate 會擋下的 high／critical 漏洞，部署、PR 與 pre-push 都會失敗。請修補，或在 \`audit-ci.jsonc\` 加入有到期日的例外。修補要升上層套件的 major 時，常要改程式或測試，由維護者處理。`
      : '目前沒有 gate 會擋下的漏洞。之後又出現時，這張 issue 會重新開啟。',
    '',
    `- lockfile：${code(lockfile)}，預設分支上的版本`,
    `- 最後檢查：${today()}（UTC）${runUrl ? `，[工作紀錄](${runUrl})` : ''}`,
    '',
  ];
  const tableHead = ['| 嚴重度 | 漏洞 | 套件 | 目前版本 | 修補版本 | 修補方式 | 經由 |', '|---|---|---|---|---|---|---|'];
  const foot = ['', '這張 issue 由每週重掃更新，手動修改的內容會被覆蓋。上次列出的漏洞存在內文最後的隱藏註解裡，請不要更動。', '', marker];
  const available = maxBodyLength - [...head, ...tableHead, ...foot].join('\n').length;
  if (available < 0) throw new GateFailure(`漏洞太多（${findings.length} 筆），超過一張 issue 能保存的長度。issue 沒有更新`);
  const rows = fitLines(findings.map(toRow), available, (count) => `\n另外 ${count} 筆放不下，完整清單在工作紀錄裡。`);
  return [...head, ...(findings.length > 0 ? [...tableHead, ...rows] : []), ...foot].join('\n');
}

function buildComment(title, findings) {
  if (findings.length === 0) return '';
  return [`${title}，共 ${findings.length} 筆：`, '', ...fitLines(findings.map(toItem), maxCommentSectionLength, (count) => `- 另外 ${count} 筆見內文`)].join('\n');
}

/**
 * 依這次的發現開立、更新、關閉或重新開啟 lockfile 的 issue，回傳結論。
 * lockfile 是相對於 repo 根目錄的路徑；findings 是 gate 現在會擋下的每一筆
 * { id, package, severity, installedVersion, fixedVersion, fix, via }，同一個漏洞在同一個套件只能有一筆。tracker 來自 issueTracker。
 */
export async function syncLockfileIssue({ lockfile, runUrl, findings, tracker }) {
  const issue = findTrackedIssue(await tracker.list(), lockfile, issueKind);
  const previous = new Set((issue?.state ?? []).map(keyOf));
  const sorted = [...findings].sort((a, b) => (a.severity + a.id + a.package < b.severity + b.id + b.package ? -1 : 1));
  // 開立或重新開啟時列出全部，issue 被關閉後重開也要讓人知道還有哪些；其他時候只列新的
  const comment = !issue?.open
    ? buildComment('gate 會擋下的漏洞', sorted)
    : buildComment('新的發現', sorted.filter((finding) => !previous.has(keyOf(finding))));
  const summary = `重掃完成，${findings.length} 筆 gate 會擋下的漏洞`;

  return writeTrackedIssue({
    tracker,
    issue,
    open: findings.length > 0,
    unchanged: issue !== undefined && packState(findings) === packState(issue.state),
    comment,
    content: () => ({ title: titleOf(lockfile), body: buildBody({ lockfile, runUrl, findings: sorted }) }),
    summary,
  });
}
