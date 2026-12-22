# 多個 remote

網址相同的 remote 算同一個；合併後只剩一個時，這份檔案不適用，也不必問角色。

## 偵測

每個 remote 都要有結果。`gh` 有多個 remote 時會自己挑一個，所以每個 `gh` 指令都用 `-R <owner>/<repo>` 或完整路徑指定；[detection.md](detection.md) 裡的 repo 擁有者、分支、PR 也逐個 remote 查。

| 項目 | 怎麼偵測 |
|---|---|
| **角色** | 問維護者，附上你從網址、分支與 workflow 推測的答案。見下表 |
| 部署分支與觸發的管道 | push 到這個 remote 的哪個分支會觸發哪條管道 |
| 程式碼怎麼到部署 remote | 問維護者：手動 push 或自動鏡像、誰執行、從哪個分支到哪個分支 |
| 部署 remote 有沒有自己的 commit | `git fetch <remote>` 後，`git log <開發 remote>/<分支>..<部署 remote>/<分支>` |

| 角色 | 意思 |
|---|---|
| 開發 | 開 PR、開 issue、平常 push 的地方。只有一個；維護者說有多個時，請他選定 Renovate 要在哪一個開 PR |
| 部署 | push 到這裡會觸發部署。可以有多個 |
| 開發與部署 | 兩種元件都要 |
| 都不是 | 例如 fork 的上游、備份。不放元件 |

## 元件

檔案跟著程式碼走，每個 remote 都有同一份；角色決定它在哪裡生效，以及後台設定做在哪裡。

| 角色 | 生效的元件 |
|---|---|
| 開發 | Renovate（Mend app 裝在這個 repo）、PR workflow、每週重掃、Dependabot alerts、追蹤 issue |
| 部署 | 部署 gate，以及管道參考檔的其他元件。每個部署 remote 的每條管道都要有 |
| 每個 remote | 例外清單、生態系的設定檔、pre-push |

其他參考檔提到的「repo」依這張表對到 remote。另外加上：

| 元件 | 方式 | 內容 |
|---|---|---|
| 限定 workflow 執行的 repo | 修改 | 部署 workflow 與排程的 workflow 在每個 GitHub remote 上都會觸發。有兩個以上的 GitHub remote 時，在 job 加上下方的條件。PR workflow 不用加 |
| Mend app 不選部署 remote | 手動清單，合併之前 | 部署 remote 的擁有者已經為所有 repo 安裝 Mend app 時，排除這個 repo，否則 `renovate.json` 一進去，Renovate 也會在那裡執行。負責人：部署 remote 的擁有者 |
| 合回部署 remote 自己的 commit | 手動清單，合併之前 | 部署 remote 有開發 remote 沒有的 commit 時，列出是哪些。沒有合回來，push 會被拒絕，強制 push 則會蓋掉它們。負責人：維護者 |
| 同步到部署 remote | 手動清單，合併之後的第一項 | 照維護者回答的方式，把導入的變更從開發 remote 送到每個部署 remote。第一次同步就是「合併」本身，在項目裡寫明要等「合併之前」的項目全部完成。負責人：平常執行同步的人 |

```yaml
if: github.repository == '__ROLE_REPO__'
```

`__ROLE_REPO__` 是該在那裡執行的 remote，寫成 `<owner>/<repo>`：部署 workflow 用部署 remote，排程用開發 remote。有多個部署 remote 共用一個 workflow 時，用 `||` 連接多個條件。寫錯或 repo 改名時 job 會被略過、不會部署，所以看著第一次部署時要確認它真的執行了。

- **「合併」的時間點**：導入的變更第一次進入**任何一個部署 remote** 的部署分支。追蹤 issue 的「合併之前」以它為準。
- **開發 remote 不在 GitHub**：PR workflow、Mend app、Dependabot alerts 與追蹤 issue 都不能照範本放，逐項和維護者討論替代做法或列為偏離。
- **VM 管道**：VM 是從它自己的 `origin` 取得 commit。那個 `origin` 要是觸發部署的 remote；不是的話，`git fetch` 的來源改成部署 remote，或在手動清單加一項由 VM 管理者修改。
- **自動合併不會自動上線**：Renovate 合併到開發 remote 之後，要有人或鏡像送到部署 remote 才會部署。在計畫裡說明，安全修補也一樣。
- **每週重掃**：只在開發 remote 執行，所以 lockfile 重掃檢查的是開發 remote 預設分支上的 lockfile，[cloud-run-rescan.md](cloud-run-rescan.md) 的 WIF 條件與綁定也都指開發 remote 的 repo。
- **Actions 分鐘數**：PR workflow 與重掃算在開發 remote 的擁有者，部署 gate 算在部署 remote 的擁有者，分開估算。
- **追蹤 issue**：開在開發 remote，`gh issue create -R <開發 remote 的 owner/repo>`。

## 寫進計畫與導入 ADR

計畫的「偵測結果」與導入 ADR 的「remote 的角色」都用表格，每個 remote 一列（導入 ADR 把它獨立成一張表，取代範本原本的那一列）：名稱、`<owner>/<repo>`、角色、部署分支與管道、程式碼怎麼同步過去。

**完成條件**：每個 remote 都有維護者確認過的角色；計畫裡每個元件、每項後台設定都寫明在哪個 remote 生效。
