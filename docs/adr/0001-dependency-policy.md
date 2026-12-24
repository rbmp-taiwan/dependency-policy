# 依賴政策

**Status**: accepted

**適用對象**：用導入 skill `dependency-policy` 導入的專案，由各專案維護者自行導入。

**兩層結構**：這份 ADR 是跨生態系的政策。每個生態系的具體做法各寫一份生態系 ADR，並回答第 12 節列出的項目。目前只有 npm（[0002](0002-dependency-policy-npm.md)）。

## 背景

- 大多數 repo 直接 push，不開 PR。
- 私人 Free repo 沒辦法讓 GitHub 強制「CI 綠燈才合併」。
- 部署管道有四種，都要支援：
  - Vercel（經 Actions）
  - Cloud Build → Cloud Run
  - Actions → Cloud Run
  - Actions → SSH 到 VM

所以 PR 檢查擋不住所有人。唯一每個專案都有、每次上線都會經過的地方，是部署管道。

工具只用免費或開源的。組織已經付費的 GitHub 方案功能可以用。

## 決定

### 1. 範圍

- **涵蓋**：每一份 lockfile 涵蓋的依賴，prod 和 dev 都算。monorepo 的 workspace 由同一份 lockfile 的 gate 涵蓋。
- **容器專案另外涵蓋**：runner 映像的 OS 套件，以及語言 runtime。
- **不涵蓋**：
  - 資料庫伺服器、builder stage 的映像。
  - 把套件發布到 registry。這是發布，不是部署。
  - 還沒有生態系 ADR 的生態系。導入時逐項決定，寫成專案自己的 ADR（第 12 節）。

### 2. 門檻與修補時限

- **門檻**：high 和 critical 一律擋下。moderate 以下不擋，只追蹤（看掃描器的輸出與 Dependabot alerts）。
- **計時模型：看到就擋，用例外換時間。**
  - gate 一看到 high 以上就失敗，不依發布日計算寬限期。
  - 要繼續部署，就得加一筆有到期日的例外。
  - 時限從**加入例外那天**起算：critical 7 天，high 30 天。
  - 不用 advisory 的發布日起算，因為下面三種情況發生時，寬限期在發現之前就已經用掉了：
    - 嚴重度事後調高。
    - 資料庫晚收錄。
    - 新加入的依賴本來就帶著舊漏洞。
- **已上線的映像**：時限從映像重掃**第一次發現**那天起算，時限和上面相同。逾期時在追蹤 issue 留 comment 提醒，每筆一次，不另外強制（第 9 節）。重掃每週一次，所以發現最多晚一週；時限從發現那天起算，不會因此被吃掉。

### 3. 例外清單

**清單依範圍分工，不重疊：**

| 清單 | 涵蓋 | 定義在 |
|---|---|---|
| 每個生態系一份（npm 是 `audit-ci.jsonc`） | 該生態系的依賴 | 生態系 ADR |
| `.trivyignore.yaml`（只有容器專案有） | runner 映像的 OS 套件；runtime 的條目另外加 `purls: [pkg:generic/<runtime>]` | 本節 |

- 同一個漏洞只會出現在一份清單裡。
- runtime 的條目放在 `.trivyignore.yaml`，不另開清單：驗證腳本不用多支援一種格式，而且 Trivy 日後如果能偵測這些 runtime，條目可以直接沿用。
- 比對由 gate 自己做，不把這份檔案交給 Trivy。`pkg:generic/<runtime>` 的條目只給 runtime 檢查用，不會放行 OS 套件；其他條目只用在 OS 套件，不會放行 runtime。
- OS 的條目不寫 `purls` 時，放行該 ID 影響的所有 OS 套件；寫了就只放行相符的套件，例如 `purls: [pkg:deb/debian/apt]`。比對方式和 Trivy 相同，沒寫版本就不限版本。

**每筆例外的必填欄位**（每個清單用自己格式的欄位名稱，對應寫在定義它的地方）：

| 欄位 | `.trivyignore.yaml` |
|---|---|
| ID | `id`（CVE；runtime 沒有 CVE 時用該 runtime 官方的 ID） |
| 理由 | `statement` |
| 嚴重度 | `severity`（`high`／`critical`） |
| 起算日 | `added` |
| 到期日 | `expired_at`（YAML 日期，**不加引號**；加了引號的話，直接用 Trivy 讀這份檔案時會整個中止） |

嚴重度由加例外的人自己填，不連網核對。

**驗證腳本**以清單為單位執行，排在讀這份清單的掃描器之前。清單不存在時直接通過。以下任一情況就失敗：

- 缺少任一必填欄位，或理由是空的；
- 日期無法解析；
- 起算日在未來，否則等於拿到比時限更長的放行。容許到 UTC 的明天，因為維護者的時區可能比 UTC 早；
- 到期日超過「起算日 + 時限」（critical 7 天、high 30 天）；
- 有例外已經過期。這是為了逼人刪除或續期，不讓失效的條目留在檔案裡。只有每週重掃不因此失敗（第 9 節）；
- `.trivyignore.yaml` 的 `expired_at` 加了引號；`purls` 格式不對、`pkg:generic/` 後面不是支援的 runtime 名稱（目前只有 `node`），或同一筆同時列出 runtime 與 OS 套件；有上表與 `purls` 以外的欄位。打錯的欄位如果被略過，放行範圍會比作者以為的大；打錯的 runtime 名稱則不會套用到任何檢查；
- 生態系 ADR 另外列出的格式檢查。

**續期**：只在上游還沒出修補時才續期。

- 把起算日改成續期當天，重新套用同樣的時限。
- 理由欄補上「上游未修補」和追蹤連結。
- 前一期的紀錄留在 git 歷史裡。

### 4. gate 的位置

| 位置 | 是否必要 | 跑什麼 |
|---|---|---|
| **部署管道** | **必要** | 每個生態系的入口；容器專案另外跑 `container` 入口 |
| PR | 有 Renovate 的開發 remote 必要（第 6 節） | 生態系入口，加上維護者確認的型別檢查、測試、build |
| pre-push | 選用，由維護者決定 | 生態系 ADR 指定的輕量檢查 |
| 排程 | **必要** | 每週重掃（第 9 節）：每份 lockfile 的 lockfile 重掃，跑生態系入口的重掃步驟；容器專案另外有映像重掃，跑 `container` 入口 |

**入口**：中央 repo 為每個入口提供兩種形式，給 Actions 用的 composite action 和給 Cloud Build 用的 gate 映像（第 10 節）。

- **生態系入口**：每個生態系一個，以名稱命名（例如 `npm`）。對一份 lockfile 依序執行：
  1. 驗證該生態系的例外清單與 `gate-bypass.yaml`
  2. 生態系 ADR 定義的步驟

  lockfile 重掃用同一個入口的重掃模式，只跑生態系 ADR 定義的重掃步驟（第 9 節）。
- **`container` 入口**：對一個已經 build 好、還沒 push 的映像依序執行：
  1. 驗證 `.trivyignore.yaml` 與 `gate-bypass.yaml`
  2. Trivy（釘版本與 digest）：
     - 先用 `--download-db-only` 下載漏洞 DB，再用 `--skip-db-update` 掃描。只有前者失敗才可能算讀不到 `trivy-db`；掃描失敗一律不能繞過。
     - 下載失敗時，Trivy 的結束碼與訊息開頭都一樣，所以 gate 依列出的原因判斷：HTTP 5xx、429、registry 回報暫停服務、DNS 或連線失敗、回應不是 JSON，算讀不到。其他一律不能繞過，例如 401、403、404、憑證錯誤、本機磁碟或權限的問題，以及沒看過的訊息。
     - 下載卡住時 Trivy 不會自己結束，所以 gate 計時，逾時就強制中止，算讀不到。
     - 掃描用 `--pkg-types os --ignore-unfixed --severity HIGH,CRITICAL --image-src docker --exit-code 10`，只看 Docker daemon 上的映像。Trivy 預設有漏洞也以 0 結束，自己出錯則是 1，所以要指定別的結束碼才分得開。
     - gate 讀 JSON 報告，自己套用 `.trivyignore.yaml` 的例外，剩下任何一筆就擋下。
     - 專案的 `trivy.yaml`、`.trivyignore` 與 `TRIVY_*` 環境變數都不採用，它們能讓有漏洞的映像回報 0 筆。
     - 映像裡找不到 OS 套件（例如 `FROM scratch`、Trivy 不支援的 OS）時擋下，因為 Trivy 這時照樣回報沒有漏洞。OS 已停止支援時只印警告。
  3. runtime 檢查（第 8 節），有指定 `runtime` 時才執行

  第 2、3 步都跑完才擋下，一次列出所有問題。其中一步讀不到資料源或出錯時，另一步查到的漏洞仍會列出，結果一樣是擋下。

**各管道插入的方式**（每條管道都要在部署步驟之前）：

- **Vercel（經 Actions）**：
  - 先跑生態系入口，再 `vercel build`，最後 `vercel deploy --prebuilt`。
  - 不能讓 Vercel 在遠端重新 install 和 build，否則 gate 檢查的不是實際上線的那一份。
  - Vercel 的 Git integration 一定要斷開。實測發現它會繞過 Actions gate，自行部署。
- **Cloud Build → Cloud Run**：
  - trigger 讀 repo 裡的 `cloudbuild.yaml`，不用 inline YAML。
  - 在 Build 之前跑生態系入口，Build 與 Push 之間跑 `container` 入口。
- **Actions → Cloud Run**：在同一個 job 裡，build 之前跑生態系入口，build 與 push 之間跑 `container` 入口。
- **Actions → SSH 到 VM**：
  - SSH 步驟之前跑生態系入口。
  - VM 必須部署 gate 檢查過的那個 commit（`github.sha`），不能自己 `git pull` 最新版。

掃描器和驗證腳本**不放進 Dockerfile 的 `RUN`**。Docker 的 `RUN` cache 只比對指令字串，新 advisory 出現或例外到期時，cache 會沿用上次「通過」的結果。

**讀不到外部資料源時：fail closed。** 每個入口讀取的資料源都有一個固定的 `source` 名稱，規則一致，runtime 檢查也不例外。`container` 入口的資料源：

| `source` | 資料源 |
|---|---|
| `trivy-db` | Trivy 的漏洞 DB |
| runtime 的資料源 | 由生態系 ADR 定義（npm 是 `node-security-wg`） |

生態系入口的資料源也由生態系 ADR 定義。

- 每次讀取先自動重試（例如 3 次，指數退避）。重試後仍讀不到，該步驟就失敗，不部署。
- **緊急繞過**：維護者 commit 一份 `gate-bypass.yaml` 進 repo。檔案不存在就是沒有繞過，平常不需要這份檔案。
  - 放在執行 gate 的目錄（通常是 repo 根目錄），最外層是清單。
  - 每筆的欄位：`source`（已定義的名稱之一）、`reason`、`owner`、`added`、`expires`，全部必填。
  - 驗證腳本檢查：`expires - added` 不超過 **3 天**；有過期的紀錄就失敗。日期的規則和第 3 節相同。
  - 可以續期：再 commit 一次，`added` 改成當天。每次續期都留下一個 commit，所以不限次數。
  - 只有確定是讀不到資料源時才能繞過。無法判斷原因的失敗，以及安裝失敗，一律不能繞過。
  - 測試可以用環境變數縮短逾時，縮短時印在 log。任何一次讀取因此逾時，就不套用繞過紀錄，否則環境變數加上已有的紀錄就能放行有漏洞的部署。
  - 繞過只在讀不到時生效。有有效紀錄時，步驟仍然照常讀取：讀得到就照常檢查、該擋就擋；讀不到才放行，並在 log 印出套用的那一筆。
  - 繞過的紀錄就是那個 commit 和這份檔案，沒有額外通知。
- 繞過放在獨立的檔案，不放進例外清單：繞過的對象是資料源，不是漏洞 ID，而且同時影響多個入口。
- **不用環境變數或 Cloud Build substitution 當開關**：手動執行 trigger 時填的 substitution 不會留在 git 或 GitHub，gate 映像也沒有 token 可以自己留紀錄。
- **各位置的行為**：
  - 部署 gate 和 PR 都用同一個入口，所以都會讀 `gate-bypass.yaml`，只採用和自己有關的 `source`。PR 遇到中斷時，等資料源恢復後重跑即可。
  - pre-push 不讀這份檔案；需要時用 `git push --no-verify` 略過。
  - 每週重掃不理會這份檔案（第 9 節）。
- 現實上，registry 全面中斷時安裝本身就會失敗；GitHub 中斷時 Actions 管道也跑不了。所以繞過主要用在 Cloud Build 管道遇到單一資料源中斷的時候。每個資料源都允許繞過，因為它們是不同的 endpoint，可能只壞其中一個。

### 5. 供應鏈防護

每個生態系 ADR 都要用該生態系原生的機制，逐項做到下列四件事，或明確寫下放棄的原因：

- **冷卻期**：新版本發布滿一段時間才能安裝，天數和 Renovate 的冷卻期對齊（第 6 節）。
- **安裝腳本防護**：預設不執行依賴的安裝腳本，需要的逐一列入允許清單。
- **來源限制**：不允許從 git、任意 URL 等 registry 以外的來源安裝。
- **簽章或來源證明驗證**：registry 有提供時，在 gate 裡驗證。

原生機制做得到時，不另外裝工具。

### 6. 升級

- **升級 PR 用 Renovate**（免費的 Mend Community Cloud）。專案的 `renovate.json` 引用中央 preset。
- **Dependabot 只開 alerts**，作為 Renovate 開修補 PR 的訊號，不是通知來源。security updates 和 version updates 都不開。
  - 組織用 org 層級的 security configuration，一次為所有 repo 開啟。
  - 個人帳號下的 repo 要逐一開啟。
  - 這條路不保證有修補 PR（實測）：
    - Dependabot alert 可能比 gate 的掃描器晚出現。實測時 advisory 經 GitHub 審核後約 6 小時，gate 已經擋下，alert 還沒有出現。
    - Renovate 的修補 PR 只能在既有的版本範圍內更新間接依賴。要升上層套件的 major 才能修時，不會有修補 PR。
    - 這兩種情況下，Dependabot 與 Renovate 都不會通知維護者，只有 PR workflow 或部署 gate 會失敗。
  - 通知由 lockfile 重掃負責（第 9 節）。修補要升上層套件的 major 時由維護者人工處理，因為常要改程式或測試（實測 jsdom 31 要修測試斷言）；等不及時照第 3 節加例外。
- **preset 的規則**：
  - `config:best-practices`，包含 Dockerfile 基底映像與建置設定（例如 `cloudbuild.yaml`）裡映像的 digest 釘選。
    - 例外：npm 不採用它對 devDependencies 的範圍釘選（`pin`）。Renovate 不對 `pin` 套用冷卻期（Renovate 45 實測），釘到的版本如果未滿冷卻期，npm 會拒絕安裝，整個非 major 的 PR 都開不出來（0002 §4）。
  - 每個生態系的 `minimumReleaseAge` 和該生態系套件管理器的冷卻期對齊（生態系 ADR）。bot 的冷卻期如果比較短，提出的版本套件管理器會拒絕安裝。
  - Docker 的 digest 更新不設冷卻期。Docker Hub 重推 tag 時會重設時間戳，長冷卻期會讓 digest 更新一直卡住。
  - 中央元件的三處引用也不設冷卻期，原因見第 11 節。
  - patch、minor、digest（含 `pinDigest`）在冷卻期過後、PR workflow 綠燈時自動合併（自動合併的條件見下文）。`pin` 也會自動合併，但不經過冷卻期。
  - 非 major 的升級每個 repo **每週合成一個 PR**（`groupName` 加 `schedule`，例如每週一早上）。安全修補照 Renovate 預設，不受 schedule 限制。
  - Docker digest 更新不會標成安全更新，所以也照每週的 schedule，最長約等 7 天。部署 gate 因為 OS 套件或 runtime 擋下、等不到下週時，維護者從 Renovate 的 Dependency Dashboard 勾選「Awaiting Schedule」裡的那一項，立即開出 PR（實測約 1–2 分鐘）；或照第 3 節加例外。
  - major 各自開 PR，由人工合併。
  - 關閉 `config:best-practices` 預設啟用的 lock file maintenance。Renovate 不能把它和其他升級合成同一個 PR，每個 repo 每週會多一個 PR。代價是間接依賴的一般更新較慢；high 以上的漏洞仍由 gate 擋下。
  - `automergeType: "pr"`、`platformAutomerge: false`：由 Renovate 確認所有 check 都成功後才合併，不依賴 GitHub 的 branch protection。管理者仍然可以手動合併紅燈的 PR，這個漏洞由部署 gate 補上。
    - 代價是只有 Renovate 執行時才會合併（實測）。check 變成綠燈不會觸發 Renovate，要等它下一次執行。Mend Community Cloud 的執行時間不固定，實測曾經超過一天沒有執行。等不及時，維護者在 Dependency Dashboard 手動觸發。分支在等待期間被重建的話，要從頭再等一次。
- **PR workflow**：有 Renovate 的開發 remote 一律加一個，Renovate 只在它綠燈時自動合併。
  - 觸發只用 `pull_request`，不加 `push`：大多數 repo 直接 push，加了只會浪費分鐘數。人工開的 PR 也會跑。
  - 一定要跑每個生態系的入口。
  - 另外跑專案自己的型別檢查、測試、build，由維護者在導入時確認。生態系 ADR 可以指定沒有 script 時的預設指令。
  - **絕不接觸正式環境的機密**。Renovate 的分支開在同一個 repo、讀得到 secrets，而這個 workflow 檢查的正是第三方升級碼。build 需要機密或資料庫時，拿掉 build 或改用假值，原因寫進導入 ADR。
  - 設 `concurrency` 加 `cancel-in-progress`，並快取套件。
  - 私人 repo 的 Actions 分鐘數由 PR workflow、每週重掃與經 Actions 的部署 gate 共用，導入時要估算是否在方案額度內。
- **自動合併的條件**：PR workflow 至少要跑型別檢查、測試、build 其中一項。三項都沒有時，綠燈只代表 gate 通過，等於 `ignoreTests: true`，所以這種專案設 `automerge: false`，升級 PR 一律人工合併，並寫進導入 ADR。之後補上驗證指令，重跑 skill 就會開回自動合併。
  - 有多份 lockfile 時，每份各自判斷：沒有驗證指令的那一份另開 PR、人工合併，其他照常自動合併。
- **既有漏洞會讓所有 PR 一起卡住，這是可以接受的。** 掃描器查整棵依賴樹，和這次升級無關的 high 以上漏洞也會讓 PR 紅燈。部署 gate 本來就會被同一筆漏洞擋住，所以不另外比對「這次新增的漏洞」。
- **基準分支**：用 `baseBranchPatterns` 指向專案實際的開發分支。
- **不在 GitHub 端強制「CI 綠燈才合併」當作硬擋**。付費方案上有走 PR 的 repo 可以另外加 branch protection。

### 7. 冷卻期與 critical 的手動繞過

- **預設等冷卻期過。**
  - 修補版本未滿冷卻期時，Renovate 不會開 PR。版本滿期後，Renovate 會自動開出修補 PR。
  - Renovate 預設讓安全修補略過冷卻期，所以 preset 必須在 `vulnerabilityAlerts` 裡明設 `minimumReleaseAge`。只設一般的 `minimumReleaseAge` 對安全修補無效。
  - 這段期間要部署，就照第 3 節加一筆例外。
- **critical 可以手動繞過**，只在維護者判斷不能等的時候，而且只針對 advisory 指定的修補版本。指令由生態系 ADR 定義，只在這次指令上用，不寫進設定檔。
- **繞過時的紀錄**：lockfile 的 diff 要人工看過；commit 訊息或 PR 標題要寫上 advisory ID 和「bypass min-release-age」。不另外建清單。
- **不採用** Renovate 的 `minimumReleaseAgeExcludeSecurityUpdates`。它會讓所有安全修補自動略過冷卻期，和「預設等冷卻期過」衝突。

### 8. 容器專案

- **runner 基底映像**：
  - 優先用 distroless 這類不帶 shell 和套件管理器的精簡映像；每個生態系 ADR 指定具體的映像。
  - 所有 `FROM` 和 Trivy 映像都釘 digest。
  - runner 需要 shell 時（`CMD`／`ENTRYPOINT` 用 shell、healthcheck、啟動腳本），導入時逐案決定：改寫啟動方式、改用其他基底，或先留在原本的基底，把漏洞列入例外。
  - 換基底要和 gate 同時上線。
- **Cloud Build 步驟的映像**也釘 digest：這些步驟拿得到 Cloud Build SA 的權限。導入 skill 新寫的步驟在寫入時就釘上，之後由 Renovate 更新；專案原有的步驟交給 Renovate 釘選。
- **Trivy**：
  - 只掃 OS 套件（`--pkg-types os --ignore-unfixed`）。依賴由各生態系入口負責；打包進 bundle 的依賴 Trivy 也看不到。
  - Trivy 在 2026-03 發生過供應鏈事件（GHSA-69fq-xp46-6x23），所以映像一律釘 digest，Action 一律釘 commit SHA。版本與 digest 只寫在 `scripts/trivy.Dockerfile`，gate 執行前會檢查 Trivy 的版本和它一致。
- **runtime 檢查**：Trivy 偵測不到用 tarball 安裝的語言 runtime 時，由生態系 ADR 定義一步自寫的檢查：
  - 在 build 出的映像裡讀出 runtime 版本，比對該 runtime 官方的漏洞資料，high 以上就擋。
  - 套用 `.trivyignore.yaml` 裡 `pkg:generic/<runtime>` 的例外。
  - 只靠 Renovate 的 digest PR 不夠：digest PR 不會標示是安全更新，沒合併就什麼都擋不住。gate 擋下時，修法通常就是合併 Renovate 的 digest PR。

### 9. 每週重掃

部署 gate 只看得到部署或 PR 當下的漏洞。每週重掃依排程重新檢查已經在 repo 裡或已經上線的內容，結果寫進持續更新的追蹤 issue。分成兩種：

| | 映像重掃 | lockfile 重掃 |
|---|---|---|
| 適用 | 容器專案 | 所有專案 |
| 檢查 | 每個 Cloud Run 服務正在接流量的映像 | 預設分支上的每一份 lockfile |
| issue | 每個服務一張 | 每份 lockfile 一張 |
| 期限 | 從第一次發現起算（第 2 節），逾期時提醒 | 不計期限，只用來通知 |

**兩種共通的規則**：

- **排程**：每週一次，用 GitHub Actions 的 `schedule`，兩種放在同一個 workflow、同一個 schedule，放在維護者平常看的 repo。原本用 Cloud Build 部署的專案也一樣放在 Actions。
  - schedule 永遠在 repo 的預設分支上執行，所以讀的是預設分支上的例外清單與 lockfile。
- **通知**：只用 GitHub 原生通知。
  - 有新的發現時留 comment，因為只改內文不會送出通知。
  - 已經沒有發現時，自動關閉 issue；之後又出現新的發現，就重新開啟。還有發現時，被人手動關閉的 issue 也會重新開啟。
  - 過期的例外視為無效，對應的漏洞照常列入 issue，工作不因此失敗。其他格式錯誤（第 3 節列出的其他情況）仍讓工作失敗。部署 gate 與 PR 不變，遇到過期的例外就失敗。
  - 查到漏洞時工作仍然成功，由 issue 通知。失敗只代表這次重掃沒有完成。
- **狀態只存在 issue 裡**，不另設儲存空間：
  - 存在內文最後的隱藏註解，帶有檢查碼。表格只供閱讀，被改過會在下次重掃時恢復。
  - issue 用標題或隱藏註解裡的名稱辨認（映像重掃是服務名稱，lockfile 重掃是 lockfile 的路徑），已關閉的也會找。不用 label，所以可以自由加減 label。兩種重掃的標題與隱藏註解不同，不會互相誤認。
  - 標題與隱藏註解只剩一個時，仍然找得到：標題會恢復；隱藏註解被刪掉或改壞時工作失敗，issue 不變動，由人從 issue 的編輯紀錄還原。要放棄紀錄時，刪除那張 issue。兩個都完全清掉就認不出來，會另外開一張。
  - 只採用同一個 token 身分開立的 issue，否則任何能開 issue 的人都能假造紀錄。
  - 同一張 issue 的重掃不能同時執行，否則可能重複開立；重掃 workflow 要設 `concurrency`。
- **取資料失敗**（GitHub、advisory、Trivy DB、registry）時，工作直接失敗，issue 不變動，由 Actions 原生的失敗通知提醒。重掃不理會 `gate-bypass.yaml`：它不擋任何部署，失敗本身就是要提醒的事。

#### 映像重掃（只限容器專案）

- **掃描內容**：
  - 掃專案每個 Cloud Run 服務（dev 也算）目前接流量的那個 revision 的映像 digest。
  - 跑的是 `container` 入口，檢查內容和例外清單都和部署 gate 相同。
- **內文**保持最新的完整清單：CVE、套件、修補版本、第一次發現的日期、期限。超過 GitHub 的長度上限時，只列出期限最近的，其餘見工作的 log。同一個漏洞影響多個套件時，每個套件各算一筆。
- **逾期**：期限當天 00:00（UTC）起算逾期，和例外的到期日相同。逾期時留 comment 提醒，**每筆只提醒一次**，之後只在內文標示；每週重複會讓人忽略通知。嚴重度改變使期限跟著改變時，依新的期限再提醒一次。
- **第一次發現日**存在隱藏註解裡：
  - 漏洞還在就不變，有例外的期間也一樣，所以例外到期後不會重新起算。從來沒有開過 issue 時沒有地方保存，從例外失效後第一次列入的那天起算。
  - 重掃完成並確認漏洞已經消失，就算修補完成；之後再出現是新的發現，從再出現那天起算。
  - 刪除 issue 就是放棄紀錄，從下次重掃重新起算。
- **漏掉檢查範圍**：issue 記錄這個服務檢查過的範圍（OS 套件、runtime）。重掃 workflow 漏填 `runtime` 時，沒檢查不等於已經修補，所以：
  - 先前的 runtime 發現照原樣保留，包括第一次發現日；期限照算，逾期照樣提醒。
  - 開著的 issue 不關閉，就算檢查過的範圍都沒有發現。
  - 內文與 log 標明這次沒有檢查哪個範圍，工作不因此失敗。
  - 確定不再檢查 runtime 時，刪除那張 issue，從下次重掃重新起算。
- **GCP 權限**：
  - 用 GitHub Actions 的 WIF pool。每個專案一個專用的唯讀 SA，權限只有 `run.viewer` 和映像所在 AR repository 的 `artifactregistry.reader`。
  - 用 `principalSet://…/attribute.repository_id/<repo ID>` 綁到該 repo。
  - provider 的 `attributeCondition` 明列允許的 repo，也用數字 ID。不用名稱，因為 repo 或帳號刪除、改名後，別人可以註冊同樣的名稱來冒用。不用 `repository_owner`，因為有個人帳號下的 repo。
- Vercel 與 VM 管道沒有映像，不需要映像重掃。

#### lockfile 重掃（所有專案）

- **掃描內容**：預設分支上的每一份 lockfile。不另外 checkout 開發分支：開發分支與 Renovate 的分支由 PR workflow 檢查。
- **只跑生態系 ADR 定義的重掃步驟**（第 12 節），不跑完整的生態系入口。安裝、簽章與來源的檢查只在 lockfile 改變時結果才會變，部署 gate 與 PR 已經做過；會隨時間改變的是 advisory 與例外的到期日。
- **內文**列出 gate 現在會擋下的每一筆：advisory ID、套件、嚴重度、修補版本、修補方式（例如要升到哪個版本的上層套件）、經由哪個直接依賴帶進來。有效的例外不列入。
- **comment**：開立與重新開啟 issue 時列出全部，包括被人關閉、發現卻沒有變的 issue；其他時候只列新的發現。
- **不存第一次發現日、不計期限、沒有逾期提醒**：lockfile 的漏洞由 gate 當場擋下，期限從加入例外那天起算（第 2 節）。隱藏註解只存上次列出了哪些漏洞，用來判斷有沒有新的發現。
- **job 的權限**只有 `contents: read` 與 `issues: write`，不需要 GCP。
- 依賴的新 CVE 由 lockfile 重掃通知。Dependabot alert 不保證及時出現，要升上層套件的 major 才能修時也沒有 Renovate 的修補 PR（第 6 節）。

### 10. 中央 repo

- **位置**：`rbmp-taiwan/dependency-policy`，**公開**。以下全部放在這裡：
  - 這份 ADR 和每份生態系 ADR
  - 驗證腳本、runtime 檢查
  - composite action（每個生態系一個，加上 `container`）
  - gate 映像的原始碼
  - Renovate preset
  - 導入 skill `dependency-policy`
- **設成公開的原因**：
  - 有導入專案的開發 remote 在個人帳號下，跨 owner 讀不到 org 私人的 preset 和 action。
  - 私人 repo 的 Actions 要另外開放存取。
  - 私人 repo 的 skill 安裝要設定憑證。
  - Mend 託管版跨 owner 讀不到私人 preset。
  - 這裡沒有機密，公開沒有損失。
- **開發與追蹤分開**：程式碼只在這個公開 repo 開發，不另設私人副本再同步。issue、spec 和組織內部的盤點放在私人的 `rbmp-taiwan/dependency-policy-internal`；公開 repo 關閉 issue。
- **建立前提**：org 的成員權限要允許建立公開 repo 和公開套件，由 org admin 確認；不允許時由 admin 建立。
- **gate 映像**：
  - 由中央 repo 的 Actions 在打 tag 時 build，用 `GITHUB_TOKEN` 推到 `ghcr.io/rbmp-taiwan/dependency-policy-gate`，並設成公開。
  - 推送之前，映像自己也要通過 `container` gate（包含 Node runtime 檢查）。
  - 已經發布的版本不覆寫；無法確認版本是否存在時不推送。
  - 一個映像包含所有入口，以子命令區分。
  - 各專案以 `:vX.Y.Z@sha256:…` 引用。
  - Cloud Build 如果無法匿名拉取 GHCR，改用 Artifact Registry 的 remote repository 代理。
- **引用與複製**：
  - 會執行的邏輯由專案**引用**中央版本：action、gate 映像、preset。驗證腳本在 action 和映像裡執行。
  - 專案自己的資料和接線由導入 skill **複製**進專案：例外清單、生態系的設定檔、`cloudbuild.yaml` 與 workflow 裡的 gate 步驟、pre-push hook、重掃 workflow、導入 ADR。
- **搬家**：中央 repo 由 org 持有，不依賴個人帳號。日後如果要搬家：
  - 發一個 major 版本，由 Renovate 為各專案開 PR 改引用。
  - GHCR 映像和 `github>` preset 不保證會自動轉址，所以不能指望舊的引用繼續有效。

### 11. 規則版本

- **專案套用哪一版規則，只看釘住的 tag。** 有三處，都釘在同一個 tag：
  - action：`@<sha> # vX.Y.Z`
  - preset：`#vX.Y.Z`
  - gate 映像：`:vX.Y.Z@sha256:…`
- 整套規則（所有生態系）共用一組 tag。
- Renovate 把三處的升級合成一個 PR（只有離線 dry-run 的結果，見「實作的驗收項目」第 2 項）。從 pre-release 版本升級時不會：Renovate 只完整升級 action，preset 與 gate 映像可能停在舊版。所以從 pre-release 換版本時，要用新的 tag 重新安裝 skill 並重跑，把三處對齊。導入 ADR 記錄導入時的版本，重跑 skill 時在同一行加上或更新最近一次重跑的版本；不另外放版本標記檔。
- **semver 的意義**：
  - **major**：
    - 判斷：已導入的專案需要更改複製進來的檔案，或者現有專案的 gate 可能開始失敗（新的檢查、更嚴的門檻）。中央 repo 搬家也算。
    - 處理：由人工合併，PR 附遷移說明，維護者更新 skill 後重跑。
  - **minor**：新增功能，不影響現有專案。新增一個生態系也算 minor。
  - **patch**：修正錯誤。
  - minor 和 patch 併進每週的 PR，符合自動合併條件時自動合併（第 6 節）。和其他依賴不同的是**不設冷卻期**：
    - Renovate 查不到 GHCR 映像的發布時間。三處都設冷卻期，gate 映像的升級會永遠卡住；只設 action 和 preset，三處的版本會錯開。
    - 這些元件由中央 repo 自己發布，不是第三方套件。

### 12. 生態系

**生態系 ADR** 放在中央 repo，每個生態系一份，要回答：

- 生態系入口的步驟與掃描器，以及它讀取的資料源 `source` 名稱（第 4 節）
- 例外清單的檔案、格式、欄位對應與額外的格式檢查（第 3 節）
- 第 5 節的四項供應鏈防護
- Renovate 的冷卻期設定（第 6 節）
- critical 手動繞過冷卻期的指令（第 7 節）
- pre-push 跑什麼（第 4 節）
- PR workflow 沒有 script 時的預設驗證指令（第 6 節）
- lockfile 重掃的重掃步驟：生態系入口的重掃模式跑哪些步驟、略過哪些（第 9 節）
- 容器專案的 runner 基底映像與 runtime 檢查（第 8 節）

**還沒有生態系 ADR 的生態系**：導入時偵測到，就把上列項目逐項拿出來和維護者討論，決定用什麼工具做到同樣的事，或明確放棄。討論結果寫成專案自己的 ADR，每個生態系一份。也可以選擇改用已有範本的套件管理器（例如 pnpm、yarn 專案改用 npm）。

**升級成範本**：同一個生態系在多個專案都討論過以後，由中央 repo 的維護者把結論整理成新的生態系 ADR，加上入口、範本與 skill 的參考檔，發 minor 版本。先前寫過專案 ADR 的專案，重跑 skill 時改用範本，和專案 ADR 不同的地方記為偏離。

## 後果

- 每次部署都多跑一次安裝和線上查詢；容器專案另外多跑 Trivy 和 runtime 檢查。
- 一出現新的 high，部署就會被擋，直到修好或加入例外。這是刻意的：時限要有東西去執行。
- Vercel 專案要放棄 Git integration 的自動部署。
- 規則升到 major 時，每個專案都要有人處理。
- 部署 gate 依賴公開的中央 repo，以及 GHCR。
- 資料源中斷時部署會停下，直到恢復或有人 commit `gate-bypass.yaml`。
- 有 Renovate 的 repo 都多一個 PR workflow，要消耗 Actions 分鐘數。
- 升級 PR 綠燈後不會馬上自動合併，要等 Renovate 下一次執行（第 6 節）。
- 新漏洞最多晚一週由 lockfile 重掃的 issue 通知（第 9 節）；在那之前，維護者可能先從失敗的 check 發現。只出現在開發分支、不在預設分支上的依賴不會通知，要從失敗的 check 發現。
- 每個專案都多一個每週重掃的 workflow，要消耗 Actions 分鐘數。
- 新的生態系要先在專案裡討論過，才會成為範本；在那之前，各專案的做法可能不一致。

## 考慮過但不採用

| 方案 | 不採用的原因 |
|---|---|
| `dependency-review-action` | 私人 repo 要 GHAS／Code Security，個人 Free 帳號買不到；例外沒有到期日 |
| Artifact Registry 自動掃描、On-Demand Scanning | 按映像收費；以整個 AR repository 為開關單位；偵測不到 tarball 安裝的 runtime；通知走 Pub/Sub |
| Dependabot 開升級 PR | 認不得 `FROM image:${ARG}`；不會自己合併；security updates 只開到 default branch |
| 只在 PR 擋 | 大多數 repo 不開 PR；私人 Free repo 無法強制 |
| 把 repo 改公開或升級 Pro 以強制 PR 檢查 | 違反「只用免費工具」；部署 gate 已經涵蓋 |
| reusable workflow | 容器步驟必須和 `docker build` 在同一個 job；拿到的 `GITHUB_TOKEN` 讀不到共用 repo |
| 確定性的 npx CLI 取代 skill | 導入有好幾處要靠判斷（沒有範本的生態系、distroless、多個 remote） |
| Renovate `ignoreTests: true` | 部署 gate 只查漏洞，不查 build 和型別；壞掉的升級會在沒人看過的情況下進主分支 |
| 沒有 PR CI 的 repo 放棄自動合併 | 升級 PR 會一直堆著 |
| 只看「這次新增的漏洞」的 PR 差異比對 | 部署 gate 本來就會被既有漏洞擋住 |
| 環境變數或 substitution 當繞過開關 | 不留紀錄 |
| PR workflow 失敗時開 issue 或留 comment，通知新漏洞 | 這個 workflow 執行的是第三方升級碼，不能給它寫入權限；改由 lockfile 重掃通知 |
| Renovate `osvVulnerabilityAlerts` | experimental，而且只涵蓋直接依賴 |

## 實作的驗收項目

這些是實作時要實測的事實，不是待決事項。實測結果不符時，回到這份 ADR 修訂。除了第 2 項還要等 `v1.0.1` 發布，其他都已實測（2026-12）。

1. Cloud Build 能否匿名拉取 GHCR 的公開映像；不能的話，改用 AR remote repository。
   - **結果**：可以，預設 pool 與 private pool（對外連線為 `PUBLIC_EGRESS`）都拉得到，不需要 AR remote repository。
2. Renovate 能否把 `github-actions`、`cloudbuild`、`renovate-config` 三個 manager 的升級用 `groupName` 合成一個 PR。
   - **結果**：**還沒有在 Mend Community Cloud 上實測**。離線 dry-run（Renovate 45）從 `v1.0.0` 升到 `v1.0.1` 時，三處合成一個 PR。實際的升級要等 `v1.0.1` 發布時確認，不符時修訂第 11 節。
3. GHCR 套件第一次發布後，手動改成公開。
   - **結果**：已公開，可以匿名拉取。
4. Mend Renovate app 要裝到 `rbmp-taiwan`，以及各個人帳號下要導入的 repo。
   - **結果**：組織與個人帳號都能安裝。mode 要選「Scan and Alert」：預設的「Scan Only」不開 PR，也不建 Dependency Dashboard。
5. org admin 確認 `rbmp-taiwan` 允許建立公開 repo 和公開套件。
   - **結果**：允許，兩者都已建立。
6. PR workflow 的 Actions 分鐘數實際用量，和導入時的估算比對。
   - **結果**：以一個約 980 個套件的私人專案實測，PR workflow 每次計費 4 分鐘，其中 gate 約 1 分鐘，其餘是安裝依賴、型別檢查與測試；映像重掃每個服務 1–2 分鐘。只算 gate 會低估好幾倍，所以估算要包含安裝與驗證指令。
7. 在 Renovate 的 Dependency Dashboard 勾選「Awaiting Schedule」的項目後，會立即開出 PR，不必等 schedule（第 6 節）。
   - **結果**：會。單一的 major 項目與非 major 的合併 PR 都在勾選後約 1–2 分鐘內開出。
