# 依賴政策：npm

**Status**: accepted

這是 [0001 依賴政策](0001-dependency-policy.md)的第一份生態系 ADR，逐項回答 0001 第 12 節列出的項目。下文的「0001 §n」都指那份 ADR 的第 n 節。

## 適用範圍

- 用 npm 管理依賴、有 `package-lock.json` 的專案。
- pnpm 和 yarn 不在這份 ADR 的範圍內：這份規則依賴 npm 原生的設定。這類專案照 0001 §12 處理，或改用 npm。
- 容器專案的 Node.js runtime 也由這份 ADR 負責。

## 決定

### 1. `npm` 入口（0001 §4）

對一份 lockfile 依序執行：

1. 驗證 `audit-ci.jsonc` 與 `gate-bypass.yaml`，並檢查 lockfile 自身的內容（見下文）
2. `npm ci --ignore-scripts --allow-git=none --allow-remote=none --install-strategy=hoisted`：gate 只為了驗證簽章才安裝，不需要執行任何安裝腳本；來源限制不依賴專案的 `.npmrc`
3. `npm audit signatures`，再比對 lockfile 與 registry 的內容（見下文）
4. `audit-ci`（版本釘住，門檻 high）。gate 自己讀取並驗證 `audit-ci.jsonc` 後，只把有效的 ID 交給 audit-ci；檔案裡的其他設定一律不採用，所以專案無法用它放寬 gate

**入口使用的 npm**：入口自帶，版本和 audit-ci 一樣釘在中央 repo 的 `package.json`，不用 runner 預裝或呼叫端的 npm，因為太舊會不符第 3 節的下限。action 不改變呼叫端後續步驟的 npm。Node 則用 runner 或呼叫端現有的，需要 22.9 以上。

**lockfile 的內容必須就是已驗簽的套件**：`npm audit signatures` 只驗證 registry 上「名稱@版本」的簽章，不看 lockfile。`npm ci` 則依 `resolved` 下載、依 `integrity` 確認內容，不管它們是不是那個「名稱@版本」。所以 lockfile 記載 `ansi-regex` 5.0.1、`resolved` 與 `integrity` 卻指向 5.0.0 或別的套件時，npm 的每個步驟都會通過（npm 11.21.3 實測），由 gate 補上檢查。對不上就擋下並列出套件，不能繞過：

- **安裝前，只看 lockfile**：
  - `resolved` 是慣用的網址（`…/<名稱>/-/<名稱>-<版本>.tgz`）時，名稱與版本要相符。
  - 每個套件都要有 `integrity`，而且只能是 `sha512` 或 `sha1`。沒有時 npm 不確認內容，也可能改用旁邊 `yarn.lock` 的來源。可以沒有 `resolved`，npm 會依名稱與版本向 registry 取得。
  - 來源是 git 或其他不認得的格式、link 指向另一個安裝好的套件、`lockfileVersion` 是 1，或另有 `npm-shrinkwrap.json` 時擋下。npm 會改用 `npm-shrinkwrap.json`，只複製 `package-lock.json` 去建置時裝的就不同。
- **和 registry 比對**：讀 registry 上每個「名稱@版本」的 metadata（packument 裡那個版本的 `dist`），lockfile `integrity` 裡的每個雜湊都要相符：`sha512` 對 `dist.integrity`，`sha1` 對 `dist.shasum`。
  - 用 npm 自己的設定：gate 用釘住的那份 npm 附帶的 `pacote` 與 `@npmcli/config`，照 npm 的方式載入設定，命令列參數也和其他步驟相同，所以 registry 的位址、scope 與認證（還有 proxy、CA）和安裝時相同。
  - 不下載 tarball。gate 確保 lockfile 的 `integrity` 等於 registry 上該版本的值，`npm audit signatures` 確認這個值有 registry 的簽章；任何平台執行 `npm ci`（包括 Dockerfile 在部署平台上安裝）都會依 lockfile 的這個值驗證下載的 tarball。所以 registry 送出的 tarball 和 metadata 不一致時，安裝會以 `EINTEGRITY` 失敗，不會裝進去；差別只在由安裝那一步擋下，而不是 gate。
  - metadata 沒有 `dist.integrity` 的套件（某些私有 registry）改用 `npm pack --dry-run --json` 下載 tarball，由 npm 計算。
  - 這個平台沒有安裝的選用套件也會比對，部署的平台可能不同。`npm audit signatures` 不檢查它們，所以只確認和 registry 相同，沒有驗證簽章；沒有提供簽章公鑰的 registry 也一樣。
  - 979 個套件在 2 核心上約 8 秒（npm 快取是空的）、約 3 秒（快取熱），本機 Docker `--cpus=2` 實測；Cloud Build 預設機器（2 vCPU，快取是空的）約 12–17 秒。
- **別名（`npm:`）與 repo 裡的檔案（`file:` 的 tarball）**：安裝後，至少要有一個用到它的 `package.json` 或 `overrides` 這樣指定。以安裝好的 `package.json` 為準，lockfile 裡記載的依賴關係也可能是假的。
- **不比對的內容**：
  - repo 裡的 `file:` tarball，會在 log 列出；workspace 與 link 的目錄。它們是 repo 的內容，不是 registry 的套件，要由 code review 把關。
  - 套件自己附帶的依賴（bundled）與自帶的 `npm-shrinkwrap.json`。它們是上層套件內容的一部分，上層套件已經比對過。旁邊有 `yarn.lock` 時擋下附帶的依賴，因為無法確定 npm 用哪個來源。

**沒有依賴的專案**：lockfile 裡除了專案自己與它的 workspace，沒有任何套件時，略過步驟 3，因為沒有東西可以驗證，`npm audit signatures` 在這種專案也會以失敗結束。只依 lockfile 的內容判斷，不看 npm 的訊息：依賴沒裝好時，npm 也會印出類似的訊息。其他步驟照常執行，包括驗證例外清單與繞過紀錄。

**重掃步驟**（0001 §9 的 lockfile 重掃）：`npm` 入口的重掃模式（action 的 `rescan: true`）只執行：

1. 驗證 `audit-ci.jsonc`，和步驟 1 相同，只是過期的例外視為無效、不讓工作失敗；其他格式問題一樣失敗。不讀 `gate-bypass.yaml`，也不檢查 lockfile 自身的內容。
2. `audit-ci`，命令列參數與門檻（high）都和步驟 4 相同，包括下面蓋過 npm 設定的參數與 `workspace` 設定的檢查。

不執行 `npm ci`、`npm audit signatures`，也不和 registry 比對。`npm audit` 只讀 lockfile，不需要 `node_modules`。issue 裡的套件、目前版本、修補版本（受影響範圍的上限）、修補方式（`fixAvailable`）與經由的直接依賴，取自 gate 在 audit-ci 之前讀取的 `npm audit --json` 報告；報告裡沒有 audit-ci 擋下的那一筆時（兩次查詢之間資料變了），工作失敗，issue 不變動，下次重掃再試。

**不受 npm 設定影響**：下列設定寫在 `.npmrc` 或環境變數時，npm 會少查依賴，或完全不查卻回報沒有漏洞。步驟 2–4 執行的每個 npm 指令都用命令列參數蓋過（`audit-ci` 用 `extra-args` 轉交）：

| 設定 | 影響 | 參數 |
|---|---|---|
| `omit`、`NODE_ENV=production` | 略過 dev 等依賴 | `--include=dev --include=optional --include=peer` |
| `offline=true` | 不查漏洞 | `--offline=false` |
| `workspaces=false` | 略過 workspace 的依賴 | `--workspaces=null`（還原成預設值） |
| 上層目錄的專案把這個目錄列為 workspace | 改查上層的 lockfile | `--prefix=.` |
| `workspace=<名稱>` | 只查列出的 workspace | 沒有參數能蓋過，gate 直接失敗 |

**資料源**（0001 §4 的 `source` 名稱）：

| `source` | 資料源 |
|---|---|
| `npm-advisories` | `audit-ci`／`npm audit` 讀取的 advisory API |
| `npm-signatures` | `npm audit signatures` 讀取的所有來源：Sigstore TUF（`tuf-repo-cdn.sigstore.dev`，官方 registry 的公鑰從這裡取）、registry 的公鑰、每個套件的 metadata，以及來源證明（attestation）；和 lockfile 比對時讀取的 metadata，以及 metadata 沒有 `integrity` 時下載的 tarball |

**讀不到與檢查到問題的區分**：npm 和 audit-ci 在兩種情況的結束碼都是 1，所以 gate 依 `npm --json` 的輸出判斷；和 registry 比對時讀 metadata 不經過 npm 指令，改看 `pacote` 的錯誤，標準相同。HTTP 5xx、429、逾時、連線或 DNS 失敗、回應不是 JSON，以及下載 Sigstore TUF 失敗，算讀不到；其他（例如 401、404、憑證錯誤、找不到公鑰）不能繞過。advisory API 回應 200 但內容是空的時，和沒有漏洞無法區分，接受這個風險。

### 2. 例外清單：`audit-ci.jsonc`（0001 §3）

每份 lockfile 旁邊一份。

| 0001 §3 的欄位 | `audit-ci.jsonc` |
|---|---|
| ID | record 的 key（GHSA） |
| 理由 | `notes` |
| 嚴重度 | `severity`（`high`／`critical`） |
| 起算日 | `added` |
| 到期日 | `expiry`（`"YYYY-MM-DD"`，以 UTC 午夜計） |

**額外的格式檢查**：每筆都要有 `"active": true`。audit-ci 遇到沒有這個欄位的條目會默默略過，遇到過期的 `expiry` 也只會默默讓那筆失效，所以兩者都由驗證腳本擋下。

### 3. 供應鏈防護（0001 §5）

只用 npm 原生的設定，不另外裝工具。

| 0001 §5 的項目 | npm 的做法 |
|---|---|
| 冷卻期 | `.npmrc` 的 `min-release-age=3` |
| 安裝腳本防護 | `.npmrc` 的 `strict-allow-scripts=true`；`package.json` 的 `allowScripts` 逐一列出每個帶安裝腳本的依賴，不需要的設為 `false`，用 `npm install-scripts` 寫入 |
| 來源限制 | `.npmrc` 的 `allow-git=none`、`allow-remote=none`；gate 安裝時也會強制帶上 |
| 簽章驗證 | `npm audit signatures`，加上 lockfile 與 registry 的比對，都在 `npm` 入口裡執行 |

- **`devEngines.packageManager`**：`{ "name": "npm", "version": ">=11.18.0", "onFail": "error" }`。npm 太舊時，上面的設定會被默默略過；`npm install-scripts` 從 11.18.0 才有。
  - 低於下限的 npm 會直接失敗，連 `npm ci` 與 `npm config get` 都不能用（npm 10.9.9 實測）。Node 22 附的 npm 就低於下限，所以導入前，每個執行 npm 的地方都要先升級，包括開發者的電腦、workflow 與部署主機。部署主機沒有升級時，導入後的第一次部署就會失敗。
- **`allowScripts` 的允許項目釘住版本**，例如 `"esbuild@0.25.12": true`，這也是 `npm install-scripts approve` 的預設。安裝腳本是供應鏈攻擊的主要途徑，新版本的腳本要有人看過才執行。代價是這類套件的升級 PR 在重新核准前會紅燈，不能自動合併。專案可以改用 `--no-allow-scripts-pin`，並記為偏離。拒絕的項目不釘版本。
- **Dockerfile** 的 builder stage 要把 `.npmrc` 和 `package.json`、`package-lock.json` 一起 `COPY`。
- **不採用**：
  - `ignore-scripts=true`：連 workspace 的 `prepare` 也會略過。
  - lockfile-lint：它只檢查 lockfile 的文字，例如網址的主機與套件名稱，不向 registry 確認 `integrity` 是不是那個版本的內容，擋不住竄改的 lockfile。改由第 1 節的比對負責。

### 4. Renovate 的冷卻期（0001 §6）

npm 的 `minimumReleaseAge` 為 3 天，對齊 `.npmrc` 的 `min-release-age`。

`devDependencies` 的範圍寫法（例如 `^19`）不做範圍釘選（`pin`），覆寫 `config:best-practices` 的 `:pinDevDependencies`，改用 Renovate 對 npm 的預設 `rangeStrategy`（`auto`）。範圍內的新版只更新 lockfile，範圍寫法不變，並照樣等冷卻期。原因是 Renovate 不對 `pin` 套用冷卻期：Renovate 找不到鎖定版本時（例如 workspace 的依賴被 hoist），`pin` 會釘到最新版，未滿 3 天就會被 `.npmrc` 拒絕；這時 `pin` 實際上也是升級。已經寫成精確版本的依賴不受影響。

### 5. critical 手動繞過冷卻期（0001 §7）

```sh
npm install <pkg>@<ver> --min-release-age-exclude=<pkg>
```

- 只在這次指令上用，不寫進 `.npmrc`。
- transitive 依賴用 `overrides` 修時，做法相同。
- 修補版本新帶進來的依賴如果也未滿 3 天，安裝會失敗，這時只能等。
- 人工看過 lockfile 的 diff；commit 訊息或 PR 標題寫上 advisory ID（GHSA）和「bypass min-release-age」。

### 6. pre-push（0001 §4）

選用，用 husky。只跑 `npm audit signatures` 與 `audit-ci`，兩者都帶上第 1 節的命令列參數；不跑驗證腳本，也不比對 lockfile 與 registry：例外過期時 audit-ci 會讓那筆失效，pre-push 仍然會失敗。

### 7. PR workflow 的預設驗證指令（0001 §6）

`package.json` 的 `scripts` 裡沒有型別檢查、但有 `tsconfig.json` 時，用 `npx tsc --noEmit`。快取用 npm 的 cache。

### 8. 容器專案：runner 基底與 Node runtime（0001 §8）

- **runner 基底映像**：`gcr.io/distroless/nodejs24-debian13:nonroot`。實測 HIGH／CRITICAL 為 0／0；`node:24-slim` 是 46／1。`CMD` 改成 exec 形式，例如 `["server.js"]`。
- **Node runtime 檢查**：
  - Trivy 和 OSV-Scanner 都偵測不到 tarball 安裝的 Node，所以另外自寫一步檢查。
  - 做法：在 build 出的映像裡執行 `node -p process.version`，比對 `nodejs/security-wg` 的 `vuln/core/*.json` 逐筆檔案。
    - 讀版本時覆寫映像的 entrypoint，依序試 PATH 上的 `node` 與 distroless 的 `/nodejs/bin/node`，採用第一個找到的。映像裡有多個 Node 時，其他的不檢查。
    - 找不到 Node，或版本不是正式版（例如 nightly）時擋下。測試版不符合官方資料的版本範圍，比對結果一定是沒有漏洞。
    - 受影響是指符合 `vulnerable` 而且不符合 `patched`。只採用 `affectedEnvironments` 包含 `all` 或 `linux` 的資料，其他平台的漏洞不影響容器。
    - 嚴重度用 Node 官方的 `severity`，high 以上就擋。`unknown` 與不認得的值視為 high，例外也填 `high`。
    - 套用 `.trivyignore.yaml` 裡 `pkg:generic/node` 的例外；沒有 CVE 的條目用 `NSWG-COR-<n>` 當 ID。
    - 資料源的 `source` 名稱是 `node-security-wg`。一次下載整個 repo 的壓縮檔，因為 GitHub API 對匿名請求的次數限制很低。
    - 下載後檢查資料是否完整：筆數少於 200，或任何一筆缺少比對需要的欄位、版本範圍無法解析，就擋下。這代表資料的格式改了，不是讀不到，所以不能繞過。
  - **已知的限制：下面兩種情況，有漏洞的 Node 會通過。** v1 只印警告，不擋部署：
    - **官方資料落後。** 漏洞資料要等人合併，2026 年的安全版有兩次分別晚了 15 天與 28 天。同一個 major 在 nodejs.org 的版本清單（`dist/index.json`）已有更新的安全版時印出警告。那份清單沒有 CVE 與嚴重度，無法判斷要不要擋，也無法列例外。
    - **版本已停止支援（EOL）。** 新漏洞的資料只列當時還在支援的 major，所以停止支援的版本查到的漏洞會越來越少，甚至是 0 筆。停止支援的日期取自 `nodejs/Release` 的 `schedule.json`，這是 Node Release 團隊維護的時程正本；到期或不在時程裡就印出警告。
    - 這兩份資料只用來警告，讀不到或格式不符時印出「無法確認」，不重試、不擋部署，也不需要繞過紀錄。
  - 不用 `vuln/core/index.json`，也不用依賴它的 `is-my-node-vulnerable`。這份索引要人工合併才會更新，曾落後兩個月。
  - 不為了 Node 一個套件加 Grype：它大約晚一週，嚴重度也和 Node 官方的評級不同。
  - Trivy 日後如果能偵測 tarball 安裝的 Node（aquasecurity/trivy#10951、#11646），`pkg:generic/node` 的條目可以直接沿用。

## 考慮過但不採用

| 方案 | 不採用的原因 |
|---|---|
| OSV-Scanner 當 npm gate | 沒有嚴重度門檻，moderate 也會失敗 |
| Trivy `fs` 當 npm gate | 預設不報 dev 依賴 |
| Renovate `minimumReleaseAgeExcludeSecurityUpdates` | 見 0001 §7 |
