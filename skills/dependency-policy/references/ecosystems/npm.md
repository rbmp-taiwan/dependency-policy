# npm

規則：公開 repo 的 `docs/adr/0002-dependency-policy-npm.md`。導入 ADR 連到 `https://github.com/rbmp-taiwan/dependency-policy/blob/__VERSION__/docs/adr/0002-dependency-policy-npm.md`。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| lockfile | 每份 `package-lock.json` 的目錄，各自是一個 `__LOCKFILE_DIR__`，各一套元件。workspace 由所在的 lockfile 涵蓋。只有 `package.json` 時，計畫列入產生 lockfile |
| gate 會擋下的 lockfile | `lockfileVersion` 是 1；同一個目錄有 `npm-shrinkwrap.json`；registry 套件缺少 `integrity`；`resolved` 是 git 或 registry 以外的網址。修法見「元件」第 1 步 |
| 帶安裝腳本的依賴 | lockfile 裡所有 `"hasInstallScript": true` 的套件，包括這台電腦沒有安裝的其他平台套件。逐一查明腳本做什麼，建議允許或拒絕 |
| 驗證指令 | `package.json` 的 `scripts` 裡的型別檢查、測試、build。有 `tsconfig.json` 但沒有型別檢查的 script 時，候選是 `npx tsc --noEmit`。`npm init` 產生的 `echo "Error: no test specified"` 不算測試 |
| 既有設定 | `.npmrc`（包括有沒有被 `.gitignore` 排除）、`allowScripts`、`devEngines`、`audit-ci.jsonc` |
| **執行 npm 的每個地方** | 本機、每個 workflow、部署主機、Dockerfile 的 Node 與 npm 版本。repo 裡看不到的（例如 VM）問維護者 |

最後一項決定導入後會不會壞掉：`devEngines` 讓低於 11.18 的 npm 直接失敗，連 `npm ci` 與 `npm config get` 都不能用。Node 24 從 24.20.0 起附的 npm 才符合，Node 22 以下不符，所以要看實際的 npm 版本，不能只看 Node 的 major。每個不符合的地方都要有對策：

- **workflow**：改用附有 npm 11.18 以上的 Node 版本，或在 `setup-node` 之後加 `npm install --global npm@__NPM_VERSION__`。後者的 `setup-node` 要設 `package-manager-cache: false` 並拿掉 `cache: npm`，因為它的快取會先執行 npm。
- **部署主機**：手動清單，**合併之前**升級 npm 或 Node，否則合併後的第一次部署會失敗。
- **本機**：不符合時，請維護者現在升級（`npm install --global npm@11`），步驟 4 需要 `npm install-scripts`。不論這台電腦符不符合，有其他開發者時手動清單都加一項，**合併之前**通知他們。

## 元件

每份 lockfile 各一套，依序寫入：

| 元件 | 方式 | 內容 |
|---|---|---|
| 1. 修好 lockfile | 修改 | 只在偵測到問題時。v1：`npm install --package-lock-only --lockfile-version=3`。有 `npm-shrinkwrap.json`：只留 `package-lock.json`。缺 `integrity`：刪掉 `node_modules` 與 lockfile 裡的那一筆，再 `npm install`。registry 以外的來源：改成 registry 上的版本；改不了就無法通過 gate，先停下來和維護者討論 |
| 2. `.npmrc` | 複製 | `templates/npm/npmrc` 的四項設定。已有 `.npmrc` 時併入，保留其他設定 |
| 3. `package.json` 的 `devEngines` | 修改 | `"packageManager": { "name": "npm", "version": ">=11.18.0", "onFail": "error" }` |
| 4. `package.json` 的 `allowScripts` | 修改 | 見下方 |
| 5. `audit-ci.jsonc` | 複製 | `templates/npm/audit-ci.jsonc`，放在 lockfile 旁邊；步驟 5 的例外也寫在這裡 |
| 6. 部署 gate | 引用 | `templates/npm/deploy-steps.yml`，位置由管道參考檔決定 |
| 7. PR 步驟 | 引用 | `templates/npm/pr-steps.yml`，由共通元件的 PR workflow 使用 |
| 8. pre-push | 複製，選用 | 見下方 |

寫完前四項後，在每個 lockfile 目錄執行 `npm ci`，確認新設定下仍然裝得起來。npm 指令會重新排版 `package.json`，依賴也會照字母排序；除此之外的 diff 都要在計畫裡。

**代入值**：

- `__LOCKFILE_DIR__`：lockfile 的目錄，相對於 repo 根目錄，根目錄是 `.`。
- `__NODE_VERSION__`：專案部署時用的 Node major 版本。
- `__NPM_VERSION__`：npm 11 的最新正式版（`npm view npm@11 version --json` 的最後一個）。`setup-node` 裝的 Node 附的 npm 已經是 11.18 以上時刪除那一步；`https://nodejs.org/dist/index.json` 列出每個 Node 版本附的 npm。`node-version` 只寫 major 時，runner 可能用預先安裝的較舊版本，所以要刪除那一步的話，`__NODE_VERSION__` 寫成下限，例如 `>=24.20.0 <25`。
- `__VERIFY_COMMAND__`：維護者勾選的驗證指令，每個指令重複一次那個 step。一項都沒有時，連同 `setup-node`、`npm ci` 一起刪除，只留 cache 與 gate。

**allowScripts**：

- 用 `npm install-scripts approve <套件>`、`npm install-scripts deny <套件>` 寫入維護者的決定。先用 `npm ci --ignore-scripts` 裝好套件：還沒有 `node_modules` 時這些指令找不到套件（`ENOMATCH`），而一般的 `npm ci` 會因為還沒有允許清單而失敗。`npm install-scripts ls` 只列出這台電腦裝了的套件，以 lockfile 偵測到的為準。
- 這台電腦沒有安裝的（例如 macOS 專用的 `fsevents`），指令會回報 `ENOMATCH`，直接在 `package.json` 寫 `"<套件>": false` 或 `true`。
- `approve` 預設釘住版本，例如 `"esbuild@0.25.12": true`。這個套件每次升級都要重新核准，升級 PR 在那之前會紅燈。維護者寧可不釘版本時，改用 `--no-allow-scripts-pin`，並記為偏離。在計畫裡說明這個取捨；能拒絕的就拒絕，`deny` 不受版本影響。

**pre-push**（維護者要安裝時）：既有的 hook 怎麼處理，先看 [components.md](../components.md#元件)；第 1 步只用在專案沒有任何 hook 工具、也沒有設定 `core.hooksPath` 時。

1. `npm install --save-dev husky`（專案的依賴都寫死版本時加 `--save-exact`），並在 `scripts` 加 `"prepare": "husky || true"`。`|| true` 是必要的：部署主機用 `npm ci --omit=dev` 時沒有 husky，少了它安裝會失敗。已有 `prepare` 時接在後面。`package.json` 不在 repo 根目錄時，先 `cd` 回根目錄，再執行 `husky <目錄>/.husky`。
2. 把 `templates/npm/pre-push.sh` 寫進 pre-push（husky 是 `.husky/pre-push`）。
3. 有 husky 時執行一次 `npm run prepare`。用 `core.hooksPath` 的專案，hook 在 git 裡要是可執行的（`git ls-files -s` 顯示 `100755`），不是就請維護者 commit 時加上 `git update-index --chmod=+x`，否則 macOS 與 Linux 會略過它。
4. 步驟 5 處理完漏洞後，再用 `sh` 執行這個 hook，確認以 0 結束。

### 本機跑 gate

在 repo 根目錄，每份 lockfile 各跑一次。`__GATE_IMAGE__` 的取得方式見 [components.md](../components.md#代入值)：

```sh
docker run --rm --platform linux/amd64 -v "$PWD:/workspace" -v /workspace/__LOCKFILE_DIR__/node_modules \
  __GATE_IMAGE__ npm --lockfile-dir=__LOCKFILE_DIR__
```

- 第二個 `-v` 讓 gate 把 Linux 版的套件裝在暫時的 volume，不動到本機的 `node_modules`。有 workspace 時，每個 workspace 的 `node_modules` 也各加一個。
- Windows 的 Git Bash 要先 `export MSYS_NO_PATHCONV=1`，並把 `$PWD` 換成 `$(pwd -W)`。

**沒有 Docker 的替代指令**：先在 lockfile 目錄 `npm ci`，再從 repo 根目錄用 `sh` 執行代入後的 `templates/npm/pre-push.sh`。它跑 `npm audit signatures` 與 `audit-ci`，audit-ci 的版本和 gate 一致；例外清單的格式驗證、lockfile 與 registry 的比對沒有跑到，所以 `npm` 入口仍要標為「首次掃描未完成」。第一次部署時 gate 會補跑。

**處理漏洞**，依序嘗試：

1. `npm audit fix`。直接依賴寫死版本時它不會動，改用 `npm install --save-exact <套件>@<修補版本>`。major 升級先問維護者。
2. 間接依賴用 `package.json` 的 `overrides`。
3. 還沒有修補、修補版本未滿 3 天、或維護者決定稍後處理：在 `audit-ci.jsonc` 加例外，格式見檔案裡的註解。每個 GHSA 一筆。registry 上一直沒有修補版本的套件，每 30 天都要續期，所以先查專案有沒有用到它，並建議移除或換掉。

改完看過 lockfile 的 diff，再重跑驗證指令與 gate。

## Dockerfile

[dockerfile.md](../dockerfile.md) 用到的 npm 專屬內容：

- **builder 要 `COPY` 的設定檔**：`.npmrc`、`package.json`、`package-lock.json`；有 workspace 時加上每個 workspace 的 `package.json`。builder 的 npm 也要符合 `devEngines`，用附有 npm 11.18 以上的 Node 24 映像（`docker run --rm <映像> npm --version` 確認）。
- **runner 基底**：`gcr.io/distroless/nodejs24-debian13:nonroot`。`ENTRYPOINT` 已經是 `node`，所以 `CMD` 只寫參數，例如 `["server.js"]`；映像裡沒有 `npm`，`npm start` 要換成它背後的檔案。不換成這個基底時也一樣要改成直接執行 `node`，否則 runner 的 npm 低於 11.18 時，`devEngines` 會讓容器啟動失敗。
- **`container` 入口的 `runtime`**：`node`。
- **`.dockerignore`**：排除 `node_modules`。gate 裝的套件沒有跑過安裝腳本，不能進映像。

runner 需要 `node_modules` 時，由 builder 帶過去，而且只帶正式環境的依賴：

```dockerfile
FROM node:24-slim@<digest> AS builder
WORKDIR /app
COPY .npmrc package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM gcr.io/distroless/nodejs24-debian13:nonroot@<digest>
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=nonroot:nonroot /app/package.json ./
COPY --from=builder --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --from=builder --chown=nonroot:nonroot /app/dist ./dist
CMD ["dist/server.js"]
```

Next.js 用 `output: 'standalone'` 時改成複製 `.next/standalone`、`.next/static` 與 `public`，並設 `HOSTNAME=0.0.0.0`。
