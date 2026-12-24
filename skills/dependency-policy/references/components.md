# 共通元件

「引用」是專案只釘版本，邏輯留在中央 repo；「複製」是從 `templates/` 寫進專案，之後由專案維護。生態系與管道另有的元件在各自的參考檔。

## 元件

| 元件 | 方式 | 適用 | 內容 |
|---|---|---|---|
| Renovate 設定 | 複製外殼、引用 preset | 全部 | `templates/common/renovate.template.json` 寫成 `renovate.json`，規則見下方「Renovate」 |
| PR workflow | 複製外殼、引用 action | 全部 | `templates/common/pr.yml` 寫成 `.github/workflows/dependency-policy.yml`，規則見下方「PR workflow」 |
| 每週重掃 workflow | 複製外殼、引用 action | 全部 | `templates/common/rescan.yml` 寫成 `.github/workflows/dependency-policy-rescan.yml`，規則見下方「每週重掃」 |
| 確認重掃 workflow 已進入預設分支 | 手動清單，合併之後 | 開發分支或部署分支不是預設分支 | GitHub 只在預設分支執行 `schedule`，檢查的也是那裡的 lockfile 與例外清單，所以例外也要進預設分支。負責人：維護者 |
| 第一次重掃 | 手動清單，合併之後 | 全部 | 在 Actions 手動執行 `dependency-policy-rescan`，確認每個 job 都成功；查到漏洞時會開 issue。負責人：維護者 |
| repo 60 天沒有活動時的處理 | 手動清單，合併之後 | 公開 repo | GitHub 會停用排程，要手動重新啟用。負責人：維護者 |
| pre-push hook | 複製 | 選用，問維護者 | 內容由生態系參考檔提供。已有 pre-push 時保留原本的內容，加在它**成功結束之前**：結尾若是 `exit 0` 或 `exec`，加在那一行前面，否則永遠不會執行。專案用別的 hook 工具或自己的 `core.hooksPath` 時，照那個方式加，不安裝新工具，並記為偏離 |
| 導入 ADR | 複製 | 全部 | `templates/common/adoption-adr.md`，步驟 6 寫入 |
| `.claude/` 的 skill 不進 git | 修改 | `.agents/skills/dependency-policy` 與 `.claude/skills/dependency-policy` 都存在 | `.gitignore` 加上 `.claude/` 那份，規則見下方「`.claude/` 的 skill 不進 git」 |
| 描述舊流程的文件 | 修改 | 全部 | 計畫改變了人怎麼操作時，更新專案文件裡描述舊做法的段落，規則見下方「描述舊流程的文件」 |
| 移除 Dependabot 的升級設定 | 刪除檔案 | 有 `.github/dependabot.yml` | 升級統一由 Renovate 負責，兩邊都開會重複開 PR。維護者要保留時，手動清單加一項「決定何時移除」，合併之後，負責人是維護者 |
| `gate-bypass.yaml` | 不寫入 | — | 只在資料源中斷時由維護者手寫。計畫不列，導入 ADR 的範本已附上寫法的連結 |
| 安裝 Mend Renovate app | 手動清單，合併之後 | 全部 | 裝在 repo 的擁有者底下並選取這個 repo。mode 選「Scan and Alert」，不要用預設的「Scan Only」：Scan Only 不開 PR 也不建 Dependency Dashboard，PR workflow 與自動合併因此都不會運作，而且沒有任何錯誤訊息。有自動合併時，升級 PR 綠燈後要等 Renovate 下一次執行才會合併，時間不固定，可能超過一天；等不及時，維護者在 Dependency Dashboard 最下方勾選「Check this box to trigger a request for Renovate to run again on this repository」。負責人：擁有者帳號或組織的管理者 |
| 開啟 Dependabot alerts | 手動清單，合併之後 | 個人帳號的 repo；組織的 repo 問維護者是否已由組織統一開啟 | Renovate 靠它得知新的漏洞。只開 alerts，security updates 保持關閉。負責人：repo 的管理者 |

## Renovate

- 專案已有 Renovate 設定時改那一份：`extends` 加入中央 preset，並逐項列出和 preset 衝突的既有設定，由維護者決定移除或記為偏離。
- `__DEV_BRANCH__` 是維護者回答的開發分支。Renovate 只讀**預設分支**上的設定，所以開發分支不是預設分支時，手動清單加一項「確認 `renovate.json` 已進入預設分支」，合併之後，負責人是維護者。
- **自動合併至少要有一項驗證指令在 PR workflow 裡**（型別檢查、測試、build 任一），而且**每份 lockfile 各自判斷**：別的 lockfile 的測試不能證明這一份的升級沒問題。在計畫與導入 ADR 寫明哪些不自動合併與原因。
  - 全部都沒有、或維護者拒絕了 PR workflow：在最上層加 `"automerge": false`，會關掉 preset 的所有自動合併。
  - 只有部分 lockfile 沒有：每一份在 `packageRules` 加一條下方的規則。`groupName` 不能省：preset 把非 major 合成一個 PR，裡面只要有一項不自動合併，整個 PR 就不會自動合併。lockfile 在根目錄時，`matchFileNames` 改成列出它的 `package.json` 與每個 workspace 的 `package.json`。
- 開發分支同時是部署分支時，自動合併的升級會直接部署，在計畫裡說明。

```json
{
  "description": "__LOCKFILE_DIR__ 沒有驗證指令，升級由人合併",
  "matchFileNames": ["__LOCKFILE_DIR__/**"],
  "matchUpdateTypes": ["minor", "patch", "pin", "pinDigest", "digest"],
  "groupName": "non-major dependencies (__LOCKFILE_DIR__)",
  "automerge": false
}
```

## PR workflow

1. 把每個生態系的 `templates/<生態系>/pr-steps.yml` 接在 `# __PR_STEPS__` 的位置，取代那一行並對齊縮排。有多份 lockfile 時，`actions/cache` 與 `setup-node` 只留一份，每份 lockfile 各一個生態系入口、各自安裝與驗證；所有入口都排在 `setup-node` 之前。
2. 偵測到的驗證指令全部列進計畫，讓維護者勾選。先在乾淨的 checkout 裡各跑一次：原本就失敗的放進 workflow 會讓升級 PR 永遠紅燈，所以告訴維護者，由他選擇修好或不放。每個指令各用一個 step，失敗時看得出是哪一項；環境變數也只寫在需要它的那個 step。
   - **乾淨的 checkout**：維護者的工作目錄裡有被忽略的檔案（建置輸出、產生的型別、`.env`），CI 沒有，在那裡跑會漏掉問題。用 `git worktree add --detach <repo 以外的暫存目錄> HEAD` 建一份只有已 commit 檔案的 checkout，用生態系 PR 步驟裡的安裝指令安裝依賴，再跑驗證指令。不論成功、失敗或中途停下，最後都用 `git worktree remove --force <目錄>` 移除。不要在工作目錄裡清除或重裝，那會刪掉維護者的建置輸出與依賴。這份 checkout 還沒有步驟 4 要寫入的設定，也沒有維護者未 commit 的修改，所以只用來找出缺少的檔案；安裝本身失敗時，先照生態系參考檔的說明處理。
   - **只在乾淨的 checkout 失敗**：同一個指令再到工作目錄跑一次；那裡成功，就是缺了某個被忽略的檔案，在那裡也失敗的照「原本就失敗」處理。缺的檔案能用指令產生時，計畫在安裝與那個驗證指令之間加一個產生的 step，告訴維護者原因，並在乾淨的 checkout 裡照同樣的順序重跑確認；已知的情況列在生態系參考檔的「驗證指令」。缺的是機密或設定檔時，照下方第 3 項處理。
3. **這個 workflow 不引用正式環境的機密**，因為它執行的是還沒有人看過的第三方升級碼。指令需要機密或外部服務時，在計畫裡標出來，由維護者選擇拿掉或改用寫在 `env` 的假值，原因記入導入 ADR。能放進來的只有安裝私有套件的唯讀 token，規則見生態系參考檔。
4. 既有的 PR workflow 已經跑同樣的指令時，指出重複，由維護者決定留哪一邊。
5. **Actions 分鐘數**：跑 workflow 的 repo 是私人 repo 時，估算每月用量，寫進計畫，步驟 6 再寫進導入 ADR 的「Actions 分鐘數」，日後用來和實際用量比對。公開 repo 用標準的 GitHub-hosted runner 不計費，不用估算。有多個 remote 時逐個判斷，依擁有者分開估算，見 [multi-remote.md](multi-remote.md)。
   - **PR workflow 每次**：第 2 項在乾淨的 checkout 裡安裝依賴與跑驗證指令的時間，加上 gate 的時間（[估法](#gate-的耗時)）。計費以 job 為單位，不滿一分鐘算一分鐘，所以無條件進位到整分鐘。只算 gate 會低估好幾倍。安裝與驗證指令量的是本機的時間，CI 上可能不同，所以標為假設。
   - **PR workflow 每月次數**：升級 PR 每週約 1–3 個，加上人工 PR。Renovate rebase 或有人 push 到 PR 分支時會再跑一次；被 `cancel-in-progress` 取消的那次，已經跑掉的分鐘數照算。
   - **lockfile 重掃**：每份 lockfile 每次約 1 分鐘（只查漏洞，不安裝），每月 4–5 次。
   - 其他經 Actions 的 workflow（映像重掃、部署 gate、preview 部署）的每次分鐘數寫在各自的參考檔，逐項加進去。
   - 每項寫出每次的分鐘數、每月次數與每月合計，標明哪些數字是假設，再和擁有者方案的每月額度比較；查不到方案時問維護者。

## 每週重掃

所有專案都有 lockfile 重掃：每週在預設分支上檢查每一份 lockfile，gate 現在會擋下的漏洞寫進 issue，每份 lockfile 一張。它只用來通知，不計期限；Dependabot alert 可能很晚才出現，要升上層套件的 major 才能修時也不會有 Renovate 的修補 PR，沒有它的話，維護者只會從失敗的 check 發現漏洞。容器專案另外有映像重掃，見 [cloud-run-rescan.md](cloud-run-rescan.md)。

1. `# __RESCAN_JOBS__` 整行換成每個有範本的生態系的 `templates/<生態系>/rescan-jobs.yml`，對齊縮排。每個生態系一個 job，每份 lockfile 在它的 `matrix` 各一筆。
2. `# __IMAGE_RESCAN_JOB__`：容器專案換成 `templates/common/rescan-image-job.yml`，其他專案刪除這一行。
3. 沒有範本的生態系沒有 lockfile 重掃的 job，專案 ADR 的「重掃步驟」那一列決定怎麼做（[no-template.md](no-template.md)）。
4. 已經有這份 workflow 時（容器專案先前只有映像重掃），在原檔加上缺少的 job，既有的 job 保留原本的名稱。
5. 公開 repo 的 issue 任何人都看得到，內容是還沒修補的漏洞。lockfile 本來就公開，但 issue 把它們整理成清單，在計畫裡告訴維護者，由他決定要不要導入。

## gate 的耗時

gate 讓每次 PR workflow 與部署變長，時間主要看 lockfile 的套件數：

- **`npm` 入口**：安裝依賴（`npm ci`）、驗證簽章，再把 lockfile 的每個套件和 registry 上該版本的 metadata 比對，三者都隨套件數增加。比對只讀 metadata，不下載套件，這個平台沒有安裝的選用套件也一樣。
- **`container` 入口**：Trivy 檢查映像。
- **以映像執行 gate 的管道**（例如 Cloud Build）：每次 build 第一次用到 gate 映像時要拉取，後面的步驟沿用。

參考點（Cloud Build 預設機器，2 vCPU）：lockfile 有 979 個套件的 Next.js 專案，`npm ci` 只安裝其中 823 個。

- **`npm` 入口**（2026-12-24 實測 4 次，比對只讀 metadata）：約 90–135 秒，多數約 100 秒。拉取映像約 15 秒、`npm ci` 31–41 秒、簽章驗證 27–52 秒（多數約 28 秒）、和 registry 比對 12–17 秒。漏洞檢查約 3 秒（2026-12-17）。
- **`container` 入口**（2026-12-17）：22 秒。

兩個 gate 合計約 2–2.5 分鐘。Actions 上的 PR workflow 有一筆 gate 約 1 分鐘的紀錄，沒有對應的套件數。

估算時，數出 lockfile 的套件數，和參考點比較，寫成「約 N 分鐘」並標為假設。

## 描述舊流程的文件

1. 計畫裡每一個改變人怎麼操作的項目，例如 trigger 改讀 repo 的建置設定、換掉安裝指令、新增 pre-push hook、換成沒有 shell 的基底，各取出舊做法的關鍵字（trigger ID、被取代的指令、舊基底、`docker exec … sh` 等），在 `git ls-files` 裡的 `.md`、`.mdx`、`.rst`、`.txt`、`.adoc` 搜尋，排除 `.agents/`、`.claude/`。
2. 找到的段落各寫成一項修改。流程只改了一部分時（例如開發環境的 trigger 改了，正式環境的照舊），新舊做法分開寫。
3. 寫不出正確的內容（細節在 repo 以外、查不到）或維護者拒絕時，手動清單加一項「更新 <檔案> 的 <段落>」，合併之前，負責人是維護者。
4. 找到的是既有的 ADR 時不修改，它是當時的紀錄；在導入 ADR 的「決定」寫明它描述的流程已被取代。
5. 沒有找到時，在計畫第 2 部分寫明搜尋過的關鍵字。

## `.claude/` 的 skill 不進 git

同時裝給 Claude Code 與讀 `.agents/skills/` 的 agent（例如 Codex）時，`.claude/skills/dependency-policy` 是連到 `.agents/skills/dependency-policy` 的連結；Windows 上的 junction git 不認得，會把同樣的檔案 commit 第二份，換一台機器 checkout 就變成兩份各自升級。

1. **兩個目錄都存在**：只有 `.agents/` 那份進 git。`.claude/` 那份不論是連結還是目錄都不 commit，`npx skills install -a claude-code` 可以從 `skills-lock.json` 重建。
   - `git check-ignore -q --no-index .claude/skills/dependency-policy` 失敗（還沒忽略）時，計畫第 2 部分加一項「`.gitignore` 加上 `/.claude/skills/dependency-policy`」；已經忽略時，在第 2 部分寫明不用改。
   - `git ls-files .claude/skills/dependency-policy` 有輸出（已經被 git 追蹤，例如之前 commit 了兩份）時，不論 `.gitignore` 有沒有忽略，手動清單加一項「執行 `git rm -r --cached .claude/skills/dependency-policy` 後 commit」，合併之前，負責人是維護者。這個指令只從 index 移除，不刪工作目錄裡的檔案；`.gitignore` 不會讓 git 停止追蹤已經追蹤的檔案。
2. **只有其中一個存在**（例如只裝給 Claude Code）：它就是唯一的一份，照原樣 commit，不加 `.gitignore`。
3. 步驟 6 回報的 commit 清單寫出具體路徑：`skills-lock.json`，加上進 git 的那一份 skill 目錄。忽略了 `.claude/` 那份時，提醒維護者：其他人 clone 之後要執行 `npx skills install -a claude-code`，Claude Code 才找得到 skill。

## 代入值

範本裡的 `__名稱__` 在寫入時代入，只查用得到的；計畫裡寫出查到的版本，SHA 可以先寫成 `<SHA>`。查不到就停下來告訴維護者，不用記憶中的值。

| 代入值 | 內容 |
|---|---|
| `__VERSION__` | 規則版本，見 SKILL.md |
| `__SHA__`、`__TAG__` | 依同一行的 `uses:` 各自查詢，見下方 |
| `__GATE_IMAGE__` | gate 映像，見下方 |
| `__DEV_BRANCH__` | 開發分支 |
| `__PR_STEPS__`、`__DEPLOY_STEPS__`、`__RESCAN_JOBS__` | 整行換成生態系的步驟範本 |
| `__IMAGE_RESCAN_JOB__` | 見上方「每週重掃」 |

生態系與管道專用的代入值寫在各自的參考檔。

**action**：`rbmp-taiwan/dependency-policy/…` 的 tag 是 `__VERSION__`；其他 action 用最新的正式版 tag（`gh api repos/<owner>/<repo>/releases/latest --jq .tag_name`）。再查 tag 對應的 commit：

```sh
git ls-remote https://github.com/<owner>/<repo> "refs/tags/<tag>" "refs/tags/<tag>^{}"
```

有 `^{}` 那一行就用它的 SHA，沒有就用唯一的那一行。專案已經用 SHA 釘住同一個 action 時，沿用專案的版本。專案原有、只釘 tag 的 action 不用動，Renovate 會開 PR 釘成 SHA。

**gate 映像**：`ghcr.io/rbmp-taiwan/dependency-policy-gate:__VERSION__@<digest>`，digest 是這個指令輸出的最上層 `digest`（`manifests` 裡的不是）：

```sh
docker buildx imagetools inspect ghcr.io/rbmp-taiwan/dependency-policy-gate:__VERSION__ --format '{{json .Manifest}}'
```

映像只有 linux/amd64。
