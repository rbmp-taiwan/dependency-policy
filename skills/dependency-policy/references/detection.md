# 偵測

檔案一律從 `git ls-files --cached --others --exclude-standard` 找，排除 `.agents/`、`.claude/`。

| 項目 | 怎麼偵測 | 結果決定什麼 |
|---|---|---|
| 生態系 | lockfile 與套件清單，對照下表。多個目錄各有 lockfile 時逐份列出 | 每個生態系有 `ecosystems/<名稱>.md` 就讀它，沒有就讀 [no-template.md](no-template.md) |
| Dockerfile | 所有 Dockerfile，包括 compose 的 `build`。分出哪些會部署；只給本機開發的記為不適用 | 有部署用的就讀 [dockerfile.md](dockerfile.md) |
| 部署管道 | repo 裡的設定檔，加上 GitHub 上的部署紀錄，見下方「部署管道」 | 每條管道讀 `pipelines/` 裡對應的參考檔 |
| git remote | `git remote -v` | 不只一個時讀 [multi-remote.md](multi-remote.md) |
| repo 的擁有者與可見性 | `gh repo view --json owner,isPrivate,defaultBranchRef`；`gh api users/<owner> --jq .type` 分辨組織或個人 | 手動清單；私人 repo 要估算 Actions 分鐘數 |
| 分支 | 預設分支，以及最近的 commit 實際落在哪個分支 | 實際的開發分支要問維護者，答案就是 `__DEV_BRANCH__` |
| 是否使用 PR | `gh pr list --state merged --limit 10` | 計畫說明誰會經過 PR workflow |
| 驗證指令 | 型別檢查、測試、build，來源見生態系參考檔 | PR workflow 跑什麼、能不能自動合併 |
| build 與測試需要的機密 | 設定檔與程式碼讀取的環境變數、資料庫、雲端服務；再問維護者有沒有漏掉的 | 這些指令能不能放進 PR workflow |
| 既有 hook | `.husky/`、`git config core.hooksPath`、`simple-git-hooks`、`lefthook.yml` | pre-push 加在哪裡 |
| 既有設定 | Renovate（`renovate.json`、`.github/renovate.json`、`.renovaterc*`、`package.json` 的 `renovate`）、`.github/dependabot.yml`、`.trivyignore.yaml`、`gate-bypass.yaml`，加上生態系參考檔列的檔案 | 改既有的檔案，不另外新增一份 |
| 既有 ADR | ADR 目錄與編號規則，沒有就用 `docs/adr/0001-…` | 導入 ADR 的路徑 |
| Docker | `docker version` | 步驟 5 走哪一條 |

`gh` 不能用或沒有 remote 時，表裡用 `gh` 查的項目改問維護者。

## 生態系

| 檔案 | 名稱 |
|---|---|
| `package-lock.json`、`npm-shrinkwrap.json`；或只有 `package.json`、沒有其他 lockfile | npm |
| `pnpm-lock.yaml` | pnpm |
| `yarn.lock` | yarn |
| `bun.lock`、`bun.lockb` | bun |
| `requirements*.txt`、`pyproject.toml`、`poetry.lock`、`uv.lock`、`Pipfile.lock` | pip |
| `composer.json`、`composer.lock` | composer |
| `go.mod` | go |
| 其他語言的套件清單 | 該套件管理器的名稱 |

## 部署管道

依序做三件事：

1. **看 repo 裡的設定檔**：`.github/workflows/`、`cloudbuild.yaml`、`vercel.json`。
2. **查 GitHub 上的部署紀錄**：只在 dashboard 設定的部署方式（例如平台的 Git integration、雲端後台的 trigger）在 repo 裡沒有檔案，但部署平台會在 GitHub 留下紀錄。每個在 GitHub 上的 remote 都要查；`gh` 不能用或 remote 不在 GitHub 時跳過，第 3 步照樣問。
   - deployment：`gh api repos/<owner>/<repo>/environments --jq '.environments[].name'` 列出 environment，再逐個用 `gh api 'repos/<owner>/<repo>/deployments?environment=<名稱>&per_page=1' --jq '.[] | {creator: .creator.login, created_at}'` 查最近一次由誰建立、在什麼時候。
   - commit status 與 check-run：預設分支，以及「分支」那一列查到最近有 commit 的分支，各取最近 5 個 commit（`gh api 'repos/<owner>/<repo>/commits?sha=<分支>&per_page=5' --jq '.[].sha'`），逐個查 `gh api repos/<owner>/<repo>/commits/<sha>/status --jq '.statuses[].context'` 與 `gh api repos/<owner>/<repo>/commits/<sha>/check-runs --jq '.check_runs[].app.slug'`。部署平台可能略過某些 commit，所以不能只看最新一個。
   - 排除不是部署的紀錄：deployment 的建立者是 `github-actions[bot]`、check-run 的 app 是 `github-actions`（workflow 在第 1 步已經看到了），以及 `renovate/` 開頭的 context。
3. **問維護者**：先列出第 2 步查到的跡象，deployment 附上最近一次的時間，請他確認每一項現在還有沒有在部署。跡象有可能是已經停用的舊設定。對得上下表的，說明你推測是哪一條管道；對不上的，請他說明是什麼。接著再問：還有沒有 repo 裡和 GitHub 上都看不到的部署方式？例如主機上的排程或 webhook。

| 跡象 | 推測的管道 |
|---|---|
| deployment 的建立者是 `vercel[bot]`、commit status 的 context 是 `Vercel`，或 check-run 的 app 是 `vercel` | Vercel |
| check-run 的 app 是 `google-cloud-build` | Cloud Build。部署目標要問維護者，Cloud Build trigger 也可能只用來跑測試 |

維護者確認後，每條管道照下表讀參考檔：

| 特徵 | 參考檔 |
|---|---|
| workflow 用 SSH、scp 或 rsync 更新 VM | [pipelines/actions-vm.md](pipelines/actions-vm.md) |
| Cloud Build 部署到 Cloud Run | [pipelines/cloud-build-cloud-run.md](pipelines/cloud-build-cloud-run.md) |
| workflow 部署到 Cloud Run | [pipelines/actions-cloud-run.md](pipelines/actions-cloud-run.md) |
| Vercel，不論是經 Actions 或 Git integration | [pipelines/vercel.md](pipelines/vercel.md) |
| 其他，或完全沒有部署 | [pipelines/other.md](pipelines/other.md) |
