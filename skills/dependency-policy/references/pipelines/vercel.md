# 管道：Vercel

由 GitHub Actions 檢查、build，再把結果上傳到 Vercel；Vercel 自己的自動部署全部關掉，因為它會繞過 gate。這條管道在 v1 還沒有在實際的專案上驗證過，在計畫裡告訴維護者。

## 偵測

`vercel` 指令不要在這台電腦上執行，它可能已經登入正式的帳號。dashboard 上的設定一律問維護者。

| 項目 | 怎麼偵測 |
|---|---|
| 目前怎麼部署 | Git integration、既有的 workflow、有人手動執行 `vercel`，可能同時有好幾種。[detection.md](../detection.md) 的「部署管道」從 GitHub 紀錄查到的 Vercel 跡象，表示有 Git integration。production branch 就是 `__DEPLOY_BRANCH__` |
| Vercel 專案 | 這個 repo 部署成幾個 Vercel 專案，以及每個的 Root Directory。設定檔（`vercel.json` 或 `vercel.ts`）放在 Root Directory |
| Install／Build Command | 設定檔的 `installCommand`、`buildCommand`，以及 dashboard 上的 override（設定檔優先）。Install Command 如果不是只照 lockfile 安裝（例如另外裝別的套件），gate 就沒有檢查到全部 |
| Ignored Build Step | 設定檔的 `ignoreCommand` 與 dashboard 的設定。改由 Actions 部署後不再生效，處理方式見「部署 workflow」 |
| Node 版本 | `package.json` 的 `engines.node`，沒有就是 dashboard 的設定。workflow 用同一個 major |
| build 讀取的環境變數 | 分出兩種 `vercel pull` 給不了的：類型是 Secret（或舊稱 Sensitive）的，它只會寫入空值或佔位文字；系統環境變數，例如 `VERCEL_URL`、`VERCEL_ENV`、`NEXT_PUBLIC_VERCEL_*` |
| Next.js 的 Skew Protection | 問維護者有沒有開啟 |
| Preview 部署 | 問維護者有沒有人在用。關掉 Git integration 後，PR 不會再有 preview |
| Deploy Hook | 問維護者有幾個、誰在呼叫（常見的是 CMS） |
| 部署 token 與成員 | 問維護者：誰持有能部署的 token、存在哪裡？哪些成員會自己執行 `vercel deploy`？ |
| 方案與 Deployment Policy | 問維護者是不是 Pro 以上、有沒有設定 Deployment Policy |

## 元件

`templates/common/deploy-vercel.yml` 是完成後的樣子。原本由 Vercel 自動部署時，直接寫成新的 workflow；已經有 workflow 時保留原本的觸發與 secrets，只補上差異。有多個 Vercel 專案時，每個專案一個 job，各自有 gate 與 `VERCEL_PROJECT_ID`。

| 元件 | 方式 | 內容 |
|---|---|---|
| 部署 workflow | 複製外殼、引用 action | 順序固定：checkout、生態系入口、安裝、`vercel pull`、`vercel build --prod`、`vercel deploy --prebuilt --prod`。規則見下方「部署 workflow」 |
| 關閉 Git 自動部署 | 修改或新增 | 設定檔加 `"git": { "deploymentEnabled": false }`，取代原本 `git.deploymentEnabled` 的內容。沒有設定檔就在 Root Directory 新增 `vercel.json` |
| `.gitignore` 排除 `.vercel` | 修改 | 裡面有下載的環境變數 |
| Renovate 升級 Vercel CLI | 修改 | `renovate.json` 的 `extends` 在中央 preset 之後加 `"customManagers:githubActionsVersions"`，它認得 workflow 裡 `# renovate:` 註解下面那一行 |
| Preview 部署 | 修改，選用 | 預設不做。維護者需要時見下方「Preview」 |
| 設定部署用的 secrets | 手動清單，合併之前 | 見下方「Vercel 的手動項目」。已有而且範圍正確時不適用。負責人：Vercel 專案的管理者 |
| build 需要的 Secret 環境變數 | 手動清單，合併之前 | 只在偵測到時。把值存成 GitHub secret。負責人：repo 的管理者 |
| 確認沒有 Deploy Hook | 手動清單，合併之前 | 見下方。負責人：Vercel 專案的管理者 |
| 取代還有人用的 Deploy Hook | 修改，加上手動清單 | 只在偵測到時，見下方「取代 Deploy Hook」 |
| 斷開 Git integration | 手動清單，合併之前 | 見下方，排在合併之前的最後一項。負責人：Vercel 專案的管理者 |
| 看著第一次部署 | 手動清單，合併之後 | 看 Actions 的 log；確認 Vercel 的 Deployments 頁面只多了一筆，而且來源是 CLI；打開網站。負責人：維護者 |
| 盤點部署 token | 手動清單，合併之後 | 見下方。負責人：Vercel 專案的管理者 |
| 用 Deployment Policy 只允許 CLI | 手動清單，合併之後，選用 | Pro 以上才有。Production 只允許 Vercel CLI，Git、Deploy Hook 等來源就算又被打開也不能部署。持有 token 的人仍然可以用 CLI 部署。負責人：Vercel 專案的管理者 |

Vercel 上沒有自己的映像，不需要映像重掃；lockfile 重掃照共通元件。

**代入值**：

- `__DEPLOY_STEPS__`、`__LOCKFILE_DIR__`、`__NODE_VERSION__`：見 [components.md](../components.md#代入值) 與生態系參考檔。`__NODE_VERSION__` 用上面偵測到的版本。
- `__INSTALL_COMMAND__`：只照 lockfile 安裝的指令，npm 是 `npm ci`。
- `__VERCEL_VERSION__`：Vercel CLI 發布滿 3 天的最新正式版（不含 `-snapshot`、`-canary` 這類後綴），用 `npm view vercel time --json` 查發布時間（新版 npm 的輸出外面多一層陣列）。

### 部署 workflow

- **安裝要自己寫一步，不能只靠 `vercel build`**。gate 留下的 `node_modules` 沒有跑過安裝腳本，`vercel build` 預設的 `npm install` 看到套件都在就不再動它，build 會缺少原生模組或產生的檔案（2026-12-17 用 CLI 69.2.0 實測）。寫在 `installCommand` 也不夠，只有 `api/` 的專案不會執行它。
- **token 只給 `vercel pull` 與 `vercel deploy`**，不寫在 job 或 workflow 的 `env`，因為 `vercel build` 會執行第三方套件。既有的 workflow 用 `--token=…` 時改成 `VERCEL_TOKEN` 環境變數，命令列參數會出現在程序清單。
- **`--prebuilt` 不能省**，省略的話 Vercel 會在遠端重新安裝與 build，上線的就不是 gate 檢查過的那一份。
- 指令都在 repo 根目錄執行；CLI 從 `vercel pull` 取得 Root Directory。
- **Secret 環境變數**：在 `vercel build` 那一步的 `env` 加 `<名稱>: ${{ secrets.<名稱> }}`，step 的 `env` 會蓋過 `vercel pull` 取得的值。只加 build 真的會讀的；執行時才讀的不用，Vercel 會自己提供。
- **系統環境變數**：build 時沒有值。程式有用到就在同一個 `env` 寫上固定的值（例如 `VERCEL_ENV: production`）；要到部署後才知道的（例如 `VERCEL_URL`）改用正式網域或移到執行時讀取，和維護者討論。
- **Skew Protection**：Next.js 要自己設定 deployment ID，做法見 `https://vercel.com/docs/skew-protection#custom-deployment-id`。
- **Ignored Build Step**：改寫成 workflow 的 `paths` 或條件，並從設定檔刪除 `ignoreCommand`。`paths` 要包含部署 workflow 本身。維護者不需要時直接刪除，每次 push 都部署。
- **npm 版本**：Node 附的 npm 不符合 `devEngines` 時，照 [ecosystems/npm.md](../ecosystems/npm.md#偵測) 在 `setup-node` 與安裝之間加上升級 npm 的步驟；`vercel build` 會再執行一次安裝，用的也是這個 npm。

### Preview

preview 也是部署，所以同樣要先過 gate。寫成另一個 workflow，和正式環境的差別是：由維護者指定的分支 push 觸發，`vercel pull --yes --environment=preview --git-branch="$GITHUB_REF_NAME"`，`vercel build` 與 `vercel deploy --prebuilt` 都不加 `--prod`。deploy 再加 `--meta githubDeployment=1 --meta githubCommitRef="$GITHUB_REF_NAME"`，分支專用的網域才會生效。排除 `renovate/**`：升級 PR 在合併前還沒有人看過，不能讓它拿到 token。分鐘數也要加進估算。

### 取代 Deploy Hook

還有人需要（例如 CMS 發布後重建網站）時，讓對方改為觸發部署 workflow：

- workflow 加 `workflow_dispatch:` 觸發，job 加 `if: github.ref == 'refs/heads/__DEPLOY_BRANCH__'`，否則別的分支也能部署到正式環境。已有 `if` 時用 `&&` 合併。
- 手動清單，合併之前：建立只選這個 repo、權限只有 Actions: Read and write、有到期日的 GitHub fine-grained token，交給呼叫的一方。不用 `repository_dispatch`，它要 Contents 的寫入權限，等於讓對方能 push。負責人：repo 的管理者。
- 手動清單，合併之後：對方改呼叫 `POST https://api.github.com/repos/<owner>/<repo>/actions/workflows/<檔名>/dispatches`，header `Authorization: Bearer <token>` 與 `Accept: application/vnd.github+json`，body `{"ref":"__DEPLOY_BRANCH__"}`，再實際觸發一次確認。workflow 要先進入預設分支才叫得動，所以 Deploy Hook 刪除後到這一步完成前，內容更新要靠手動執行 workflow；在計畫裡告訴維護者。負責人：呼叫方的管理者。
- 對方不能自訂 header 或 body 時，和維護者討論：改成定時部署（`schedule`）、中間加一層轉送，或發布後手動執行 workflow。

### Vercel 的手動項目

依這個順序做：

1. **設定部署用的 secrets**：在 Vercel 的 Account Settings → Tokens 建立只能存取這個專案的 token（Scope 選 team 再選專案），設到期日，存成 GitHub repo 的 secret `VERCEL_TOKEN`。`VERCEL_ORG_ID` 與 `VERCEL_PROJECT_ID` 是 team（個人帳號則是帳號）的 ID 與專案 ID，在 dashboard 的設定頁可以查到。到期前要換新的，否則部署會失敗；把到期日寫進這一項。
2. **確認沒有 Deploy Hook**：Project Settings → Git → Deploy Hooks，全部刪除，而且要在斷開 Git **之前**看，斷開後這個區塊可能看不到。呼叫網址就會在 Vercel 上直接 build 與部署，不經過 gate，`git.deploymentEnabled` 也擋不住。還有人需要時，先完成下方的「取代 Deploy Hook」。
3. **斷開 Git integration**：Project Settings → Git → Disconnect，排在最後，接著就合併。`git.deploymentEnabled` 寫在 repo 裡，哪個分支還沒有這項設定，push 到那個分支就仍會自動部署；斷開才是真正關掉。斷開後到合併前不會有任何部署，網站維持目前的版本。
4. **盤點部署 token**（合併之後）：請每個成員檢查自己的 Account Settings → Tokens，加上其他 repo 與服務存著的 token，列出誰持有能部署這個專案的 token。不需要的撤銷，其餘縮小到單一專案並設到期日。也告訴成員不要再手動執行 `vercel deploy` 或 `vercel --prod`，那樣會繞過 gate。
